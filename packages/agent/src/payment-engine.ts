/**
 * Payment engine — orchestrates the full x402 payment flow.
 *
 * Detection priority:
 *   1. HTTP 402 → @x402/fetch handles it (fallback for non-Paperwall servers)
 *   2. HTTP 200 + meta tag mode="client" → agent calls facilitator directly
 *   3. HTTP 200 + meta tag mode="server" → agent signs + POSTs to paymentUrl
 *   4. HTTP 200 + no meta tag → return content as-is (no payment)
 */

import { privateKeyToAccount } from 'viem/accounts';
import { wrapFetchWithPayment, x402Client, x402HTTPClient, decodePaymentResponseHeader } from '@x402/fetch';
import { ExactEvmScheme, toClientEvmSigner } from '@x402/evm';
import { parseMetaTag, parseScriptTag, parseInitCall } from './meta-tag.js';
import type { AcceptedPayment } from './meta-tag.js';
import { fetchSupported, getSupported, readPayTo, settle, supportsExact, PaymentNotAcceptedError } from './facilitator.js';
import type { SupportedResponse } from './facilitator.js';
import { submitPayment } from './publisher-client.js';
import { assertAllowedUrl } from './url-validation.js';
import { resolvePrivateKey, getBalance } from './wallet.js';
import { smallestToUsdc, isValidUsdcAmount, USDC_AMOUNT_FORMAT_HINT, describeInvalidBudget } from './budget.js';
import type { BudgetCheckResult } from './budget.js';
import { reserveBudget, PAYMENT_ANSWER_DEADLINE_MS } from './budget-reservation.js';
import { appendPayment } from './history.js';
import { log } from './logger.js';
import { getExpectedAsset, getPaymentSpendControls, resolveRequiredNetwork } from './networks.js';
import { rankOffers, selectNetwork } from './network-selector.js';
import { readNetworkPreference, describeInvalidNetworkPreference, NETWORK_PREFERENCE_HINT } from './network-preference.js';

export interface FetchOptions {
  readonly maxPrice?: string;
  /**
   * The only network to pay on. Leave undefined to fall back to
   * PAPERWALL_NETWORK, then to automatic selection.
   */
  readonly network?: string;
  readonly timeout?: number;
  /**
   * Explicit optimistic-settlement choice (e.g. from `--no-optimistic`).
   * Leave undefined to fall back to PAPERWALL_OPTIMISTIC, then to true.
   */
  readonly optimistic?: boolean;
}

// -- Optimistic Settlement Setting ---

/**
 * Resolve whether optimistic settlement is enabled.
 *
 * Precedence: explicit value (CLI flag / caller) > PAPERWALL_OPTIMISTIC env > true.
 * The env var disables optimistic settlement only when it is "false" or "0"
 * (case-insensitive, surrounding whitespace ignored); unset, empty or any
 * other value keeps the default (enabled).
 */
export function resolveOptimistic(explicit?: boolean): boolean {
  if (explicit !== undefined) return explicit;
  const env = process.env['PAPERWALL_OPTIMISTIC']?.trim().toLowerCase();
  return env !== 'false' && env !== '0';
}

// -- Pending Settlements ---

const pendingSettlements: Promise<void>[] = [];

/**
 * Wait for all in-flight optimistic settlements to complete.
 * Call before process exit to avoid losing background settlements.
 */
export async function flushPendingSettlements(): Promise<void> {
  await Promise.allSettled(pendingSettlements);
  pendingSettlements.length = 0;
}

interface PaymentInfo {
  readonly mode: 'client' | 'server' | '402';
  readonly amount: string;
  readonly amountFormatted: string;
  readonly asset: string;
  readonly network: string;
  readonly txHash: string;
  readonly payTo: string;
  readonly payer: string;
  readonly status?: 'pending' | 'confirmed' | 'failed';
}

interface FetchSuccess {
  readonly ok: true;
  readonly url: string;
  readonly statusCode: number;
  readonly contentType: string;
  readonly content: string;
  readonly payment?: PaymentInfo;
}

interface FetchDeclined {
  readonly ok: false;
  readonly error: string;
  readonly message: string;
  readonly url: string;
  readonly requestedAmount?: string;
  readonly requestedAmountFormatted?: string;
  readonly budgetReason?: BudgetCheckResult['reason'];
  /** Stored budget limits that are malformed (only with error "invalid_budget"). */
  readonly invalidKeys?: readonly string[];
}

interface FetchError {
  readonly ok: false;
  readonly error: string;
  readonly message: string;
  readonly url: string;
}

