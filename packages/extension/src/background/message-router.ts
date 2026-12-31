import {
  generateKeyPair,
  encryptKey,
  decryptKey,
} from './key-manager.js';
import { clearBalanceCache, fetchBalance, fetchBalances } from './balance.js';
import { evaluateRules } from './auto-pay-rules.js';
import {
  applyPreference,
  isNetworkAllowed,
  otherRealOffers,
  planPayment,
  selectNetwork,
  selectNetworkToOffer,
  type PaymentPlan,
  type ResolvedPaymentOption,
} from './network-selector.js';
import {
  getSupported,
  verify,
  settle,
  type SupportedResponse,
  type PaymentRequirements,
  type PaymentPayload,
  type SettleResponse,
  type VerifyResponse,
  type FacilitatorError,
} from './facilitator.js';
import { initializePaymentClient, createSignedPayload } from './payment-client.js';
import {
  addPayment,
  clearHistory,
  getHistory,
  isHistoryRecordingEnabled,
  setHistoryRecordingEnabled,
  updatePaymentStatus,
  type PaymentRecord,
} from './history.js';
import {
  currentRequestId,
  deactivatePage,
  forgetTab,
  getActivePage,
  getPagePayment,
  isPageOpen,
  isSamePage,
  markInterruptedPayments,
  removeActivePage,
  setActivePage,
  setPagePayment,
  updateActivePage,
  type ActivePageState,
  type PageIdentity,
  type PagePayment,
  type PageReceipt,
} from './page-state.js';
import { pageUrl } from '../shared/page-url.js';
import { getAddress } from 'viem';
import { formatUsdcFromString } from '../shared/format.js';
import { getExpectedAsset, getAllNetworks, isTestnet } from '../shared/constants.js';
import {
  PAGE_CHANGED_MESSAGE,
  REAL_PAYMENT_WARNING,
  readNetworkPreference,
  setNetworkPreference,
  type NetworkPreference,
} from '../shared/network-preference.js';
import { isSecretApiKey } from '../shared/publisher-key.js';
import {
  getRules as getAutoPayRules,
  trustSite,
  removeSite,
  updateSite,
  updateGlobals,
  addToDenylist,
  removeFromDenylist,
  toggleEnabled,
  initializeDefaults,
  dismissExplainer,
  checkAndDeduct,
  refundSpending,
  holdSpending,
} from './auto-pay-storage.js';
import { readAuthorization, releaseExpiredHolds } from './held-spending.js';

// ── Logging ─────────────────────────────────────────────────────────

function ts(): string {
  return new Date().toISOString();
}

// ── Types ───────────────────────────────────────────────────────────

interface WalletData {
  address: string;
  encryptedKey: string;
  keySalt: string;
  keyIv: string;
}

type MessageResponse = Record<string, unknown>;
type SendResponse = (response: MessageResponse) => void;

// ── Badge Colors ────────────────────────────────────────────────────

const BADGE_COLORS = {
  detected: '#6c5ce7',
  amber: '#fdcb6e',
  success: '#00b894',
  error: '#e74c3c',
} as const;

// ── In-Progress Payments ────────────────────────────────────────────

// Track in-progress payments per tab to prevent concurrent payments
const paymentsInProgress = new Set<number>();

// Mutex to prevent TOCTOU race on brute-force counter reads/writes
let unlockInProgress = false;

// Brute-force protection for wallet unlock
const MAX_UNLOCK_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 60_000 * 5; // 5 minutes

// State persisted in chrome.storage.session so it survives SW/event-page restarts
// (critical on Firefox Android where the OS can kill the event page at any time).

interface BruteForceState {
  unlockAttempts: number;
  lockedUntil: number;
}

async function getBruteForceState(): Promise<BruteForceState> {
  const data = await chrome.storage.session.get(['unlockAttempts', 'lockedUntil']);
  const rawAttempts = data['unlockAttempts'];
  const rawLocked = data['lockedUntil'];
  return {
    unlockAttempts: typeof rawAttempts === 'number' ? rawAttempts : 0,
    lockedUntil: typeof rawLocked === 'number' ? rawLocked : 0,
  };
}

async function setBruteForceState(state: BruteForceState): Promise<void> {
  await chrome.storage.session.set(state);
}

// ── Wallet Handlers ─────────────────────────────────────────────────

/**
 * Runs a change of the stored key apart from unlock and export. An unlock that
 * finished after the change would bring the old key back into the session.
 */
async function withKeyLock(change: () => Promise<MessageResponse>): Promise<MessageResponse> {
  if (unlockInProgress) {
    return { success: false, error: 'Another unlock attempt is in progress. Please wait.' };
  }
  unlockInProgress = true;
  try {
    return await change();
  } finally {
    unlockInProgress = false;
  }
}

async function handleCreateWallet(
  password: string,
  replaceAddress: unknown,
): Promise<MessageResponse> {
  // An existing key is only overwritten when the reader confirmed the loss of
  // that very wallet in Settings. Another view may have changed it since.
  const localData = await chrome.storage.local.get('wallet');
  const existingWallet = localData['wallet'] as WalletData | undefined;

  if (existingWallet && existingWallet.address !== replaceAddress) {
    return {
      success: false,
      error: 'Wallet already exists. Cannot overwrite existing wallet.',
    };
  }

  const keyPair = generateKeyPair();
  const encrypted = await encryptKey(password, keyPair.privateKey);

  const walletData: WalletData = {
    address: keyPair.address,
    encryptedKey: encrypted.encryptedKey,
    keySalt: encrypted.keySalt,
    keyIv: encrypted.keyIv,
  };

  await chrome.storage.local.set({ wallet: walletData });
  await chrome.storage.session.set({ privateKey: keyPair.privateKey });
  // Wrong passwords for the old wallet say nothing about this one
  await setBruteForceState({ unlockAttempts: 0, lockedUntil: 0 });

  return { success: true, address: keyPair.address };
}

async function handleGetWalletState(): Promise<MessageResponse> {
  const localData = await chrome.storage.local.get('wallet');
  const wallet = localData['wallet'] as WalletData | undefined;

  if (!wallet) {
    return { exists: false, unlocked: false };
  }

  const sessionData = await chrome.storage.session.get('privateKey');
  const privateKey = sessionData['privateKey'] as string | undefined;

  return {
    exists: true,
    unlocked: !!privateKey,
    address: wallet.address,
  };
}

async function handleUnlockWallet(
  password: string,
): Promise<MessageResponse> {
  if (unlockInProgress) {
    return { success: false, error: 'Another unlock attempt is in progress. Please wait.' };
  }
  unlockInProgress = true;
  try {
    // Check if temporarily locked due to too many attempts
    const bfState = await getBruteForceState();
    if (Date.now() < bfState.lockedUntil) {
      const remaining = Math.ceil((bfState.lockedUntil - Date.now()) / 1000);
      return { success: false, error: `Too many attempts. Try again in ${remaining}s` };
    }

    const localData = await chrome.storage.local.get('wallet');
    const wallet = localData['wallet'] as WalletData | undefined;

    if (!wallet) {
      return { success: false, error: 'No wallet found' };
    }

    try {
      const privateKey = await decryptKey(
        password,
        wallet.encryptedKey,
        wallet.keySalt,
        wallet.keyIv,
      );
      await chrome.storage.session.set({ privateKey });

      // Reset attempts on successful unlock
      await setBruteForceState({ unlockAttempts: 0, lockedUntil: 0 });

      return { success: true };
    } catch {
      // Increment failed attempts
      const newAttempts = bfState.unlockAttempts + 1;
      if (newAttempts >= MAX_UNLOCK_ATTEMPTS) {
        await setBruteForceState({
          lockedUntil: Date.now() + LOCKOUT_DURATION_MS,
          unlockAttempts: 0,
        });
        return {
          success: false,
          error: `Too many incorrect attempts. Wallet locked for 5 minutes.`,
        };
      }

      await setBruteForceState({ unlockAttempts: newAttempts, lockedUntil: bfState.lockedUntil });
      const attemptsLeft = MAX_UNLOCK_ATTEMPTS - newAttempts;
      return {
        success: false,
        error: `Incorrect password. ${attemptsLeft} attempt${attemptsLeft === 1 ? '' : 's'} remaining.`,
      };
    }
  } finally {
    unlockInProgress = false;
  }
}

async function handleGetBalance(): Promise<MessageResponse> {
  const sessionData = await chrome.storage.session.get('privateKey');
  const privateKey = sessionData['privateKey'] as string | undefined;

  if (!privateKey) {
    return { success: false, error: 'Wallet is locked' };
  }

  const localData = await chrome.storage.local.get('wallet');
  const wallet = localData['wallet'] as WalletData | undefined;

  if (!wallet) {
    return { success: false, error: 'No wallet found' };
  }

  try {
    const balance = await fetchBalance(wallet.address);
    return { success: true, balance };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return { success: false, error: message };
  }
}

