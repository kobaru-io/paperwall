// ── Payment Prompt Screen ────────────────────────────────────────
// Displays the payment prompt: Pay & Auto-approve, Pay once, Reject/Block.
// Context-aware variants for budget-exceeded and price-increased cases.

import { formatUsdcFromString } from '../../shared/format.js';
import { getNetwork, isTestnet } from '../../shared/constants.js';
import {
  PAGE_CHANGED_MESSAGE,
  REAL_PAYMENT_WARNING,
  describeNetworkProblem,
  type NetworkPreference,
  type NetworkProblem,
} from '../../shared/network-preference.js';

/** The pay buttons wait this long after an approval that did not pay, so that a double click pays only once. */
const APPROVAL_DELAY_MS = 1_000;

export interface PageState {
  origin: string;
  price: string;
  network: string;
  facilitatorUrl: string;
  autoPayReason?: string;
  /** An earlier payment for this page may still go through. */
  paymentUnknown?: boolean;
  /** Sent back on approval, so a page that changed in the meantime is not paid. */
  pageId?: string;
  url?: string;
  /** Sent back on approval: a payment is refused if the preference changed. */
  networkPreference?: NetworkPreference | null;
  /** Why the preference leaves this page without any network to pay on. */
  networkProblem?: NetworkProblem;
  /** Real networks that refused a payment for this page. */
  refusedNetworks?: readonly string[];
  /** A payment for this page was signed for a real network, so it may still go through. */
  realPaymentSigned?: boolean;
  /** False when the balance is too low, missing when it is not known. */
  canAfford?: boolean;
  /** The network just approved, which could not be paid. Set when that approval drew this prompt. */
  approvedNetwork?: string;
}