export type FetchResult = FetchSuccess | FetchDeclined | FetchError;

/**
 * Captured payment info from the @x402/fetch hooks during 402 flow.
 */
interface CapturedX402Payment {
  amount: string;
  network: string;
  payTo: string;
  asset: string;
  payer: string;
}

/**
 * Fetch a URL with automatic x402 payment handling.
 *
 * Detection priority:
 *   1. HTTP 402 → reserve the budget, then use @x402/fetch
 *   2. HTTP 200 + meta tag → client or server mode
 *   3. HTTP 200 + no meta tag → return content as-is
 */
export async function fetchWithPayment(
  url: string,
  fetchOptions: FetchOptions,
): Promise<FetchResult> {
  // Resolve the required network first: every payment path below reads it from options
  let options: FetchOptions;
  try {
    options = { ...fetchOptions, network: resolveRequiredNetwork(fetchOptions.network) };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      error: 'unsupported_network',
      message: `Unknown network (${message}). Use a supported CAIP-2 network identifier.`,
      url,
    };
  }
  const timeout = options.timeout ?? 30000;

  // Step 0: Reject a malformed price cap before any network activity.
  // An empty string keeps its historical meaning of "no cap" (checkBudget ignores it).
  if (options.maxPrice && !isValidUsdcAmount(options.maxPrice)) {
    return {
      ok: false,
      error: 'invalid_max_price',
      message: `Invalid max price "${options.maxPrice}": ${USDC_AMOUNT_FORMAT_HINT}`,
      url,
    };
  }

  // Step 0b: Only absolute http(s) URLs can be fetched
  const urlError = validateFetchUrl(url);
  if (urlError) {
    return { ok: false, error: 'invalid_url', message: urlError, url };
  }

  // Step 1: Make the initial fetch to detect what we're dealing with
  log(`Fetching ${url}...`);
  let response: Response;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    response = await fetch(url, { signal: controller.signal });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    const errorCode = message.includes('aborted') ? 'timeout' : 'network_error';
    return {
      ok: false,
      error: errorCode,
      message: `Failed to fetch: ${message}`,
      url,
    };
  } finally {
    // Always clear: a pending timer keeps the CLI process alive until it fires
    clearTimeout(timer);
  }

  // Step 2: If HTTP 402, handle via @x402/fetch flow
  if (response.status === 402) {
    return handle402Fallback(url, response, options, timeout);
  }

  // Step 3: HTTP 200 — check for meta tag
  const contentType = response.headers.get('content-type') ?? 'text/html';
  const html = await response.text();
  const metaTag = parseMetaTag(html) ?? parseScriptTag(html) ?? parseInitCall(html);

  // Step 4: No meta tag -> return content as-is
  if (!metaTag) {
    return {
      ok: true,
      url,
      statusCode: response.status,
      contentType,
      content: html,
      payment: undefined,
    };
  }

  // Step 5: Meta tag found — handle payment
  if (metaTag.accepts.length === 0) {
    return {
      ok: false,
      error: 'invalid_meta_tag',
      message: 'Meta tag has no accepted payment terms',
      url,
    };
  }

  // Step 5a: With a publisher key, the page may leave out the wallets: the facilitator has them
  let accepts = metaTag.accepts;
  let supported: SupportedResponse | undefined;
  if (metaTag.mode === 'client' && metaTag.publisherKey && accepts.some((a) => a.payTo === undefined)) {
    try {
      supported = await fetchSupported(metaTag.facilitatorUrl, metaTag.publisherKey);
      accepts = fillPayTo(accepts, supported);
    } catch (error: unknown) {
      return buildPaymentError(url, error);
    }
    if (accepts.length === 0) {
      return {
        ok: false,
        error: 'no_viable_network',
        message: 'No network this page offers can be used: the facilitator does not support it, or the publisher has no wallet on it',
        url,
      };
    }
  }

  // Step 5b: Resolve the best network to use
  const resolvedAccept = await resolvePaymentNetwork(url, accepts, options);
  if (!resolvedAccept.ok) {
    return resolvedAccept.result;
  }
  const accept = resolvedAccept.accept;

  log(`Payment detected: ${smallestToUsdc(accept.amount)} USDC on ${accept.network} (${metaTag.mode} mode)`);

  // Step 5c: Reserve the amount, so that concurrent payments cannot exceed a limit together
  const reservation = await reserveOrRefuse(url, accept.amount, options.maxPrice);
  if (!reservation.ok) {
    return reservation.result;
  }
  log(`Budget check: OK`);

  let settlement: Promise<void> | undefined;
  try {
    if (metaTag.mode === 'client') {
      const onBackgroundSettlement = (pending: Promise<void>): void => {
        settlement = pending.finally(reservation.release);
        pendingSettlements.push(settlement);
      };
      return await handleClientMode(url, response.status, contentType, html, metaTag, accept, options, onBackgroundSettlement, supported);
    }

    if (metaTag.mode === 'server') {
      if (!metaTag.paymentUrl) {
        return {
          ok: false,
          error: 'missing_payment_url',
          message: 'Server mode requires paymentUrl in meta tag but none was found',
          url,
        };
      }
      return await handleServerMode(
        url,
        response.status,
        { facilitatorUrl: metaTag.facilitatorUrl, publisherKey: metaTag.publisherKey, paymentUrl: metaTag.paymentUrl },
        accept,
      );
    }
  } finally {
    // A background settlement releases the amount once it is in the history
    if (!settlement) reservation.release();
  }

  return {
    ok: false,
    error: 'unsupported_mode',
    message: `Payment mode "${metaTag.mode}" is not supported`,
    url,
  };
}