async function handleGetBalancesAllNetworks(): Promise<MessageResponse> {
  const sessionData = await chrome.storage.session.get('privateKey');
  const privateKey = sessionData['privateKey'] as string | undefined;

  if (!privateKey) {
    return { success: false, error: 'Wallet is locked' };
  }

  const localData = await chrome.storage.local.get('wallet');
  const wallet = localData['wallet'] as WalletData | undefined;

  if (!wallet) {
    return { success: false, error: 'No wallet found' };
  }

  try {
    const networks = Array.from(getAllNetworks().keys());
    const balancesMap = await fetchBalances(wallet.address, networks);
    const balances: Record<string, { raw: string; formatted: string; network: string; asset: string }> = {};

    for (const [caip2, result] of balancesMap.entries()) {
      balances[caip2] = {
        raw: result.raw,
        formatted: result.formatted,
        network: result.network,
        asset: result.asset,
      };
    }

    return { success: true, balances };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return { success: false, error: message };
  }
}

// ── Page Detection Handlers ─────────────────────────────────────────

async function handlePageHasPaperwall(
  message: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
): Promise<MessageResponse> {
  const tabId = sender.tab?.id;
  if (!tabId) {
    return { success: false, error: 'No tab ID' };
  }

  // Validate required fields from content script message
  const origin = message['origin'];
  const url = message['url'];
  const facilitatorUrl = message['facilitatorUrl'];
  const price = message['price'];
  const network = message['network'];
  const signal = message['signal'] as ActivePageState['signal'] | undefined;

  if (
    typeof origin !== 'string' ||
    typeof url !== 'string' ||
    typeof facilitatorUrl !== 'string' ||
    typeof price !== 'string' ||
    typeof network !== 'string' ||
    !signal
  ) {
    return { success: false, error: 'Missing required fields' };
  }

  // S3: Cross-verify origin against browser-verified tab URL
  const tabUrl = sender.tab?.url;
  if (tabUrl) {
    try {
      const verifiedOrigin = new URL(tabUrl).origin;
      if (verifiedOrigin !== origin) {
        return { success: false, error: 'Origin mismatch' };
      }
    } catch {
      return { success: false, error: 'Invalid tab URL' };
    }
  } else {
    return { success: false, error: 'Cannot verify origin' };
  }

  const pageId = readId(message['pageId']);
  if (!pageId || !Array.isArray(signal.accepts)) {
    return { success: false, error: 'Missing required fields' };
  }
  if (!/^[1-9]\d*$/.test(price)) {
    return { success: false, error: 'Invalid price' };
  }

  // The price is what the reader approves and what the budget counts, so an
  // offer that asks for another amount can never be paid. Neither can one on an
  // unknown network. One offer per network is enough: every attempt sends out a
  // signed authorization.
  const samePrice = signal.accepts
    .filter((accept) => accept?.amount === price && isPayableAsset(accept.network, accept.asset))
    .filter((accept, index, all) => all.findIndex((other) => other.network === accept.network) === index);
  // The network of the page is always one that can be paid
  const pageOffer = samePrice.find((accept) => accept.network === network) ?? samePrice[0];
  if (!pageOffer) {
    return { success: false, error: 'No supported payment option has the announced price' };
  }

  const publisherKey =
    typeof message['publisherKey'] === 'string' ? message['publisherKey'].trim() || undefined : undefined;
  if (publisherKey && isSecretApiKey(publisherKey)) {
    return { success: false, error: 'This page publishes a secret API key instead of a publisher key' };
  }

  // S7: Validate payTo addresses with EIP-55 checksum. Only a client mode page
  // with a publisher key may leave one out: the facilitator then names the wallet.
  const mode = (message['mode'] as string | null | undefined) ?? 'client';
  const mayOmitWallet = publisherKey !== undefined && mode === 'client';
  let accepts: ActivePageState['signal']['accepts'];
  try {
    accepts = samePrice.map((accept) =>
      accept.payTo === undefined && mayOmitWallet
        ? accept
        : { ...accept, payTo: getAddress(accept.payTo as string) });
  } catch {
    return { success: false, error: 'Invalid payment address' };
  }

  const state: ActivePageState = {
    pageId,
    requestId: readId(message['requestId']),
    active: true,
    origin,
    url,
    facilitatorUrl,
    price,
    network: pageOffer.network,
    mode,
    publisherKey,
    signal: { ...signal, accepts },
    optimistic: (message['optimistic'] as string) !== 'false',
  };

  // Session storage is shared with the wallet, so one page may not fill it
  if (JSON.stringify(state).length > MAX_PAGE_STATE_LENGTH) {
    return { success: false, error: 'Payment signal is too large' };
  }

  if (!(await setActivePage(tabId, state))) {
    return { success: false, error: 'No wallet' };
  }

  console.log(`[paperwall ${ts()}] Page detected:`, { origin, price, mode: state.mode, optimistic: state.optimistic });

  // ── Never charge the same page twice ────────────────────────────
  const payment = await getPagePayment(tabId, state);
  if (payment && payment.status !== 'unknown') {
    setBadge(tabId, payment.status === 'paid' ? '\u2713' : '\u23F3', payment.status === 'paid' ? BADGE_COLORS.success : BADGE_COLORS.detected);
    void sendEarlierResult(tabId, state, payment);
    return { success: true, alreadyPaid: true };
  }
  if (payment) {
    // An earlier payment may still go through: only the reader may pay again
    setBadge(tabId, '$', BADGE_COLORS.detected);
    return { success: true };
  }

  // ── Auto-pay decision (atomic check+deduct to prevent TOCTOU race) ──
  void bestEffort('held budget', releaseExpiredHolds);
  const decision = await checkAndDeduct(origin, price);
  const deductedAt = Date.now();

  if (decision.action === 'block') {
    // Blocked site: suppress all signals — no badge, no storage
    await removeActivePage(tabId);
    console.log(`[paperwall ${ts()}] Site blocked:`, { origin, reason: decision.reason });
    return { success: true, blocked: true };
  }

  if (decision.action === 'auto-pay') {
    // Auto-pay: trigger payment internally (budget already deducted atomically)
    console.log(`[paperwall ${ts()}] Auto-pay triggered:`, { origin, price });

    // Prevent concurrent payments
    if (paymentsInProgress.has(tabId)) {
      // Budget was already deducted but payment cannot proceed — refund
      await refundSpending(origin, price, deductedAt);
      setBadge(tabId, '$', BADGE_COLORS.detected);
      return { success: true, autoPaid: false };
    }

    // handleSignAndPay also tells the content script about the result
    let signed: SignedPayment | undefined;
    const payResult = await handleSignAndPay(tabId, {
      autoPay: true,
      deductedAt,
      approved: state,
      onRealSignature: (payment) => { signed = payment; },
    });
    if (payResult.success) {
      return { success: true, autoPaid: true };
    }
    if (payResult['outcomeUnknown']) {
      // The payment may still go through, so the budget stays deducted
      return { success: true, autoPaid: false };
    }

    await returnBudget(state, deductedAt, signed);

    // Auto-pay failed — fall through to normal badge flow
  }

  if (decision.action === 'skip') {
    // Wallet locked: store state but don't initiate payment
    setBadge(tabId, '$', BADGE_COLORS.detected);
    return { success: true };
  }

  // ── Affordability check for badge color ────────────────────────
  const sessionData = await chrome.storage.session.get('privateKey');
  if (sessionData['privateKey']) {
    const localData = await chrome.storage.local.get('wallet');
    const wallet = localData['wallet'] as WalletData | undefined;
    if (wallet && state.signal.accepts.length > 0) {
      try {
        const { offers, preference } = applyPreference(state.signal.accepts, await readNetworkPreference());
        const balances = await fetchBalances(wallet.address, offers.map((a) => a.network));
        if (!selectNetwork(offers, balances, state.price, preference)) {
          // No network that may be used has sufficient balance
          setBadge(tabId, '$', BADGE_COLORS.amber);
          return { success: true };
        }
      } catch {
        // Fall through to default purple badge
      }
    }
  }

  // Default: purple badge (can afford or unknown)
  setBadge(tabId, '$', BADGE_COLORS.detected);

  return { success: true };
}

async function handlePageLeft(
  message: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
): Promise<MessageResponse> {
  const tabId = sender.tab?.id;
  const pageId = readId(message['pageId']);
  if (!tabId || !pageId) {
    return { success: false, error: 'Missing required fields' };
  }
  await deactivatePage(tabId, pageId);
  return { success: true };
}