export function renderPaymentPrompt(
  container: HTMLElement,
  pageState: PageState,
  onComplete: () => void,
  onChangeLimits: () => void,
  onOpenSettings: () => void,
  /** Draws the prompt for another network. `same`: there is none to show. `changed`: the page is another one. */
  onApprovalNeeded: () => Promise<'drawn' | 'same' | 'changed'>,
): void {
  container.innerHTML = '';
  container.style.padding = '16px';

  const heading = document.createElement('h1');
  heading.textContent = 'Payment Request';
  heading.className = 'screen-title';

  const description = document.createElement('p');
  description.className = 'screen-description';
  description.textContent = 'This site asks for a payment through Paperwall.';

  // ── Context Alert Banner ─────────────────────────────────────
  const reason = pageState.autoPayReason ?? '';
  // Nothing can be paid with a network problem, so the other reasons do not matter
  const { networkProblem } = pageState;
  const isBudgetExceeded = !networkProblem && reason.includes('budget');
  const isPriceIncreased = !networkProblem && reason.includes('max amount');

  const alternative = networkProblem ? '' : describeAlternative(pageState);
  const signedPayment = pageState.realPaymentSigned ? describeFailedNetworks(pageState) : '';
  const alertParts = networkProblem
    ? [describeNetworkProblem(networkProblem, pageState.networkPreference ?? undefined), signedPayment].filter(Boolean)
    : [describeFailedNetworks(pageState), alternative, describePause()].filter(Boolean);

  function describePause(): string {
    if (pageState.paymentUnknown && signedPayment !== REAL_PAYMENT_WARNING) {
      return 'An earlier payment for this page may still go through. Check your balance before paying again.';
    }
    if (isBudgetExceeded) return 'Auto-pay paused: spending limit reached for this period.';
    return isPriceIncreased ? 'Auto-pay paused: price exceeds your approved amount.' : '';
  }

  let alertBanner: HTMLElement | null = null;
  if (alertParts.length > 0) {
    alertBanner = document.createElement('div');
    alertBanner.className = 'payment-alert';
    alertBanner.setAttribute('role', 'alert');
    alertBanner.textContent = alertParts.join(' ');
  }

  // ── Site Info ────────────────────────────────────────────────
  const siteSection = document.createElement('section');
  siteSection.className = 'payment-site-section';
  siteSection.setAttribute('aria-label', 'Payment details');

  const originLabel = document.createElement('p');
  originLabel.className = 'payment-label';
  originLabel.textContent = 'Site';

  const originValue = document.createElement('p');
  originValue.className = 'payment-value';
  originValue.textContent = pageState.origin;

  const priceLabel = document.createElement('p');
  priceLabel.className = 'payment-label';
  priceLabel.textContent = 'Price';

  const priceValue = document.createElement('p');
  priceValue.className = 'payment-value payment-price';
  priceValue.textContent = `$${formatUsdcFromString(pageState.price)} USDC`;

  const networkVia = document.createElement('p');
  networkVia.className = 'network-via';
  networkVia.textContent = `via ${formatNetworkName(pageState.network)}`;

  if (isTestnet(pageState.network)) {
    const testBadge = document.createElement('span');
    testBadge.className = 'badge-test';
    testBadge.textContent = 'TEST';
    testBadge.setAttribute('aria-label', 'Testnet network');
    networkVia.appendChild(testBadge);
  }

  siteSection.append(originLabel, originValue, priceLabel, priceValue);
  if (!networkProblem) siteSection.appendChild(networkVia);

  // ── Status Display ───────────────────────────────────────────
  const statusDisplay = document.createElement('p');
  statusDisplay.className = 'payment-status';
  statusDisplay.setAttribute('role', 'status');
  statusDisplay.setAttribute('aria-live', 'polite');

  // ── Buttons (vertical stack) ─────────────────────────────────
  const buttonStack = document.createElement('div');
  buttonStack.className = 'payment-buttons-stack';

  // Primary: Pay & Auto-approve (or context variant). Left out when a limit was
  // reached: approving the site again does not raise any limit.
  const autoApproveButton = document.createElement('button');
  autoApproveButton.type = 'button';
  autoApproveButton.className = 'btn btn-primary';
  if (isPriceIncreased) {
    autoApproveButton.textContent = `Pay $${formatUsdcFromString(pageState.price)} & Update Limit`;
  } else {
    autoApproveButton.textContent = `Pay $${formatUsdcFromString(pageState.price)} & Auto-approve`;
  }

  // Secondary: Pay once
  const payOnceButton = document.createElement('button');
  payOnceButton.type = 'button';
  payOnceButton.className = isBudgetExceeded ? 'btn btn-primary' : 'btn btn-secondary';
  payOnceButton.textContent = `Pay $${formatUsdcFromString(pageState.price)} once`;

  const changeLimitsButton = document.createElement('button');
  changeLimitsButton.type = 'button';
  changeLimitsButton.className = 'btn btn-secondary';
  changeLimitsButton.textContent = 'Change limits';
  changeLimitsButton.addEventListener('click', onChangeLimits);

  const openSettingsButton = document.createElement('button');
  openSettingsButton.type = 'button';
  openSettingsButton.className = 'btn btn-secondary';
  openSettingsButton.textContent = 'Open Settings';
  openSettingsButton.addEventListener('click', onOpenSettings);

  // Text links: Reject + Block this site
  const linksRow = document.createElement('div');
  linksRow.className = 'payment-links';

  const rejectLink = document.createElement('button');
  rejectLink.type = 'button';
  rejectLink.className = 'btn-link';
  rejectLink.textContent = 'Reject';

  const blockLink = document.createElement('button');
  blockLink.type = 'button';
  blockLink.className = 'btn-link btn-link--danger';
  blockLink.textContent = 'Block this site';

  linksRow.append(rejectLink, blockLink);

  function disablePayments(disabled: boolean): void {
    autoApproveButton.disabled = disabled;
    payOnceButton.disabled = disabled;
  }

  if (networkProblem) {
    disablePayments(true);
    buttonStack.append(autoApproveButton, payOnceButton, openSettingsButton, linksRow);
  } else if (isBudgetExceeded) {
    buttonStack.append(payOnceButton, changeLimitsButton, linksRow);
  } else {
    buttonStack.append(autoApproveButton, payOnceButton, linksRow);
  }

  // ── Block Confirmation ───────────────────────────────────────
  const blockConfirm = document.createElement('div');
  blockConfirm.className = 'payment-block-confirm';
  blockConfirm.style.display = 'none';

  const blockMsg = document.createElement('p');
  blockMsg.className = 'payment-block-msg';
  blockMsg.textContent = `Block ${pageState.origin}? You won't see payment prompts for this site.`;

  const blockYes = document.createElement('button');
  blockYes.type = 'button';
  blockYes.className = 'btn btn-danger btn-small';
  blockYes.textContent = 'Yes, block';

  const blockCancel = document.createElement('button');
  blockCancel.type = 'button';
  blockCancel.className = 'btn btn-secondary btn-small';
  blockCancel.textContent = 'Cancel';

  blockConfirm.append(blockMsg, blockYes, blockCancel);

  // ── Loading / Status helpers ─────────────────────────────────
  function setLoading(loading: boolean): void {
    disablePayments(loading);
    rejectLink.disabled = loading;
    blockLink.disabled = loading;
    if (loading) {
      statusDisplay.textContent = 'Signing and sending payment...';
      statusDisplay.className = 'payment-status';
    }
  }

  /** Keeps the click or key that approved the last payment from approving another. */
  function holdPayments(focusTarget: HTMLElement, forGood = networkProblem !== undefined): void {
    disablePayments(true);
    setTimeout(() => disablePayments(forGood), APPROVAL_DELAY_MS);
    focusTarget.tabIndex = -1;
    focusTarget.focus();
  }

  function showStatus(message: string, isError: boolean): void {
    statusDisplay.textContent = message;
    statusDisplay.className = isError
      ? 'payment-status payment-status--error'
      : 'payment-status payment-status--success';
  }

  /** After an error, the network on screen is no longer a way out. The warnings still hold. */
  function withdrawAlternative(): void {
    if (alertBanner && alternative) {
      alertBanner.textContent = alertParts.filter((part) => part !== alternative).join(' ');
    }
  }

  // ── Core payment handler ─────────────────────────────────────
  let paymentInProgress = false;

  async function handlePayment(autoApprove: boolean): Promise<void> {
    if (paymentInProgress) return;
    paymentInProgress = true;
    setLoading(true);

    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const tabId = tab?.id ?? 0;

      const response = await chrome.runtime.sendMessage({
        type: 'SIGN_AND_PAY',
        tabId,
        pageId: pageState.pageId,
        url: pageState.url,
        price: pageState.price,
        network: pageState.network,
        networkPreference: pageState.networkPreference,
      });

      if (response.success) {
        if (autoApprove) {
          // Trust the site for future auto-pay
          await chrome.runtime.sendMessage({
            type: 'AUTO_PAY_TRUST_SITE',
            origin: pageState.origin,
            maxAmountRaw: pageState.price,
          });

          // Check if explainer needs to be shown
          const rulesResponse = await chrome.runtime.sendMessage({ type: 'GET_AUTO_PAY_RULES' });
          if (rulesResponse?.success) {
            const rules = rulesResponse.rules as { explainerDismissed?: boolean } | undefined;
            if (rules && !rules.explainerDismissed) {
              showExplainerOverlay(container);
            }
          }
        }

        // Optimistic payments unlock the page first and have no hash yet
        const txHash = (response.transaction as string) ?? '';
        // It may differ from the network shown, when that one could not be used
        const network = response.network as string | undefined;
        const onNetwork = network ? ` on ${formatNetworkName(network)}` : '';
        showStatus(
          txHash
            ? `Payment successful${onNetwork}: ${txHash.slice(0, 10)}...${txHash.slice(-6)}`
            : `Payment sent${onNetwork}. The page is unlocked.`,
          false,
        );

        setTimeout(() => onComplete(), 2000);
      } else {
        const errorMsg = (response.error as string) || 'Payment failed.';
        const next = response.approvalNeeded ? await onApprovalNeeded() : 'same';
        if (next === 'drawn') return;
        withdrawAlternative();
        showStatus(next === 'changed' ? `${errorMsg} ${PAGE_CHANGED_MESSAGE}` : errorMsg, true);

        if (response.networkBalances && response.needed) {
          const balances = response.networkBalances as Record<string, { network: string; formatted: string }>;
          const needed = response.needed as string;
          showBalanceBreakdown(statusDisplay, balances, needed);
        }

        paymentInProgress = false;
        setLoading(false);
        holdPayments(statusDisplay, next === 'changed');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      showStatus(message, true);
      paymentInProgress = false;
      setLoading(false);
      holdPayments(statusDisplay);
    }
  }

  // ── Event Listeners ──────────────────────────────────────────

  autoApproveButton.addEventListener('click', () => handlePayment(true));
  payOnceButton.addEventListener('click', () => handlePayment(false));

  rejectLink.addEventListener('click', () => onComplete());

  blockLink.addEventListener('click', () => {
    blockConfirm.style.display = '';
    buttonStack.style.display = 'none';
  });

  blockCancel.addEventListener('click', () => {
    blockConfirm.style.display = 'none';
    buttonStack.style.display = '';
  });

  blockYes.addEventListener('click', async () => {
    blockYes.disabled = true;
    blockCancel.disabled = true;
    await chrome.runtime.sendMessage({
      type: 'AUTO_PAY_ADD_DENYLIST',
      origin: pageState.origin,
    });
    onComplete();
  });

  // ── Assembly ─────────────────────────────────────────────────
  container.append(heading, description);
  if (alertBanner) container.appendChild(alertBanner);
  container.append(siteSection, statusDisplay, buttonStack, blockConfirm);

  if (pageState.approvedNetwork !== undefined) {
    holdPayments(alertBanner ?? heading);
  } else if (networkProblem) openSettingsButton.focus();
  else (isBudgetExceeded ? payOnceButton : autoApproveButton).focus();
}