/**
 * Resolved accept entry with all fields guaranteed present.
 */
interface ResolvedAccept {
  readonly network: string;
  readonly amount: string;
  readonly asset: string;
  readonly payTo: string;
}

type ResolveResult =
  | { readonly ok: true; readonly accept: ResolvedAccept }
  | { readonly ok: false; readonly result: FetchError };

/**
 * Give each offer without a wallet the one the facilitator has for the same
 * network. Drops the offers left without one, and those the facilitator can't
 * settle, so that another network is tried.
 */
function fillPayTo(
  accepts: readonly AcceptedPayment[],
  supported: SupportedResponse,
): AcceptedPayment[] {
  return accepts.flatMap((accept) => {
    if (!supportsExact(supported, accept.network)) return [];
    const payTo = accept.payTo ?? readPayTo(supported, accept.network);
    return payTo ? [{ ...accept, payTo }] : [];
  });
}

/**
 * Resolve which offer to pay, for a meta tag or an HTTP 402 response.
 *
 * An offer without a wallet is never used: the wallet of another offer may not
 * belong to the publisher on this network.
 *
 * - If a network is required (flag or PAPERWALL_NETWORK), only its offer can be
 *   used, and the stored preference is not read.
 * - Otherwise, pay on the first network with enough balance, in the order of the
 *   preference. When none has it, use the first one whose balance is unknown.
 */
async function resolvePaymentNetwork(
  url: string,
  offers: readonly AcceptedPayment[],
  options: FetchOptions,
): Promise<ResolveResult> {
  const refuse = (error: string, message: string): ResolveResult =>
    ({ ok: false, result: { ok: false, error, message, url } });

  const accepts = offers.flatMap((offer) => (offer.payTo ? [{ ...offer, payTo: offer.payTo }] : []));
  if (accepts.length === 0) {
    return refuse('invalid_meta_tag', 'No payTo address available in payment signal');
  }

  if (options.network) {
    const onNetwork = accepts.filter((a) => a.network === options.network);
    if (onNetwork.length === 0) {
      const advertised = accepts.map((a) => a.network).join(', ');
      return refuse('unsupported_network', `Publisher does not accept network ${options.network}. Accepted: ${advertised}`);
    }
    const accept = rankOffers(onNetwork)[0];
    return accept
      ? { ok: true, accept }
      : refuse('asset_mismatch', `Publisher has no valid USDC offer on network ${options.network}`);
  }

  const payable = rankOffers(accepts);
  if (payable.length === 0) {
    return refuse('no_viable_network', 'No supported network with sufficient balance found');
  }

  // Read for each payment, so that a running server follows a change at once
  const stored = readNetworkPreference();
  if (stored.status === 'invalid') {
    return refuse('invalid_network_preference', describeInvalidNetworkPreference(stored.problem));
  }
  const preference = stored.status === 'valid' ? stored.preference : undefined;
  const only = preference?.fallback === false ? preference.order.join(', ') : undefined;

  const ranked = rankOffers(accepts, preference);
  if (ranked.length === 0) {
    const offered = [...new Set(payable.map((offer) => offer.network))].join(', ');
    return refuse(
      'unsupported_network',
      `The site has no valid offer on your preferred network (${only}), the only one allowed. Offered: ${offered}. ${NETWORK_PREFERENCE_HINT}`,
    );
  }

  const balances = new Map<string, { raw: string }>();
  await Promise.all([...new Set(ranked.map((a) => a.network))].map(async (network) => {
    try {
      balances.set(network, { raw: (await getBalance(network)).balance });
    } catch {
      // Left out of the map: unknown is not the same as empty
    }
  }));

  const funded = selectNetwork(accepts, balances, preference);
  if (funded) return { ok: true, accept: funded };

  const unknown = ranked.find((offer) => !balances.has(offer.network));
  if (unknown) {
    log(`Balance check unavailable on ${unknown.network} — proceeding with it, as no other network can pay`);
    return { ok: true, accept: unknown };
  }

  return refuse('no_balance', only
    ? `Insufficient balance on your preferred network (${only}), the only one allowed. ${NETWORK_PREFERENCE_HINT}`
    : 'Insufficient balance on all advertised networks');
}