async function handleGetPageState(
  message: Record<string, unknown>,
): Promise<MessageResponse> {
  const tabId = (message['tabId'] as number | undefined) ?? 0;
  const pageState = await getActivePage(tabId);

  if (!pageState?.active) {
    return { success: true, detected: false };
  }

  // Checked again here: the wallet, the limits or the blocked sites may have
  // changed since the page was detected
  const decision = await evaluateRules(pageState.origin, pageState.price);
  if (decision.action === 'block') {
    await removeActivePage(tabId);
    setBadge(tabId, '', BADGE_COLORS.detected);
    return { success: true, detected: false };
  }

  const payment = await getPagePayment(tabId, pageState);
  const mayPay = !payment || payment.status === 'unknown';
  const { refusedNetworks = [] } = pageState;
  const { offers: allowed, preference, problem } =
    applyPreference(pageState.signal.accepts, await readNetworkPreference());

  // Pick the network now, so the popup shows the one that would be charged.
  // `statusOnly` skips it: only the payment prompt may contact the facilitator.
  let canAfford: boolean | undefined;
  let network = pageState.network;
  const sessionData = await chrome.storage.session.get('privateKey');
  if (message['statusOnly'] !== true && sessionData['privateKey'] && mayPay) {
    const localData = await chrome.storage.local.get('wallet');
    const wallet = localData['wallet'] as WalletData | undefined;
    if (wallet) {
      const failed = String(message['failedNetwork'] ?? '');
      const { offers, balances } =
        await findOffersToShow(pageState, allowed, wallet.address, failed !== '');
      const resolved = selectNetworkToOffer(offers, balances, pageState.price, preference, [...refusedNetworks, failed]);
      // Without any balance the networks did not answer, so nothing is known
      if (offers.length === 0 || balances.size > 0) canAfford = resolved !== null;

      // With a preference the offers are sorted, so the first one is the best allowed
      const shown = resolved ?? (preference
        ? offers[0] ?? allowed[0]
        : offers.find((a) => a.network === network) ?? offers[0]);
      if (shown) network = shown.network;
    }
  }

  return {
    success: true,
    detected: true,
    // Read again: a payment may have started while the wallets were read
    payment: (await getPagePayment(tabId, pageState))?.status,
    pageId: pageState.pageId,
    canAfford,
    origin: pageState.origin,
    url: pageState.url,
    price: pageState.price,
    network,
    mode: pageState.mode,
    facilitatorUrl: pageState.facilitatorUrl,
    autoPayReason: decision.reason,
    networkPreference: preference ?? null,
    refusedNetworks,
    realPaymentSigned: pageState.realPaymentSigned === true,
    ...(mayPay && problem ? { networkProblem: problem } : {}),
  };
}

// ── Payment Orchestration ───────────────────────────────────────────

/** A payment signed for a real network. */
interface SignedPayment {
  readonly network: string;
  readonly payload: PaymentPayload;
}

interface PayOptions {
  /** True when no one is looking: the payment was not approved in the popup. */
  readonly autoPay: boolean;
  /** When auto-pay took the price from the budget. */
  readonly deductedAt?: number;
  /** Called once a payment is signed for a real network: at most one per auto-pay. */
  readonly onRealSignature?: (payment: SignedPayment) => void;
  /** What the popup showed the reader, or what the auto-pay rules checked. */
  readonly approved: PageIdentity & Pick<ActivePageState, 'price' | 'network'> & {
    /** The preference the popup was drawn with, as it sent it back. */
    readonly networkPreference?: unknown;
  };
}

async function handleSignAndPay(tabId: number, options: PayOptions): Promise<MessageResponse> {
  // Prevent concurrent payments for the same tab
  // Must add to set immediately (before any await) to prevent race conditions
  if (paymentsInProgress.has(tabId)) {
    return { success: false, error: 'Payment already in progress for this tab' };
  }
  paymentsInProgress.add(tabId);
  let optimisticReturned = false;

  let pageState: ActivePageState | undefined;
  let plan: PaymentPlan<PageOffer> | undefined;
  let refusal: string | undefined;
  try {
    pageState = await getActivePage(tabId);
    if (pageState?.active) {
      // The plan stays the same for the whole payment. Each attempt only checks
      // again that its network is still allowed.
      plan = planPayment(pageState.signal.accepts, await readNetworkPreference(), {
        ...options,
        realPaymentSigned: pageState.realPaymentSigned,
      });
      refusal = await reasonToRefuse(tabId, pageState, options) ?? plan.refusal;
    } else {
      refusal = 'No Paperwall page detected for this tab';
    }
  } catch (err) {
    refusal = err instanceof Error ? err.message : 'Could not read the page state';
  }

  if (!pageState || !plan || refusal) {
    paymentsInProgress.delete(tabId);
    return { success: false, error: refusal };
  }

  // Set when the reader approved a real network, which is then the only one that may be used
  const approvedReal = options.autoPay || isTestnet(options.approved.network) ? undefined : options.approved.network;
  let signedReal = pageState.realPaymentSigned === true;
  let wallet: WalletData | undefined;

  try {
    // 1. Check wallet is unlocked
    const sessionData = await chrome.storage.session.get('privateKey');
    const privateKey = sessionData['privateKey'] as string | undefined;

    if (!privateKey) {
      return { success: false, error: 'Wallet is locked' };
    }

    const localData = await chrome.storage.local.get('wallet');
    wallet = localData['wallet'] as WalletData | undefined;

    if (!wallet) {
      return { success: false, error: 'No wallet found' };
    }

    const { offers, supported: announced } = await findPayableOffers(pageState, plan.offers);

    // 2. Fetch balances for the networks that may be used, in parallel
    const balances = await fetchBalances(wallet.address, offers.map((a) => a.network));

    // 3. Build the priority list of viable networks, for retry support
    const byPriority = buildViableNetworkList(offers, balances, pageState.price, plan.preference);
    // Auto-pay showed no network, so nothing goes before the priority order
    const viableNetworks = options.autoPay
      ? byPriority
      : putNetworkFirst(byPriority, options.approved.network);

    if (viableNetworks.length === 0) {
      if (approvedReal && !(await forgetRefusalsIfNoneLeft(tabId, pageState, wallet.address, approvedReal, announced))) {
        return approvalNeeded(signedReal);
      }
      if (offers.length === 0) {
        const reason = 'The facilitator announced no wallet for the networks of this page';
        return await refusePayment(tabId, pageState, reason, signedReal);
      }
      setBadgeError(tabId);
      return insufficientBalance(balances, pageState.price, signedReal, await getPagePayment(tabId, pageState));
    }

    // 4. Try each viable network in order
    const supported = announced ?? await getSupported(pageState.facilitatorUrl, pageState.publisherKey);
    const requestId = crypto.randomUUID();
    let lastReason = '';
    let refusedReal: string | undefined;
    const withoutFunds: string[] = [];

    for (const resolved of viableNetworks) {
      const attemptResult = await attemptPaymentOnNetwork(
        tabId, pageState, wallet, privateKey, resolved, supported, requestId,
        {
          deductedAt: options.deductedAt,
          onRealSignature: (payment) => {
            signedReal = true;
            options.onRealSignature?.(payment);
          },
        },
      );

      if (attemptResult.success) {
        if (attemptResult.optimisticReturned) {
          optimisticReturned = true;
        }
        return attemptResult.response;
      }

      if (attemptResult.stopped) return { success: false, error: withWarning(attemptResult.reason, signedReal) };

      lastReason = attemptResult.reason;
      if (isInsufficientFunds(lastReason)) withoutFunds.push(resolved.network);
      console.log(`[paperwall ${ts()}] Payment failed on ${resolved.network}:`, lastReason);
      // The refused payment may still go through, so no other real network is signed for
      if (attemptResult.refused && !isTestnet(resolved.network)) {
        refusedReal = resolved.network;
        break;
      }
    }

    // The cached balance was wrong, so read it again, here or in the next prompt
    if (withoutFunds.length > 0) clearBalanceCache();

    // 5. No network is left for this approval. The page never learns about the balance.
    if (!refusedReal && approvedReal
      && !(await forgetRefusalsIfNoneLeft(tabId, pageState, wallet.address, approvedReal, supported))) {
      return approvalNeeded(signedReal);
    }
    const refused = await refusePayment(tabId, pageState, lastReason, signedReal);
    if (refusedReal) {
      try {
        await saveRefusal(tabId, pageState, refusedReal);
        if (!(await forgetRefusalsIfNoneLeft(tabId, pageState, wallet.address, refusedReal, supported))) {
          return { ...refused, approvalNeeded: true };
        }
      } catch (err) {
        // The next prompt would show the refused network again, so there is none to ask for
        console.error(`[paperwall ${ts()}] Could not save refused networks:`, err);
      }
    }
    if (withoutFunds.length < viableNetworks.length) return refused;

    const current = await fetchBalances(wallet.address, withoutFunds);
    return insufficientBalance(current, pageState.price, signedReal, await getPagePayment(tabId, pageState));
  } catch (err) {
    const errorMessage =
      err instanceof Error ? err.message : 'Unknown payment error';
    if (isFacilitatorRefusal(err) || (signedReal && !isOutcomeUnknown(err))) {
      if (wallet && approvedReal && pageState.refusedNetworks?.length) {
        // Lets the refused networks be tried again when this one was the last
        const [page, { address }] = [pageState, wallet];
        await bestEffort('refused networks', () => forgetRefusalsIfNoneLeft(tabId, page, address, approvedReal));
      }
      return await refusePayment(tabId, pageState, errorMessage, signedReal);
    }
    console.error(`[paperwall ${ts()}] Payment failed:`, { error: errorMessage });

    setBadgeError(tabId);

    void postToPage(tabId, pageState, {
      type: 'PAYMENT_COMPLETE',
      success: false,
      error: errorMessage,
    });

    return { success: false, error: errorMessage, outcomeUnknown: isOutcomeUnknown(err) };
  } finally {
    // Don't clear guard if optimistic path returned — settleInBackground handles cleanup
    if (!optimisticReturned) {
      paymentsInProgress.delete(tabId);
    }
  }
}