// ── Explainer Overlay ─────────────────────────────────────────────

function showExplainerOverlay(container: HTMLElement): void {
  const overlay = document.createElement('div');
  overlay.className = 'explainer-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'Auto-approve explainer');

  const card = document.createElement('div');
  card.className = 'explainer-card';

  const title = document.createElement('h2');
  title.className = 'explainer-title';
  title.textContent = 'Auto-Approve Enabled';

  const body = document.createElement('p');
  body.className = 'explainer-body';
  body.textContent =
    'This site will be paid automatically on future visits, within your budget limits. ' +
    'You can manage trusted sites and budgets in the Budget tab.';

  const gotIt = document.createElement('button');
  gotIt.type = 'button';
  gotIt.className = 'btn btn-primary';
  gotIt.textContent = 'Got it';

  async function dismiss(): Promise<void> {
    await chrome.runtime.sendMessage({ type: 'DISMISS_EXPLAINER' });
    overlay.remove();
  }

  gotIt.addEventListener('click', dismiss);

  // Escape key dismisses
  function handleKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      dismiss();
      document.removeEventListener('keydown', handleKeyDown);
    }
  }
  document.addEventListener('keydown', handleKeyDown);

  card.append(title, body, gotIt);
  overlay.appendChild(card);
  container.appendChild(overlay);

  // Focus trap: focus the button
  gotIt.focus();
}