/**
 * Return an error message if the URL is not an absolute http(s) URL, or null if it is.
 */
function validateFetchUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return `Invalid URL "${url}": expected an absolute http:// or https:// URL`;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return `Unsupported URL scheme "${parsed.protocol}" in "${url}": only http:// and https:// are supported`;
  }
  return null;
}

type ReserveResult =
  | { readonly ok: true; readonly release: () => void }
  | { readonly ok: false; readonly result: FetchDeclined | FetchError };

/**
 * Reserve the budget for a payment, or build the refusal to return when the
 * payment is over a limit or the budget cannot be checked.
 */
async function reserveOrRefuse(url: string, amount: string, maxPrice?: string): Promise<ReserveResult> {
  try {
    const reservation = await reserveBudget(amount, maxPrice);
    return reservation.allowed
      ? { ok: true, release: reservation.release }
      : { ok: false, result: buildBudgetDeclined(url, amount, reservation.check) };
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    const message = `Could not check the budget, so nothing was signed: ${reason}`;
    log(message);
    return { ok: false, result: { ok: false, error: 'payment_error', message, url } };
  }
}

/**
 * Build a budget-declined response from a budget check result.
 */
function buildBudgetDeclined(
  url: string,
  amount: string,
  budgetCheck: BudgetCheckResult,
): FetchDeclined {
  const reason = budgetCheck.reason ?? 'unknown';
  let message: string;

  if (reason === 'invalid_budget') {
    const invalid = budgetCheck.invalid ?? [];
    const invalidKeys = invalid.map((entry) => entry.key);
    log(`Budget check: DECLINED (invalid_budget: ${invalidKeys.join(', ')})`);
    return {
      ok: false,
      error: 'invalid_budget',
      message: describeInvalidBudget(invalid),
      url,
      requestedAmount: amount,
      requestedAmountFormatted: smallestToUsdc(amount),
      budgetReason: 'invalid_budget',
      invalidKeys,
    };
  }

  if (reason === 'no_budget') {
    message = 'No budget configured and no --max-price flag. Set a budget or use --max-price.';
  } else if (reason === 'max_price') {
    message = `Requested amount ${smallestToUsdc(amount)} USDC exceeds --max-price limit`;
  } else if (reason === 'daily') {
    message = `Daily budget exceeded: spent ${budgetCheck.spent ? smallestToUsdc(budgetCheck.spent) : '?'} of ${budgetCheck.limit ? smallestToUsdc(budgetCheck.limit) : '?'} daily limit`;
  } else if (reason === 'total') {
    message = `Total budget exceeded: spent ${budgetCheck.spent ? smallestToUsdc(budgetCheck.spent) : '?'} of ${budgetCheck.limit ? smallestToUsdc(budgetCheck.limit) : '?'} lifetime limit`;
  } else if (reason === 'per_request') {
    message = `Requested amount ${smallestToUsdc(amount)} USDC exceeds per-request limit of ${budgetCheck.limit ? smallestToUsdc(budgetCheck.limit) : '?'}`;
  } else {
    message = `Budget check failed: ${reason}`;
  }

  log(`Budget check: DECLINED (${reason})`);

  return {
    ok: false,
    error: reason === 'max_price' ? 'max_price_exceeded' : 'budget_exceeded',
    message,
    url,
    requestedAmount: amount,
    requestedAmountFormatted: smallestToUsdc(amount),
    budgetReason: budgetCheck.reason,
  };
}

/**
 * Read the offers of an HTTP 402 response that the agent can sign (scheme
 * "exact"). Returns an empty list when the PAYMENT-REQUIRED header is missing
 * or malformed.
 */