/** Why this payment must not go ahead, or undefined when it may. */
async function reasonToRefuse(
  tabId: number,
  page: ActivePageState,
  { autoPay, approved }: PayOptions,
): Promise<string | undefined> {
  if (!isSamePage(approved, page) || approved.price !== page.price) return PAGE_CHANGED_MESSAGE;
  const payment = await getPagePayment(tabId, page);
  if (!payment) return undefined;
  if (payment.status !== 'unknown') return 'This page is already paid';
  return autoPay ? 'An earlier payment for this page may still go through' : undefined;
}

/**
 * Gives back the budget of an auto-pay that failed. `signed` is what was signed
 * for a real network: it can still be charged, so its budget is only held.
 */
async function returnBudget(
  { origin, price }: Pick<ActivePageState, 'origin' | 'price'>,
  deductedAt: number,
  signed: SignedPayment | undefined,
): Promise<void> {
  if (!signed) return refundSpending(origin, price, deductedAt);
  const authorization = readAuthorization(signed.network, signed.payload);
  // Without one, nothing can show that the payment was not charged: it stays spent
  if (authorization) await holdSpending({ origin, amountRaw: price, deductedAt, authorization });
}

// ── Refusals ──────────────────────────────────────────────────────

/** What the reader is told about any refusal. The reason goes to the console. */
const PAYMENT_REFUSED_MESSAGE = 'The payment could not be completed. You were not charged.';

/** For a page with a payment signed for a real network, which stays valid for some minutes. */
const REAL_PAYMENT_REFUSED_MESSAGE =
  'The payment could not be completed, but it may still go through for up to 10 minutes. Check your balance before paying again.';

const EARLIER_PAYMENT_WARNING = 'An earlier payment for this page may still go through.';

const REFUSED_AFTER_UNKNOWN_MESSAGE = `This payment could not be completed. ${EARLIER_PAYMENT_WARNING}`;

/** `signedReal`: a payment of this page was signed for a real network, now or before. */
function refusalMessage(signedReal: boolean, earlier?: PagePayment | null): string {
  if (signedReal) return REAL_PAYMENT_REFUSED_MESSAGE;
  return earlier?.status === 'unknown' ? REFUSED_AFTER_UNKNOWN_MESSAGE : PAYMENT_REFUSED_MESSAGE;
}

/** Ends a payment that was refused. */
async function refusePayment(
  tabId: number,
  page: ActivePageState,
  reason: string,
  signedReal: boolean,
): Promise<MessageResponse> {
  console.error(`[paperwall ${ts()}] Payment refused:`, { reason });
  setBadgeError(tabId);
  // Without the record, an earlier payment cannot be ruled out
  const earlier = await getPagePayment(tabId, page).catch(() => ({ status: 'unknown' as const }));
  const error = refusalMessage(signedReal, earlier);
  void postToPage(tabId, page, { type: 'PAYMENT_COMPLETE', success: false, error });
  return { success: false, error };
}

// ── Another Real Network ──────────────────────────────────────────

/** Nothing was signed, so the page is not told: the popup shows the next prompt. */
function approvalNeeded(signedReal: boolean): MessageResponse {
  return { success: false, approvalNeeded: true, error: withWarning("This network can't be used now.", signedReal) };
}

/**
 * Whether the reader can be asked to approve a real network other than `failed`.
 * `supported` is the answer of the facilitator, when the payment already has it.
 */
async function canOfferAnother(
  tabId: number,
  page: PageIdentity,
  address: string,
  failed: string,
  supported?: SupportedResponse,
): Promise<boolean> {
  const current = await getActivePage(tabId);
  if (!current || !isSamePage(current, page)) return false;

  const { refusedNetworks = [] } = current;
  const { offers: allowed } = applyPreference(current.signal.accepts, await readNetworkPreference());
  const others = otherRealOffers(allowed, [...refusedNetworks, failed]);
  const balances = await fetchBalances(address, others.map((a) => a.network));
  const funded = others.filter((offer) => selectNetwork([offer], balances, current.price));
  if (funded.length === 0) return false;
  const answer = supported ?? await getSupported(current.facilitatorUrl, current.publisherKey, POPUP_READ_TIMEOUT_MS);
  return resolveRecipients(funded, answer).some(({ network }) => findSupportedKind(answer, network));
}

/** When canOfferAnother says no, lets every real network be tried again. Returns whether none was left. */
async function forgetRefusalsIfNoneLeft(...args: Parameters<typeof canOfferAnother>): Promise<boolean> {
  if (await canOfferAnother(...args)) return false;
  await bestEffort('refused networks', () => updateActivePage(args[0], args[1], { refusedNetworks: [] }));
  return true;
}

/** Leaves a real network that refused a signed payment out of the next prompts. */
function saveRefusal(tabId: number, page: ActivePageState, network: string): Promise<void> {
  const refusedNetworks = [...new Set([...(page.refusedNetworks ?? []), network])];
  return updateActivePage(tabId, page, { refusedNetworks });
}

// ── Balance Messages ──────────────────────────────────────────────

function withWarning(text: string, signedReal: boolean): string {
  return signedReal ? `${text} ${REAL_PAYMENT_WARNING}` : text;
}

/** True for the x402 reasons that mean the reader's balance is too low. */
function isInsufficientFunds(reason: string): boolean {
  return /insufficient_(funds|balance)$/.test(reason);
}

/**
 * Explains a balance that is too low. A facilitator may report one that the
 * networks do not confirm: the balances are then left out. The reader is also
 * warned about an earlier payment without a clear outcome.
 */
function insufficientBalance(
  balances: ReadonlyMap<string, { readonly raw: string; readonly formatted: string }>,
  price: string,
  signedReal: boolean,
  earlier?: PagePayment | null,
): MessageResponse & { readonly error: string } {
  const needed = formatUsdcFromString(price);
  const short = [...balances].filter(([, balance]) => BigInt(balance.raw) < BigInt(price));
  const have = short[0]?.[1].formatted;
  const amounts = have === undefined ? `need $${needed} USDC` : `have $${have} USDC, need $${needed} USDC`;
  const warning = signedReal ? REAL_PAYMENT_WARNING : earlier?.status === 'unknown' && EARLIER_PAYMENT_WARNING;
  const error = `Insufficient balance: ${amounts}${warning ? `. ${warning}` : ''}`;
  if (have === undefined) return { success: false, error };
  return {
    success: false,
    error,
    networkBalances: Object.fromEntries(
      short.map(([network, { formatted }]) => [network, { network, formatted }]),
    ),
    needed,
  };
}

// ── Recipients ────────────────────────────────────────────────────

type PageOffer = ActivePageState['signal']['accepts'][number];
type PayableOffer = PageOffer & { readonly payTo: string };

/** The popup waits for the wallets, and the page chose the server it asks. */
const POPUP_READ_TIMEOUT_MS = 5_000;

/**
 * The offers that have a wallet. A page that only names a publisher key gets its
 * wallets from the facilitator: `supported` is the answer, when it was asked.
 */
async function findPayableOffers(
  page: ActivePageState,
  offers: ReadonlyArray<PageOffer>,
  timeoutMs?: number,
): Promise<{ offers: PayableOffer[]; supported?: SupportedResponse }> {
  const supported = offers.some((offer) => offer.payTo === undefined)
    ? await getSupported(page.facilitatorUrl, page.publisherKey, timeoutMs)
    : undefined;
  return { offers: resolveRecipients(offers, supported), supported };
}

/**
 * The offers a prompt chooses from, with their balances. With `checkSupport`,
 * the ones the facilitator does not support are left out: only after an
 * approval, because a first prompt does not contact it without need.
 */
async function findOffersToShow(
  page: ActivePageState,
  allowed: ReadonlyArray<PageOffer>,
  address: string,
  checkSupport: boolean,
): Promise<{ offers: ReadonlyArray<PageOffer>; balances: Awaited<ReturnType<typeof fetchBalances>> }> {
  let offers = allowed;
  try {
    const payable = await findPayableOffers(page, allowed, POPUP_READ_TIMEOUT_MS);
    offers = payable.offers;
    if (checkSupport) {
      const supported = payable.supported
        ?? await getSupported(page.facilitatorUrl, page.publisherKey, POPUP_READ_TIMEOUT_MS);
      offers = offers.filter(({ network }) => findSupportedKind(supported, network));
    }
  } catch (err) {
    // The payment reads the facilitator again, and refuses without it
    console.warn(`[paperwall ${ts()}] Could not read what the facilitator supports:`, err);
  }
  return { offers, balances: await fetchBalances(address, offers.map((a) => a.network)) };
}

/**
 * Fills each offer without a wallet with the one the facilitator announces for
 * that same network, and drops the offers left without one.
 */