// ── Helpers ─────────────────────────────────────────────────────────

function formatNetworkName(caip2: string): string {
  try {
    return getNetwork(caip2).name;
  } catch {
    return caip2;
  }
}

/** Which signed payment may still go through or, when there is none, which network was skipped. */
function describeFailedNetworks({ refusedNetworks = [], realPaymentSigned, approvedNetwork, network }: PageState): string {
  if (refusedNetworks.length > 0) {
    const names = refusedNetworks.map(formatNetworkName).join(' and ');
    return `The payment on ${names} could not be completed, but it may still go through for up to 10 minutes.`;
  }
  if (realPaymentSigned) return REAL_PAYMENT_WARNING;
  return approvedNetwork !== undefined && approvedNetwork !== network
    ? `${formatNetworkName(approvedNetwork)} can't be used now.`
    : '';
}

function describeAlternative({ refusedNetworks = [], approvedNetwork = refusedNetworks[0], network, canAfford }: PageState): string {
  const isAlternative = approvedNetwork !== undefined && ![approvedNetwork, ...refusedNetworks].includes(network);
  return isAlternative && canAfford ? `You can pay on ${formatNetworkName(network)} instead.` : '';
}

function showBalanceBreakdown(
  statusEl: HTMLElement,
  balances: Record<string, { network: string; formatted: string }>,
  needed: string,
): void {
  const breakdown = document.createElement('div');
  breakdown.className = 'network-breakdown';
  breakdown.setAttribute('role', 'list');
  breakdown.setAttribute('aria-label', 'Balance per network');

  const header = document.createElement('p');
  header.className = 'payment-label';
  header.textContent = `Need $${needed} USDC`;
  breakdown.appendChild(header);

  for (const [caip2, bal] of Object.entries(balances)) {
    const row = document.createElement('div');
    row.className = 'network-row';
    row.setAttribute('role', 'listitem');

    const nameContainer = document.createElement('span');
    nameContainer.className = 'network-row-name';
    nameContainer.textContent = formatNetworkName(caip2);

    if (isTestnet(caip2)) {
      const badge = document.createElement('span');
      badge.className = 'badge-test';
      badge.textContent = 'TEST';
      badge.setAttribute('aria-label', 'Testnet network');
      nameContainer.appendChild(badge);
    }

    const amount = document.createElement('span');
    amount.className = 'network-row-amount';
    amount.textContent = `$${bal.formatted}`;

    row.append(nameContainer, amount);
    breakdown.appendChild(row);
  }

  statusEl.insertAdjacentElement('afterend', breakdown);
}