function read402Offers(response: Response): AcceptedPayment[] {
  try {
    const required = new x402HTTPClient(new x402Client())
      .getPaymentRequiredResponse((name) => response.headers.get(name));
    return required.accepts.filter((offer) => offer.scheme === 'exact');
  } catch {
    return [];
  }
}

/** Whether an x402 offer has the terms resolved for this payment. */
function isSameOffer(offer: ResolvedAccept, accept: ResolvedAccept): boolean {
  return offer.network === accept.network
    && offer.amount === accept.amount
    && offer.payTo.toLowerCase() === accept.payTo.toLowerCase()
    && offer.asset.toLowerCase() === accept.asset.toLowerCase();
}

/**
 * Handle HTTP 402 response using @x402/fetch.
 *
 * Reserves the budget, sets up an x402Client with ExactEvmScheme and the
 * onAfterPaymentCreation hook, creates a payment-aware fetch, and retries.
 */
async function handle402Fallback(
  url: string,
  initialResponse: Response,
  options: FetchOptions,
  timeout: number,
): Promise<FetchResult> {
  log('HTTP 402 detected — handling via x402 payment flow');

  // Resolve private key first (needed for ExactEvmScheme signer)
  let privateKey: `0x${string}`;
  try {
    privateKey = await resolvePrivateKey();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      error: 'no_wallet',
      message,
      url,
    };
  }

  // Settle on the offer before anything is signed
  const offers = read402Offers(initialResponse);
  if (offers.length === 0) {
    return {
      ok: false,
      error: 'payment_error',
      message: '402 payment flow failed: the response has no payment offer the agent can use',
      url,
    };
  }
  const resolved = await resolvePaymentNetwork(url, offers, options);
  if (!resolved.ok) {
    return resolved.result;
  }
  const accept = resolved.accept;

  const account = privateKeyToAccount(privateKey);
  const signer = toClientEvmSigner(account);

  // Capture payment info from hooks.
  // We use a mutable container because TypeScript's control flow analysis cannot
  // track mutations inside async closures (the onAfterPaymentCreation hook sets
  // the value). Without this, TypeScript narrows captured.payment to 'never'.
  const captured: { payment: CapturedX402Payment | null } = { payment: null };

  const reservation = await reserveOrRefuse(url, accept.amount, options.maxPrice);
  if (!reservation.ok) {
    return reservation.result;
  }
  log(`402 budget check: OK (${smallestToUsdc(accept.amount)} USDC)`);

  // Set up x402Client with a hook for payment capture
  const client = new x402Client()
    .setSpendControls(getPaymentSpendControls())
    .register('eip155:*', new ExactEvmScheme(signer))
    // x402 picks the first offer it can sign. Leave it only the resolved one.
    .registerPolicy((_version, requirements) => requirements.filter((offer) => isSameOffer(offer, accept)))
    .onAfterPaymentCreation(async (context) => {
      // Capture payment info for our response
      const requirements = context.selectedRequirements;
      const payload = context.paymentPayload.payload as Record<string, unknown>;
      const authorization = payload['authorization'] as Record<string, string> | undefined;

      captured.payment = {
        amount: requirements.amount,
        network: requirements.network,
        payTo: requirements.payTo,
        asset: requirements.asset,
        payer: authorization?.['from'] ?? account.address,
      };

      log(`402 payment signed: ${smallestToUsdc(requirements.amount)} USDC`);
    });

  // Create payment-aware fetch that wraps the native fetch
  // We use a custom fetch that returns the initial 402 response on the first call
  // to avoid making a second request to get the 402 again
  let firstCall = true;
  let timer: NodeJS.Timeout | undefined;
  const interceptedFetch: typeof globalThis.fetch = async (input, init) => {
    if (firstCall) {
      firstCall = false;
      // The offers are in the headers. Leave the body out: x402 would wait for it
      // with the amount reserved, and the site can keep it from ending.
      void initialResponse.body?.cancel().catch(() => {});
      return new Response(null, { status: 402, headers: initialResponse.headers });
    }
    // Subsequent calls (retry with payment header) go to the real fetch
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), timeout);
    const response = await fetch(input, { ...init, signal: controller.signal });
    // The timeout is for the headers. The body gets its own deadline.
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), PAYMENT_ANSWER_DEADLINE_MS);
    return response;
  };

  const wrappedFetch = wrapFetchWithPayment(interceptedFetch, client);

  let recorded = false;
  try {
    const retryResponse = await wrappedFetch(url);

    const settlement = readSettlement(retryResponse);

    // A refusal is not the content. The signature was sent, so the catch counts it as spent
    if (!retryResponse.ok || settlement?.success === false) {
      void retryResponse.body?.cancel().catch(() => {});
      throw new Error(describeRefusal(retryResponse, settlement));
    }

    const responseContentType = retryResponse.headers.get('content-type') ?? 'text/html';
    const responseContent = await retryResponse.text();

    // The network and payer come from what was signed: the site can report anything
    if (captured.payment) {
      const finalTxHash = settlement?.transaction || 'unknown';

      // Append to history
      appendPayment({
        ts: new Date().toISOString(),
        url,
        amount: captured.payment.amount,
        asset: captured.payment.asset,
        network: captured.payment.network,
        txHash: finalTxHash,
        mode: '402',
      });
      recorded = true;

      log(`402 payment settled, txHash: ${finalTxHash}`);

      return {
        ok: true,
        url,
        statusCode: retryResponse.status,
        contentType: responseContentType,
        content: responseContent,
        payment: {
          mode: '402',
          amount: captured.payment.amount,
          amountFormatted: smallestToUsdc(captured.payment.amount),
          asset: captured.payment.asset,
          network: captured.payment.network,
          txHash: finalTxHash,
          payTo: captured.payment.payTo,
          payer: captured.payment.payer,
        },
      };
    }

    // No payment was made (unlikely if 402 was received, but handle gracefully)
    return {
      ok: true,
      url,
      statusCode: retryResponse.status,
      contentType: responseContentType,
      content: responseContent,
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);

    // Once signed, the publisher can settle without answering: count it as spent
    if (captured.payment && !recorded) {
      appendUnconfirmedPayment(url, captured.payment, '402', message);
    }

    return {
      ok: false,
      error: 'payment_error',
      message: `402 payment flow failed: ${message}`,
      url,
    };
  } finally {
    // Always clear: a pending timer keeps the CLI process alive until it fires
    clearTimeout(timer);
    reservation.release();
  }
}