function resolveRecipients(
  offers: ReadonlyArray<PageOffer>,
  supported: SupportedResponse | undefined,
): PayableOffer[] {
  return offers.flatMap((offer) => {
    const payTo = offer.payTo ?? announcedWallet(supported, offer.network);
    return payTo === undefined ? [] : [{ ...offer, payTo }];
  });
}

function announcedWallet(supported: SupportedResponse | undefined, network: string): string | undefined {
  const payTo = supported && findSupportedKind(supported, network)?.extra?.['payTo'];
  try {
    return typeof payTo === 'string' ? getAddress(payTo) : undefined;
  } catch {
    return undefined;
  }
}

/** The `exact` kind of a network, for the token the extension pays with. */
function findSupportedKind(
  supported: SupportedResponse,
  network: string,
): SupportedResponse['kinds'][number] | undefined {
  return supported.kinds.find(
    (kind) =>
      kind.network === network &&
      kind.scheme === 'exact' &&
      isPayableAsset(network, kind.extra?.['asset']),
  );
}

// ── Network Priority List Builder ─────────────────────────────────

function buildViableNetworkList(
  accepts: ReadonlyArray<PayableOffer>,
  balances: ReadonlyMap<string, { raw: string }>,
  requiredAmount: string,
  preference: NetworkPreference | undefined,
): ResolvedPaymentOption[] {
  const remaining = [...accepts];
  const result: ResolvedPaymentOption[] = [];

  while (remaining.length > 0) {
    const selected = selectNetwork(remaining, balances, requiredAmount, preference);
    if (!selected) break;
    result.push(selected);
    // Remove the selected network from remaining accepts
    const idx = remaining.findIndex((e) => e.network === selected.network);
    if (idx !== -1) {
      remaining.splice(idx, 1);
    }
  }

  return result;
}

/** Moves a network to the front. The order stays the same when it is not in the list. */
function putNetworkFirst(
  options: ReadonlyArray<ResolvedPaymentOption>,
  network: string,
): ResolvedPaymentOption[] {
  return [
    ...options.filter((option) => option.network === network),
    ...options.filter((option) => option.network !== network),
  ];
}

// ── Single-Network Payment Attempt ────────────────────────────────

/** The reader changed the preference meanwhile, so no other network may be tried either. */
const PREFERENCE_CHANGED = { success: false, stopped: true, reason: PAGE_CHANGED_MESSAGE } as const;

type AttemptOptions = Pick<PayOptions, 'deductedAt'> & Required<Pick<PayOptions, 'onRealSignature'>>;

async function attemptPaymentOnNetwork(
  tabId: number,
  pageState: ActivePageState,
  wallet: WalletData,
  privateKey: string,
  resolved: ResolvedPaymentOption,
  supported: SupportedResponse,
  requestId: string,
  { deductedAt, onRealSignature }: AttemptOptions,
): Promise<
  | { success: true; response: MessageResponse; optimisticReturned?: boolean }
  /** `refused` means that the facilitator already had the signed payment. */
  | { success: false; reason: string; stopped?: true; refused?: true }
> {
  // Find the matching signal offer for maxTimeoutSeconds and extra fields
  const signalOffer = pageState.signal.accepts.find((a) => a.network === resolved.network);
  const offer = {
    scheme: signalOffer?.scheme ?? 'exact',
    network: resolved.network,
    amount: pageState.price,
    asset: resolved.asset,
    payTo: resolved.payTo,
    maxTimeoutSeconds: signalOffer?.maxTimeoutSeconds,
    extra: signalOffer?.extra,
  };

  if (!(await isPageOpen(tabId, pageState))) {
    throw new Error('The page was closed before the payment was sent');
  }
  // The servers named by the page may take long to answer, here and in /verify
  if (!isNetworkAllowed(offer.network, await readNetworkPreference())) return PREFERENCE_CHANGED;

  const supportedKind = findSupportedKind(supported, offer.network);

  if (!supportedKind) {
    return {
      success: false,
      reason: `Network ${offer.network} is not supported by facilitator`,
    };
  }

  // Validate asset matches network
  const expectedAsset = getExpectedAsset(offer.network);
  if (!expectedAsset) {
    return {
      success: false,
      reason: `Unsupported network ${offer.network}`,
    };
  }
  if (expectedAsset.toLowerCase() !== offer.asset.toLowerCase()) {
    return {
      success: false,
      reason: `Unsupported asset ${offer.asset} for network ${offer.network}`,
    };
  }

  // Initialize x402 payment client with wildcard EVM support
  initializePaymentClient(privateKey);

  // The wallet belongs only in `payTo`, never in `extra`
  const { payTo: _payTo, ...extra }: Record<string, unknown> = {
    ...(offer.extra as Record<string, unknown> | undefined ?? {}),
    ...(supportedKind.extra ?? {}),
  };

  const paymentRequirements: PaymentRequirements = {
    scheme: 'exact',
    network: offer.network as `${string}:${string}`,
    asset: offer.asset,
    amount: offer.amount,
    payTo: offer.payTo,
    maxTimeoutSeconds: Math.min(offer.maxTimeoutSeconds ?? 300, MAX_AUTHORIZATION_SECONDS),
    extra,
  };

  // Saved before anything is signed, so that auto-pay stops whatever the answer is
  const isReal = !isTestnet(offer.network);
  if (isReal) await updateActivePage(tabId, pageState, { realPaymentSigned: true });

  // Create signed payment payload via x402 library (EIP-3009)
  let paymentPayload: PaymentPayload;
  try {
    paymentPayload = await createSignedPayload({ url: pageState.url, description: '', mimeType: '' }, paymentRequirements);
  } catch (err) {
    if (!isReal) throw err;
    await bestEffort('page state', () => updateActivePage(tabId, pageState, { realPaymentSigned: pageState.realPaymentSigned }));
    return { success: false, reason: err instanceof Error ? err.message : 'Signing failed' };
  }
  if (isReal) onRealSignature({ network: offer.network, payload: paymentPayload });

  // Verify before settling (unless skip-verify setting is enabled)
  const settingsData = await chrome.storage.local.get('settings');
  const settings = (settingsData['settings'] as Record<string, unknown> | undefined) ?? {};
  const skipVerify = settings['skipVerify'] === true;

  if (!skipVerify) {
    let verifyResult: VerifyResponse;
    try {
      verifyResult = await verify(
        pageState.facilitatorUrl,
        pageState.publisherKey,
        paymentPayload,
        paymentRequirements,
      );
    } catch (err) {
      // Only a clear refusal lets the next test network be tried. After a real one, the reader decides
      if (!isReal && !(isFacilitatorRefusal(err) && err.refused)) throw err;
      return { success: false, refused: true, reason: err instanceof Error ? err.message : 'Verification failed' };
    }

    if (!verifyResult.isValid) {
      return {
        success: false,
        refused: true,
        reason: `Payment verification failed: ${verifyResult.invalidReason ?? 'unknown'}`,
      };
    }
  }

  if (!(await isPageOpen(tabId, pageState))) {
    throw new Error('The page was closed before the payment was sent');
  }
  if (!isNetworkAllowed(offer.network, await readNetworkPreference())) return PREFERENCE_CHANGED;

  const record: PaymentRecord = {
    requestId,
    origin: pageState.origin,
    url: pageState.url,
    amount: offer.amount,
    formattedAmount: formatUsdcFromString(offer.amount),
    network: offer.network,
    asset: offer.asset,
    from: wallet.address,
    to: offer.payTo,
    txHash: '',
    status: 'pending',
    timestamp: Date.now(),
  };

  // From here until the facilitator clearly refuses, the page counts as charged.
  // A refusal brings back the earlier record: it may be of a payment whose
  // outcome is still unknown.
  const earlier = (await getPagePayment(tabId, pageState)) ?? null;
  await setPagePayment(tabId, pageState, { status: 'settling' });

  if (pageState.optimistic) {
    // -- Optimistic flow: notify immediately, settle in background --
    console.log(`[paperwall ${ts()}] Optimistic flow: unlocking content immediately, settling in background`);

    try {
      await addPayment(record);
      await savePendingPayment(requestId, tabId, pageState);
    } catch (err) {
      // Nothing was sent to the facilitator yet
      await setPagePayment(tabId, pageState, earlier);
      throw err;
    }

    void postToPage(tabId, pageState, { type: 'PAYMENT_OPTIMISTIC', amount: offer.amount });
    setBadge(tabId, '\u23F3', BADGE_COLORS.detected);

    // Settle in background (don't await before returning)
    void settleInBackground(tabId, pageState, record, paymentPayload, paymentRequirements, { deductedAt, earlier });

    return {
      success: true,
      optimisticReturned: true,
      response: { success: true, optimistic: true, network: offer.network },
    };
  }

  // -- Non-optimistic flow --
  console.log(`[paperwall ${ts()}] Non-optimistic flow: waiting for settlement before unlocking`);

  let settleResult: SettleResponse;
  try {
    settleResult = await sendPayment(pageState, paymentPayload, paymentRequirements);
  } catch (err) {
    if (isOutcomeUnknown(err)) {
      // Paying on another network could charge the reader twice, so stop here
      await bestEffort('page payment', () => setPagePayment(tabId, pageState, { status: 'unknown' }));
      await bestEffort('history', () => addPayment(record));
      throw err;
    }
    // Settlement failed on this network
    await bestEffort('page payment', () => setPagePayment(tabId, pageState, earlier));
    return { success: false, refused: true, reason: err instanceof Error ? err.message : 'Settlement failed' };
  }

  // The reader was charged. From here on nothing may report a failed payment
  // to the caller, which would charge again on the next network.
  const receipt = buildReceipt(settleResult, record);
  await bestEffort('page payment', () => setPagePayment(tabId, pageState, { status: 'paid', receipt }));
  await bestEffort('history', () => addPayment({ ...record, txHash: receipt.txHash, status: 'confirmed' }));
  console.log(`[paperwall ${ts()}] Settlement confirmed:`, { requestId, txHash: receipt.txHash });

  setBadge(tabId, '\u2713', BADGE_COLORS.success);
  void postToPage(tabId, pageState, { type: 'PAYMENT_COMPLETE', success: true, receipt });

  return {
    success: true,
    response: {
      success: true,
      transaction: receipt.txHash,
      network: receipt.network,
      payer: receipt.payer,
      receipt,
    },
  };
}