/** What the site says about the settlement of an HTTP 402 payment, if anything. */
function readSettlement(response: Response): ReturnType<typeof decodePaymentResponseHeader> | undefined {
  const header = response.headers.get('payment-response') ?? response.headers.get('x-payment-response');
  if (!header) return undefined;
  try {
    return decodePaymentResponseHeader(header);
  } catch {
    return undefined;
  }
}

/**
 * Why a signed HTTP 402 payment is not reported as paid. A site can settle and
 * then fail, so a transaction it reports is kept. Nothing else it says is.
 */
function describeRefusal(response: Response, settlement: ReturnType<typeof readSettlement>): string {
  const reason = response.ok
    ? 'the site reported that the payment failed'
    : `the site answered HTTP ${response.status} to the payment`;
  const transaction: unknown = settlement?.transaction;
  return typeof transaction === 'string' && /^0x[0-9a-fA-F]{64}$/.test(transaction)
    ? `${reason} (transaction reported by the site: ${transaction})`
    : reason;
}

/**
 * Record a signed payment whose outcome is unknown. It counts towards the
 * budget, because whoever has the signature can still settle it.
 */
function appendUnconfirmedPayment(
  url: string,
  accept: { readonly amount: string; readonly asset: string; readonly network: string },
  mode: 'client' | 'server' | '402',
  error: string,
): void {
  appendPayment({
    ts: new Date().toISOString(),
    url,
    amount: accept.amount,
    asset: accept.asset,
    network: accept.network,
    txHash: '',
    mode,
    status: 'failed',
    error,
  });
}

/**
 * Handle client-mode payment: agent calls facilitator directly.
 */