/** Settles a payment. Whatever the outcome, the cached balance may be wrong after it. */
async function sendPayment(
  page: ActivePageState,
  payload: PaymentPayload,
  requirements: PaymentRequirements,
): Promise<SettleResponse> {
  try {
    return await settle(page.facilitatorUrl, page.publisherKey, payload, requirements);
  } finally {
    clearBalanceCache();
  }
}

function buildReceipt(settled: SettleResponse, record: PaymentRecord): PageReceipt {
  return {
    txHash: settled.transaction,
    // What was signed, not what the facilitator reports
    network: record.network,
    amount: record.amount,
    from: record.from,
    to: record.to,
    payer: settled.payer,
  };
}

// ── Background Settlement ───────────────────────────────────────────

async function settleInBackground(
  tabId: number,
  page: ActivePageState,
  record: PaymentRecord,
  paymentPayload: PaymentPayload,
  paymentRequirements: PaymentRequirements,
  { deductedAt, earlier }: Pick<PayOptions, 'deductedAt'> & { readonly earlier: PagePayment | null },
): Promise<void> {
  const { requestId } = record;
  const isReal = !isTestnet(record.network);
  let refused = false;
  console.log(`[paperwall ${ts()}] Background settlement started for request:`, requestId);

  try {
    // Only an answer from settle() decides whether the reader was charged. A
    // storage error afterwards must not reopen the payment.
    const outcome = await sendPayment(page, paymentPayload, paymentRequirements).then(
      (result) => ({ receipt: buildReceipt(result, record) }),
      (error: unknown) => ({ error }),
    );

    if ('receipt' in outcome) {
      const { receipt } = outcome;
      console.log(`[paperwall ${ts()}] Settlement confirmed:`, { requestId, txHash: receipt.txHash });
      await bestEffort('page payment', () => setPagePayment(tabId, page, { status: 'paid', receipt }));
      await bestEffort('history', () =>
        updatePaymentStatus(requestId, 'confirmed', { txHash: receipt.txHash, settledAt: Date.now() }));
      void postToPage(tabId, page, { type: 'PAYMENT_CONFIRMED', success: true, receipt });
      await setBadgeOnPage(tabId, page, '\u2713', BADGE_COLORS.success);
      return;
    }

    const reason = outcome.error instanceof Error ? outcome.error.message : 'Settlement failed';
    console.error(`[paperwall ${ts()}] Settlement failed:`, { requestId, error: reason });

    const outcomeUnknown = isOutcomeUnknown(outcome.error);
    const errorMessage = outcomeUnknown
      ? reason
      : refusalMessage(isReal || page.realPaymentSigned === true, earlier);
    if (outcomeUnknown) {
      // The history record stays pending, and the budget stays deducted
      await bestEffort('page payment', () => setPagePayment(tabId, page, { status: 'unknown' }));
    } else {
      refused = true;
      // Before the page can be paid again, so that the popup never shows the refused network
      if (isReal) await bestEffort('refused networks', () => saveRefusal(tabId, page, record.network));
      await bestEffort('page payment', () => setPagePayment(tabId, page, earlier));
      const error = isInsufficientFunds(reason)
        ? insufficientBalance(new Map(), page.price, isReal).error
        : refusalMessage(isReal);
      await bestEffort('history', () => updatePaymentStatus(requestId, 'failed', { error }));
      if (deductedAt !== undefined) {
        const signed = isReal ? { network: record.network, payload: paymentPayload } : undefined;
        await bestEffort('budget refund', () => returnBudget(page, deductedAt, signed));
      }
    }
    void postToPage(tabId, page, { type: 'PAYMENT_SETTLE_FAILED', success: false, error: errorMessage });
    await setBadgeOnPage(tabId, page, '!', BADGE_COLORS.error);
  } finally {
    paymentsInProgress.delete(tabId);
    await bestEffort('pending payment', () => removePendingPayment(requestId));
  }
  // Last, because it waits for the networks: it lets the refused ones be tried again when no other is left
  if (refused && isReal) {
    await bestEffort('refused networks', () => forgetRefusalsIfNoneLeft(tabId, page, record.from, record.network));
  }
}

// ── Pending Payments ────────────────────────────────────────────────

type PendingPayments = Record<string, Record<string, unknown>>;

async function readPendingPayments(): Promise<PendingPayments> {
  const data = await chrome.storage.session.get('pendingPayments');
  return (data['pendingPayments'] as PendingPayments | undefined) ?? {};
}

// Two tabs may pay at once, so changes to the shared list wait for each other
let pendingQueue: Promise<unknown> = Promise.resolve();

function changePendingPayments(change: (pending: PendingPayments) => void): Promise<void> {
  const run = pendingQueue.then(async () => {
    const pending = await readPendingPayments();
    change(pending);
    await chrome.storage.session.set({ pendingPayments: pending });
  });
  pendingQueue = run.catch(() => undefined);
  return run;
}

/** Remembers an in-flight payment for recovery after a service worker restart. */
function savePendingPayment(requestId: string, tabId: number, page: ActivePageState): Promise<void> {
  return changePendingPayments((pending) => {
    pending[requestId] = {
      requestId,
      tabId,
      page: { pageId: page.pageId, url: page.url, requestId: page.requestId },
      signedAt: Date.now(),
    };
  });
}

function removePendingPayment(requestId: string): Promise<void> {
  return changePendingPayments((pending) => {
    delete pending[requestId];
  });
}

// ── SW Restart Recovery ─────────────────────────────────────────────

const PENDING_TIMEOUT_MS = 60_000;

export async function recoverPendingPayments(): Promise<void> {
  await markInterruptedPayments();

  const pending = await readPendingPayments();
  const now = Date.now();

  for (const payment of Object.values(pending)) {
    const signedAt = (payment['signedAt'] as number) ?? 0;
    const tabId = (payment['tabId'] as number) ?? 0;
    const page = payment['page'] as (PageIdentity & { requestId?: string }) | undefined;
    if (!page) continue;

    const errorMsg = now - signedAt > PENDING_TIMEOUT_MS
      ? 'Settlement timeout (service worker restarted)'
      : 'Settlement interrupted (service worker restarted)';

    // The history record stays pending: the payment may have gone through.
    // Every message waits for the recovery, so do not wait for the page.
    void postToPage(tabId, page, { type: 'PAYMENT_SETTLE_FAILED', success: false, error: errorMsg });
  }

  await chrome.storage.session.set({ pendingPayments: {} });
}

// ── History Handler ─────────────────────────────────────────────────

async function handleGetHistory(
  message: Record<string, unknown>,
): Promise<MessageResponse> {
  const limit = (message['limit'] as number | undefined) ?? 10;
  const offset = (message['offset'] as number | undefined) ?? 0;

  try {
    const records = await getHistory(limit, offset);
    return { success: true, records };
  } catch (err) {
    const errorMessage =
      err instanceof Error ? err.message : 'Unknown error';
    return { success: false, error: errorMessage };
  }
}

async function handleGetHistorySettings(): Promise<MessageResponse> {
  const recordingEnabled = await isHistoryRecordingEnabled();
  return { success: true, recordingEnabled };
}

async function handleSetHistoryRecording(enabled: boolean): Promise<MessageResponse> {
  await setHistoryRecordingEnabled(enabled);
  return { success: true, recordingEnabled: enabled };
}

async function handleClearHistory(): Promise<MessageResponse> {
  await clearHistory();
  return { success: true };
}

// ── Network Preference Handlers ─────────────────────────────────────

async function handleGetNetworkPreference(): Promise<MessageResponse> {
  const stored = await readNetworkPreference();
  if (stored.status === 'invalid') {
    console.warn(`[paperwall ${ts()}] Stored network preference is invalid:`, stored.problem);
    return { success: true, preference: null, invalid: true };
  }
  return { success: true, preference: stored.status === 'valid' ? stored.preference : null };
}

// ── Helpers ─────────────────────────────────────────────────────────

/**
 * True when a payment may have gone through although no confirmation arrived.
 * The error name is set by settle() in facilitator.ts.
 */
function isOutcomeUnknown(err: unknown): boolean {
  return err instanceof Error && err.name === 'SettlementUnknownError';
}

/**
 * True when the facilitator answered with an error before any settlement. An
 * unsafe facilitator URL is not a refusal: nothing was ever sent.
 */
function isFacilitatorRefusal(err: unknown): err is FacilitatorError {
  return err instanceof Error && err.name === 'FacilitatorError' && (err as FacilitatorError).code !== 'INVALID_URL';
}

/** Runs bookkeeping that must not change the outcome of a payment. */
async function bestEffort(what: string, task: () => Promise<unknown>): Promise<void> {
  try {
    await task();
  } catch (err) {
    console.error(`[paperwall ${ts()}] Could not save ${what}:`, err);
  }
}

/** True for the USDC of a known network, which is also what a missing asset means. */
function isPayableAsset(network: string, asset: unknown): boolean {
  const expected = getExpectedAsset(network);
  if (!expected) return false;
  if (asset === undefined) return true;
  return typeof asset === 'string' && asset.toLowerCase() === expected.toLowerCase();
}

/** Longest time a signed authorization may stay usable. */
const MAX_AUTHORIZATION_SECONDS = 600;

// Far above what a real signal needs (about 1 KB with four networks)
const MAX_PAGE_STATE_LENGTH = 32_768;
const MAX_ID_LENGTH = 128;

/** Reads an ID sent by a page, which may be missing or malformed. */
function readId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH
    ? value
    : undefined;
}

/**
 * Sends a payment message to the page it belongs to. The tab may show another
 * page by now, so the content script drops messages with another page ID or URL.
 * Never rejects, and must not hold up a payment: a frozen tab may never answer.
 */
async function postToPage(
  tabId: number,
  page: PageIdentity & Pick<ActivePageState, 'requestId'>,
  message: Record<string, unknown>,
): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, {
      ...message,
      requestId: await currentRequestId(tabId, page),
      pageId: page.pageId,
      url: pageUrl(page.url),
    });
  } catch {
    // The tab may be closed
  }
}

/** Tells a page that announced itself again about its earlier payment. */
async function sendEarlierResult(
  tabId: number,
  page: ActivePageState,
  payment: PagePayment,
): Promise<void> {
  if (payment.receipt) {
    await postToPage(tabId, page, { type: 'PAYMENT_CONFIRMED', success: true, receipt: payment.receipt });
  } else if (page.optimistic) {
    await postToPage(tabId, page, { type: 'PAYMENT_OPTIMISTIC', amount: page.price });
  }
}

/** Sets the badge only while the tab still shows the page it is about. */
async function setBadgeOnPage(
  tabId: number,
  page: PageIdentity,
  text: string,
  color: string,
): Promise<void> {
  await bestEffort('badge', async () => {
    if (await isPageOpen(tabId, page)) setBadge(tabId, text, color);
  });
}

function setBadge(tabId: number, text: string, color: string): void {
  // The calls reject when the tab was closed, and throw on Firefox Android
  const ignore = (err: unknown): void => console.warn('Badge API unavailable:', err);
  try {
    Promise.resolve(chrome.action.setBadgeText({ tabId, text })).catch(ignore);
  } catch (err) {
    ignore(err);
  }
  try {
    Promise.resolve(chrome.action.setBadgeBackgroundColor({ tabId, color })).catch(ignore);
  } catch (err) {
    ignore(err);
  }
}

function setBadgeError(tabId: number): void {
  setBadge(tabId, '!', BADGE_COLORS.error);
}

// Formatting functions moved to shared/format.ts

async function handleExportPrivateKey(password: string): Promise<MessageResponse> {
  if (unlockInProgress) {
    return { success: false, error: 'Another unlock attempt is in progress. Please wait.' };
  }
  unlockInProgress = true;
  try {
    // Share brute-force lockout with unlock handler
    const bfState = await getBruteForceState();
    if (Date.now() < bfState.lockedUntil) {
      const remaining = Math.ceil((bfState.lockedUntil - Date.now()) / 1000);
      return { success: false, error: `Too many attempts. Try again in ${remaining}s` };
    }

    const data = await chrome.storage.local.get('wallet');
    const wallet = data['wallet'] as WalletData | undefined;

    if (!wallet) {
      return { success: false, error: 'No wallet found' };
    }

    try {
      const privateKey = await decryptKey(
        password,
        wallet.encryptedKey,
        wallet.keySalt,
        wallet.keyIv,
      );
      await setBruteForceState({ unlockAttempts: 0, lockedUntil: 0 });
      return { success: true, privateKey };
    } catch {
      const newAttempts = bfState.unlockAttempts + 1;
      if (newAttempts >= MAX_UNLOCK_ATTEMPTS) {
        await setBruteForceState({
          lockedUntil: Date.now() + LOCKOUT_DURATION_MS,
          unlockAttempts: 0,
        });
        return { success: false, error: 'Too many incorrect attempts. Wallet locked for 5 minutes.' };
      }
      await setBruteForceState({ unlockAttempts: newAttempts, lockedUntil: bfState.lockedUntil });
      const attemptsLeft = MAX_UNLOCK_ATTEMPTS - newAttempts;
      return { success: false, error: `Wrong password. ${attemptsLeft} attempt${attemptsLeft === 1 ? '' : 's'} remaining.` };
    }
  } finally {
    unlockInProgress = false;
  }
}

async function handleImportPrivateKey(
  rawKey: string,
  password: string,
): Promise<MessageResponse> {
  // Normalize: strip 0x prefix
  const normalized = rawKey.startsWith('0x') ? rawKey.slice(2) : rawKey;

  // Validate: must be 64 hex chars
  if (!/^[0-9a-fA-F]{64}$/.test(normalized)) {
    return { success: false, error: 'Invalid private key format' };
  }

  // Validate: derive address (throws if scalar out of range)
  let address: string;
  try {
    const { privateKeyToAddress } = await import('viem/accounts');
    address = privateKeyToAddress(`0x${normalized}`);
  } catch {
    return { success: false, error: 'Invalid private key value' };
  }

  try {
    const encrypted = await encryptKey(password, `0x${normalized}`);
    const walletData: WalletData = {
      address,
      encryptedKey: encrypted.encryptedKey,
      keySalt: encrypted.keySalt,
      keyIv: encrypted.keyIv,
    };
    await chrome.storage.local.set({ wallet: walletData });
    // Force re-lock: clear the session-cached private key
    await chrome.storage.session.set({ privateKey: null });
    await setBruteForceState({ unlockAttempts: 0, lockedUntil: 0 });
    return { success: true, address };
  } catch {
    return { success: false, error: 'Encryption failed' };
  }
}

// ── Router ──────────────────────────────────────────────────────────

let recovery: Promise<void> = Promise.resolve();