async function handleClientMode(
  url: string,
  statusCode: number,
  contentType: string,
  content: string,
  metaTag: { facilitatorUrl: string; publisherKey?: string; optimistic: boolean },
  accept: { network: string; amount: string; asset: string; payTo: string },
  options: FetchOptions,
  onBackgroundSettlement: (pending: Promise<void>) => void,
  supported?: SupportedResponse,
): Promise<FetchResult> {
  try {
    // Validate asset matches network
    const expectedAsset = getExpectedAsset(accept.network);
    if (!expectedAsset) {
      return {
        ok: false,
        error: 'unsupported_network',
        message: `Unknown network ${accept.network} — cannot resolve expected asset`,
        url,
      };
    }
    if (expectedAsset.toLowerCase() !== accept.asset.toLowerCase()) {
      return {
        ok: false,
        error: 'asset_mismatch',
        message: `Asset ${accept.asset} does not match expected ${expectedAsset} for network ${accept.network}`,
        url,
      };
    }

    // Step 4b: Get /supported, unless it was already fetched for this payment
    const domainInfo = await getSupported(
      metaTag.facilitatorUrl,
      metaTag.publisherKey ?? '',
      accept.network,
      supported,
    );

    // Step 4c: Resolve private key and create x402 client
    const privateKey = await resolvePrivateKey();
    const account = privateKeyToAccount(privateKey);
    const signer = toClientEvmSigner(account);
    const client = new x402Client()
      .setSpendControls(getPaymentSpendControls())
      .register('eip155:*', new ExactEvmScheme(signer));

    // Step 4d: Sign via x402 library (EIP-3009 TransferWithAuthorization)
    log('Signing EIP-712 authorization...');
    const paymentRequirements = {
      scheme: 'exact',
      network: accept.network as `${string}:${string}`,
      asset: accept.asset,
      amount: accept.amount,
      payTo: accept.payTo,
      maxTimeoutSeconds: 300,
      extra: { ...domainInfo.extra },
    };
    const paymentPayload = await client.createPaymentPayload({
      x402Version: 2,
      resource: { url, description: '', mimeType: '' },
      accepts: [paymentRequirements],
    });

    // Check if optimistic delivery is enabled (caller/env setting AND publisher opt-in)
    const optimistic = resolveOptimistic(options.optimistic) && metaTag.optimistic !== false;

    if (optimistic) {
      // Return content immediately with pending status, settle in background
      const settlementPromise = settle(metaTag.facilitatorUrl, metaTag.publisherKey ?? '', paymentPayload, paymentRequirements)
        .then((settleResult) => {
          log(`Payment settled, txHash: ${settleResult.txHash}`);
          appendPayment({
            ts: new Date().toISOString(),
            url,
            amount: accept.amount,
            asset: accept.asset,
            network: accept.network,
            txHash: settleResult.txHash,
            mode: 'client',
            status: 'confirmed',
            settledAt: new Date().toISOString(),
          });
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          log(`Settlement failed: ${err instanceof PaymentNotAcceptedError ? err.reason : msg}`);
          appendPayment({
            ts: new Date().toISOString(),
            url,
            amount: accept.amount,
            asset: accept.asset,
            network: accept.network,
            txHash: '',
            mode: 'client',
            status: 'failed',
            error: msg,
          });
        });
      onBackgroundSettlement(settlementPromise);

      return {
        ok: true,
        url,
        statusCode,
        contentType,
        content,
        payment: {
          mode: 'client',
          amount: accept.amount,
          amountFormatted: smallestToUsdc(accept.amount),
          asset: accept.asset,
          network: accept.network,
          txHash: '',
          payTo: accept.payTo,
          payer: account.address,
          status: 'pending',
        },
      };
    }

    // Step 4e: POST /settle (non-optimistic: wait for settlement)
    const settleResult = await settle(
      metaTag.facilitatorUrl,
      metaTag.publisherKey ?? '',
      paymentPayload,
      paymentRequirements,
    ).catch((error: unknown) => {
      // Unless the facilitator refused it, the payment may still be settled
      if (!(error instanceof PaymentNotAcceptedError)) {
        appendUnconfirmedPayment(url, accept, 'client', error instanceof Error ? error.message : String(error));
      }
      throw error;
    });

    log(`Payment settled, txHash: ${settleResult.txHash}`);

    // Step 4f: Append to history
    appendPayment({
      ts: new Date().toISOString(),
      url,
      amount: accept.amount,
      asset: accept.asset,
      network: accept.network,
      txHash: settleResult.txHash,
      mode: 'client',
    });

    // Step 4g: Return content + payment info
    return {
      ok: true,
      url,
      statusCode,
      contentType,
      content,
      payment: {
        mode: 'client',
        amount: accept.amount,
        amountFormatted: smallestToUsdc(accept.amount),
        asset: accept.asset,
        network: accept.network,
        txHash: settleResult.txHash,
        payTo: accept.payTo,
        payer: account.address,
      },
    };
  } catch (error: unknown) {
    return buildPaymentError(url, error);
  }
}

/**
 * Turn an error thrown while paying into the result for the caller.
 */
function buildPaymentError(url: string, error: unknown): FetchError {
  const message = error instanceof Error ? error.message : String(error);

  if (error instanceof PaymentNotAcceptedError) {
    log(`Payment refused by the facilitator: ${error.reason}`);
    return {
      ok: false,
      error: 'payment_not_accepted',
      message,
      url,
    };
  }

  if (message.includes('Settlement failed') || message.includes('/settle failed')) {
    return {
      ok: false,
      error: 'settle_failed',
      message: `Payment settlement failed: ${message}`,
      url,
    };
  }

  if (message.includes('/supported failed')) {
    return {
      ok: false,
      error: 'facilitator_error',
      message: `Facilitator error: ${message}`,
      url,
    };
  }

  if (message.includes('No wallet configured') || message.includes('No wallet key resolution')) {
    return {
      ok: false,
      error: 'no_wallet',
      message,
      url,
    };
  }

  return {
    ok: false,
    error: 'payment_error',
    message: `Payment processing failed: ${message}`,
    url,
  };
}

/**
 * Handle server-mode payment: agent signs and POSTs to publisher's paymentUrl.
 *
 * The publisher's backend calls the facilitator to verify + settle, then returns
 * the full gated content alongside the settlement receipt.
 */
async function handleServerMode(
  url: string,
  statusCode: number,
  metaTag: { facilitatorUrl: string; publisherKey?: string; paymentUrl: string },
  accept: { network: string; amount: string; asset: string; payTo: string },
): Promise<FetchResult> {
  try {
    // Validate asset matches network
    const expectedAsset = getExpectedAsset(accept.network);
    if (!expectedAsset) {
      return {
        ok: false,
        error: 'unsupported_network',
        message: `Unknown network ${accept.network} — cannot resolve expected asset`,
        url,
      };
    }
    if (expectedAsset.toLowerCase() !== accept.asset.toLowerCase()) {
      return {
        ok: false,
        error: 'asset_mismatch',
        message: `Asset ${accept.asset} does not match expected ${expectedAsset} for network ${accept.network}`,
        url,
      };
    }

    // Refuse a blocked URL before signing: a signed payment counts as spent
    assertAllowedUrl(metaTag.paymentUrl, 'Payment URL');

    // Step 1: Get /supported from facilitator (need domain info for signing)
    const domainInfo = await getSupported(
      metaTag.facilitatorUrl,
      metaTag.publisherKey ?? '',
      accept.network,
    );

    // Step 2: Resolve private key and create x402 client
    const privateKey = await resolvePrivateKey();
    const account = privateKeyToAccount(privateKey);
    const signer = toClientEvmSigner(account);
    const client = new x402Client()
      .setSpendControls(getPaymentSpendControls())
      .register('eip155:*', new ExactEvmScheme(signer));

    // Step 3: Sign via x402 library (EIP-3009 TransferWithAuthorization)
    log('Signing EIP-712 authorization...');
    const paymentPayload = await client.createPaymentPayload({
      x402Version: 2,
      resource: { url, description: '', mimeType: '' },
      accepts: [{
        scheme: 'exact',
        network: accept.network as `${string}:${string}`,
        asset: accept.asset,
        amount: accept.amount,
        payTo: accept.payTo,
        maxTimeoutSeconds: 300,
        extra: { ...domainInfo.extra },
      }],
    });

    // Step 5: POST signature to publisher's paymentUrl
    log(`Submitting payment to publisher: ${metaTag.paymentUrl}`);
    const publisherResult = await submitPayment(metaTag.paymentUrl, paymentPayload).catch((error: unknown) => {
      // The publisher has the signature and can settle it: count it as spent
      appendUnconfirmedPayment(url, accept, 'server', error instanceof Error ? error.message : String(error));
      throw error;
    });

    log(`Payment settled by publisher, txHash: ${publisherResult.txHash}`);

    // Step 6: Append to history
    appendPayment({
      ts: new Date().toISOString(),
      url,
      amount: accept.amount,
      asset: accept.asset,
      network: accept.network,
      txHash: publisherResult.txHash,
      mode: 'server',
    });

    // Step 7: Return content from publisher response + payment info
    return {
      ok: true,
      url,
      statusCode,
      contentType: publisherResult.contentType,
      content: publisherResult.content,
      payment: {
        mode: 'server',
        amount: accept.amount,
        amountFormatted: smallestToUsdc(accept.amount),
        asset: accept.asset,
        network: accept.network,
        txHash: publisherResult.txHash,
        payTo: accept.payTo,
        payer: account.address,
      },
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);

    if (message.includes('Payment URL')) {
      return {
        ok: false,
        error: 'payment_url_error',
        message: `Publisher payment failed: ${message}`,
        url,
      };
    }

    return buildPaymentError(url, error);
  }
}