export function handleMessage(
  message: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
  sendResponse: SendResponse,
): boolean {
  const type = message['type'] as string | undefined;

  // Sensitive operations: only allow from extension pages (popup, options).
  // PAGE_HAS_PAPERWALL is intentionally excluded from this list: it is sent by
  // the content script running on publisher pages, not the popup. The x402 Tier 1
  // trust model intentionally accepts publisher-reported payment parameters
  // (price, facilitatorUrl, network) as part of the protocol design — restriction
  // of PAGE_HAS_PAPERWALL to extension origins would break the payment detection
  // flow entirely. This is by design, not an oversight.
  const sensitiveTypes = [
    'CREATE_WALLET', 'UNLOCK_WALLET', 'SIGN_AND_PAY', 'GET_BALANCE',
    'GET_BALANCES_ALL_NETWORKS', 'GET_HISTORY', 'EXPORT_PRIVATE_KEY', 'IMPORT_PRIVATE_KEY',
    'GET_AUTO_PAY_RULES', 'AUTO_PAY_TRUST_SITE', 'AUTO_PAY_REMOVE_SITE',
    'AUTO_PAY_UPDATE_SITE', 'AUTO_PAY_UPDATE_GLOBALS', 'AUTO_PAY_TOGGLE_PAUSE',
    'AUTO_PAY_ADD_DENYLIST', 'AUTO_PAY_REMOVE_DENYLIST', 'AUTO_PAY_INIT_DEFAULTS',
    'DISMISS_EXPLAINER', 'GET_HISTORY_SETTINGS', 'SET_HISTORY_RECORDING', 'CLEAR_HISTORY',
    'GET_NETWORK_PREFERENCE', 'SET_NETWORK_PREFERENCE', 'GET_PAGE_STATE',
  ];
  if (sensitiveTypes.includes(type ?? '')) {
    // sender.url starts with the extension scheme (chrome-extension:// on Chrome/Edge,
    // moz-extension:// on Firefox) — getURL('') returns the correct scheme at runtime.
    // Guard: fail-closed if getURL returns '' — startsWith('') would vacuously match any URL.
    const extensionOrigin = chrome.runtime.getURL('');
    if (!extensionOrigin || !sender.url?.startsWith(extensionOrigin)) {
      sendResponse({ success: false, error: 'Unauthorized sender' });
      return true;
    }
  }

  const handle = async () => {
    // Payments interrupted by the last restart must be marked before any answer
    await recovery;
    switch (type) {
      case 'CREATE_WALLET': {
        const password = message['password'];
        if (typeof password !== 'string' || password.length === 0) {
          return { success: false, error: 'Invalid password: must be a non-empty string' };
        }
        return withKeyLock(() => handleCreateWallet(password, message['replaceAddress']));
      }
      case 'GET_WALLET_STATE':
        return handleGetWalletState();
      case 'UNLOCK_WALLET': {
        const password = message['password'];
        if (typeof password !== 'string' || password.length === 0) {
          return { success: false, error: 'Invalid password: must be a non-empty string' };
        }
        return handleUnlockWallet(password);
      }
      case 'GET_BALANCE':
        return handleGetBalance();
      case 'GET_BALANCES_ALL_NETWORKS':
        return handleGetBalancesAllNetworks();
      case 'PAGE_HAS_PAPERWALL':
        return handlePageHasPaperwall(message, sender);
      case 'PAGE_LEFT':
        return handlePageLeft(message, sender);
      case 'GET_PAGE_STATE':
        return handleGetPageState(message);
      case 'SIGN_AND_PAY': {
        const tabId = message['tabId'];
        if (typeof tabId !== 'number') {
          return { success: false, error: 'Invalid tabId: must be a number' };
        }
        const pageId = message['pageId'];
        const url = message['url'];
        const price = message['price'];
        const network = message['network'];
        if (
          typeof pageId !== 'string' || typeof url !== 'string' ||
          typeof price !== 'string' || typeof network !== 'string'
        ) {
          return { success: false, error: 'Invalid parameters: pageId, url, price and network required' };
        }
        const networkPreference = message['networkPreference'];
        return handleSignAndPay(tabId, {
          autoPay: false,
          approved: { pageId, url, price, network, networkPreference },
        });
      }
      case 'GET_HISTORY':
        return handleGetHistory(message);
      case 'GET_HISTORY_SETTINGS':
        return handleGetHistorySettings();
      case 'SET_HISTORY_RECORDING': {
        const enabled = message['enabled'];
        if (typeof enabled !== 'boolean') {
          return { success: false, error: 'Invalid parameters: enabled (boolean) required' };
        }
        return handleSetHistoryRecording(enabled);
      }
      case 'CLEAR_HISTORY':
        return handleClearHistory();
      case 'GET_NETWORK_PREFERENCE':
        return handleGetNetworkPreference();
      case 'SET_NETWORK_PREFERENCE':
        return { success: true, preference: await setNetworkPreference(message['preference']) };
      case 'EXPORT_PRIVATE_KEY': {
        const password = message['password'];
        if (typeof password !== 'string' || password.length === 0) {
          return { success: false, error: 'Invalid password' };
        }
        return handleExportPrivateKey(password);
      }
      case 'IMPORT_PRIVATE_KEY': {
        const privateKey = message['privateKey'];
        const password = message['password'];
        if (typeof privateKey !== 'string' || typeof password !== 'string' || password.length === 0) {
          return { success: false, error: 'Invalid parameters' };
        }
        return withKeyLock(() => handleImportPrivateKey(privateKey, password));
      }
      case 'GET_AUTO_PAY_RULES': {
        // The popup draws the limits again when they change
        void bestEffort('held budget', releaseExpiredHolds);
        const rules = await getAutoPayRules();
        return { success: true, rules };
      }
      case 'AUTO_PAY_TRUST_SITE': {
        const siteOrigin = message['origin'];
        const maxAmountRaw = message['maxAmountRaw'];
        if (typeof siteOrigin !== 'string' || typeof maxAmountRaw !== 'string') {
          return { success: false, error: 'Invalid parameters: origin and maxAmountRaw required' };
        }
        const monthlyBudgetRaw = message['monthlyBudgetRaw'] as string | undefined;
        await trustSite(siteOrigin, maxAmountRaw, monthlyBudgetRaw);
        return { success: true };
      }
      case 'AUTO_PAY_REMOVE_SITE': {
        const siteOrigin = message['origin'];
        if (typeof siteOrigin !== 'string') {
          return { success: false, error: 'Invalid parameters: origin required' };
        }
        await removeSite(siteOrigin);
        return { success: true };
      }
      case 'AUTO_PAY_UPDATE_SITE': {
        const siteOrigin = message['origin'];
        if (typeof siteOrigin !== 'string') {
          return { success: false, error: 'Invalid parameters: origin required' };
        }
        const changes: { maxAmountRaw?: string; monthlyBudgetRaw?: string } = {};
        if (typeof message['maxAmountRaw'] === 'string') changes.maxAmountRaw = message['maxAmountRaw'];
        if (typeof message['monthlyBudgetRaw'] === 'string') changes.monthlyBudgetRaw = message['monthlyBudgetRaw'];
        await updateSite(siteOrigin, changes);
        return { success: true };
      }
      case 'AUTO_PAY_UPDATE_GLOBALS': {
        const globalsChanges: { dailyLimitRaw?: string; monthlyLimitRaw?: string; defaultSiteBudgetRaw?: string; defaultMaxAmountRaw?: string } = {};
        if (typeof message['dailyLimitRaw'] === 'string') globalsChanges.dailyLimitRaw = message['dailyLimitRaw'];
        if (typeof message['monthlyLimitRaw'] === 'string') globalsChanges.monthlyLimitRaw = message['monthlyLimitRaw'];
        if (typeof message['defaultSiteBudgetRaw'] === 'string') globalsChanges.defaultSiteBudgetRaw = message['defaultSiteBudgetRaw'];
        if (typeof message['defaultMaxAmountRaw'] === 'string') globalsChanges.defaultMaxAmountRaw = message['defaultMaxAmountRaw'];
        await updateGlobals(globalsChanges);
        return { success: true };
      }
      case 'AUTO_PAY_TOGGLE_PAUSE': {
        const enabled = message['enabled'];
        if (typeof enabled !== 'boolean') {
          return { success: false, error: 'Invalid parameters: enabled (boolean) required' };
        }
        await toggleEnabled(enabled);
        return { success: true };
      }
      case 'AUTO_PAY_ADD_DENYLIST': {
        const siteOrigin = message['origin'];
        if (typeof siteOrigin !== 'string') {
          return { success: false, error: 'Invalid parameters: origin required' };
        }
        await addToDenylist(siteOrigin);
        return { success: true };
      }
      case 'AUTO_PAY_REMOVE_DENYLIST': {
        const siteOrigin = message['origin'];
        if (typeof siteOrigin !== 'string') {
          return { success: false, error: 'Invalid parameters: origin required' };
        }
        await removeFromDenylist(siteOrigin);
        return { success: true };
      }
      case 'AUTO_PAY_INIT_DEFAULTS': {
        const dailyLimitRaw = message['dailyLimitRaw'];
        const monthlyLimitRaw = message['monthlyLimitRaw'];
        const defaultSiteBudgetRaw = message['defaultSiteBudgetRaw'];
        if (typeof dailyLimitRaw !== 'string' || typeof monthlyLimitRaw !== 'string' || typeof defaultSiteBudgetRaw !== 'string') {
          return { success: false, error: 'Invalid parameters: dailyLimitRaw, monthlyLimitRaw, defaultSiteBudgetRaw required' };
        }
        await initializeDefaults(dailyLimitRaw, monthlyLimitRaw, defaultSiteBudgetRaw);
        return { success: true };
      }
      case 'DISMISS_EXPLAINER': {
        await dismissExplainer();
        return { success: true };
      }
      case 'SIGN_ONLY':
        return { success: false, error: 'SIGN_ONLY not yet implemented (Tier 3)' };
      default:
        return { success: false, error: `Unknown message type: ${type}` };
    }
  };

  handle()
    .then(sendResponse)
    .catch((err) => {
      const errorMessage =
        err instanceof Error ? err.message : 'Unknown error';
      sendResponse({ success: false, error: errorMessage });
    });

  // Return true to indicate async response
  return true;
}

/** @internal Reset brute-force counter state. Use only in tests. */
export async function _resetBruteForceStateForTest(): Promise<void> {
  if (process.env.NODE_ENV !== 'test') return;
  await setBruteForceState({ unlockAttempts: 0, lockedUntil: 0 });
}

/** @internal Reset per-tab module state. Use only in tests. */
export function _resetPageStateForTest(): void {
  if (process.env.NODE_ENV !== 'test') return;
  paymentsInProgress.clear();
}

// ── Service Worker Registration ─────────────────────────────────────

export function registerMessageRouter(): void {
  chrome.runtime.onMessage.addListener(handleMessage);

  // Clean up active pages when tabs are closed
  chrome.tabs.onRemoved.addListener((tabId: number) => {
    forgetTab(tabId).catch(console.warn);
  });

  // Recover any pending optimistic payments from previous SW lifecycle
  recovery = recoverPendingPayments().catch(console.warn);
}
