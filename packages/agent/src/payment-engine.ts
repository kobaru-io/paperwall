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
import { resolvePrivateKey, getBalance } from './wallet.js';
import { checkBudget, smallestToUsdc, isValidUsdcAmount, USDC_AMOUNT_FORMAT_HINT, describeInvalidBudget } from './budget.js';
import type { BudgetCheckResult } from './budget.js';
import { appendPayment } from './history.js';
import { acquireLock } from './storage.js';
import { log } from './logger.js';
import { getExpectedAsset, getPaymentSpendControls, resolveRequiredNetwork } from './networks.js';
import { selectNetwork } from './network-selector.js';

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
 *   1. HTTP 402 → use @x402/fetch with budget hooks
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

  // Step 5c: Check budget under lock (prevents TOCTOU race in concurrent requests)
  const releaseLock = await acquireLock('budget');
  try {
    const budgetCheck = checkBudget(accept.amount, options.maxPrice);
    if (!budgetCheck.allowed) {
      return buildBudgetDeclined(url, accept.amount, budgetCheck);
    }

    log(`Budget check: OK`);

    if (metaTag.mode === 'client') {
      return await handleClientMode(url, response.status, contentType, html, metaTag, accept, options, supported);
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
    releaseLock();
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
 * Resolve which network and payment parameters to use.
 *
 * An offer without a wallet is never used: the wallet of another offer may not
 * belong to the publisher on this network.
 *
 * - If a network is required (flag or PAPERWALL_NETWORK), use only that one and verify the publisher accepts it.
 * - Otherwise, fetch balances for all advertised networks and pick the best via selectNetwork().
 */
async function resolvePaymentNetwork(
  url: string,
  offers: readonly AcceptedPayment[],
  options: FetchOptions,
): Promise<ResolveResult> {
  const accepts = offers.flatMap((offer) => (offer.payTo ? [{ ...offer, payTo: offer.payTo }] : []));

  // Extract the amount from the first accept entry (all entries share the same amount)
  const firstAccept = accepts[0];
  if (!firstAccept) {
    return {
      ok: false,
      result: {
        ok: false,
        error: 'invalid_meta_tag',
        message: 'No payTo address available in payment signal',
        url,
      },
    };
  }
  const amount = firstAccept.amount;

  if (options.network) {
    // Forced mode: verify publisher accepts this network
    const matchingAccept = accepts.find((a) => a.network === options.network);
    if (!matchingAccept) {
      const advertisedNetworks = accepts.map((a) => a.network).join(', ');
      return {
        ok: false,
        result: {
          ok: false,
          error: 'unsupported_network',
          message: `Publisher does not accept network ${options.network}. Accepted: ${advertisedNetworks}`,
          url,
        },
      };
    }

    const resolvedAsset = matchingAccept.asset ?? getExpectedAsset(options.network);
    if (!resolvedAsset) {
      return {
        ok: false,
        result: {
          ok: false,
          error: 'asset_mismatch',
          message: `Cannot resolve USDC asset address for network ${options.network}`,
          url,
        },
      };
    }

    return {
      ok: true,
      accept: {
        network: options.network,
        amount: matchingAccept.amount,
        asset: resolvedAsset,
        payTo: matchingAccept.payTo,
      },
    };
  }

  // Auto-selection mode: fetch balances for advertised networks
  const networkIds = [...new Set(accepts.map((a) => a.network))];
  const balances = new Map<string, { raw: string }>();
  let successfulBalanceFetches = 0;

  // Fetch balances in parallel
  const balanceResults = await Promise.allSettled(
    networkIds.map(async (networkId) => {
      try {
        const balanceInfo = await getBalance(networkId);
        return { networkId, raw: balanceInfo.balance, success: true };
      } catch {
        return { networkId, raw: '0', success: false };
      }
    }),
  );

  for (const result of balanceResults) {
    if (result.status === 'fulfilled') {
      balances.set(result.value.networkId, { raw: result.value.raw });
      if (result.value.success) {
        successfulBalanceFetches++;
      }
    }
  }

  // Map accepts to the format expected by selectNetwork
  const acceptEntries = accepts.map((a) => ({
    network: a.network,
    asset: a.asset,
    payTo: a.payTo,
  }));

  const selected = selectNetwork(acceptEntries, balances, amount);
  if (!selected) {
    // Check if the issue is unknown networks (no asset resolution) or just insufficient balance
    const hasKnownNetwork = accepts.some((a) => getExpectedAsset(a.network) !== null);
    if (!hasKnownNetwork) {
      return {
        ok: false,
        result: {
          ok: false,
          error: 'no_viable_network',
          message: 'No supported network with sufficient balance found',
          url,
        },
      };
    }

    // Only return no_balance if we successfully checked at least one balance
    // If all balance fetches failed, fall through to first accept entry (best-effort)
    if (successfulBalanceFetches > 0) {
      return {
        ok: false,
        result: {
          ok: false,
          error: 'no_balance',
          message: 'Insufficient balance on all advertised networks',
          url,
        },
      };
    }

    // All balance fetches failed — fall back to first accept entry (best-effort)
    const fallbackAsset = firstAccept.asset ?? getExpectedAsset(firstAccept.network);
    if (!fallbackAsset) {
      return {
        ok: false,
        result: {
          ok: false,
          error: 'no_viable_network',
          message: 'No supported network with sufficient balance found',
          url,
        },
      };
    }
    log('Balance check unavailable — proceeding with best-effort network selection');
    return {
      ok: true,
      accept: {
        network: firstAccept.network,
        amount,
        asset: fallbackAsset,
        payTo: firstAccept.payTo,
      },
    };
  }

  return {
    ok: true,
    accept: {
      network: selected.network,
      amount,
      asset: selected.asset,
      payTo: selected.payTo,
    },
  };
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
 * Sets up an x402Client with ExactEvmScheme, wires budget check via
 * onBeforePaymentCreation hook, creates a payment-aware fetch, and retries.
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

  // With a required network, settle on the offer before anything is signed
  let required: ResolvedAccept | undefined;
  if (options.network) {
    const resolved = await resolvePaymentNetwork(url, read402Offers(initialResponse), options);
    if (!resolved.ok) {
      return resolved.result;
    }
    required = resolved.accept;
  }

  const account = privateKeyToAccount(privateKey);
  const signer = toClientEvmSigner(account);

  // Capture payment info from hooks.
  // We use a mutable container because TypeScript's control flow analysis cannot
  // track mutations inside async closures (the onAfterPaymentCreation hook sets
  // the value). Without this, TypeScript narrows captured.payment to 'never'.
  const captured: {
    payment: CapturedX402Payment | null;
    budgetAbort: { readonly amount: string; readonly result: BudgetCheckResult } | null;
  } = {
    payment: null,
    budgetAbort: null,
  };

  // Set up x402Client with hooks for budget gate and payment capture
  const client = new x402Client()
    .setSpendControls(getPaymentSpendControls())
    .register('eip155:*', new ExactEvmScheme(signer))
    .onBeforePaymentCreation(async (context) => {
      // Budget gate: check if the payment amount is within limits
      const requirements = context.selectedRequirements;
      const amount = requirements.amount;
      const budgetResult = checkBudget(amount, options.maxPrice);

      if (!budgetResult.allowed) {
        // Keep the decline result itself so the response reports the actual reason
        captured.budgetAbort = { amount, result: budgetResult };
        return { abort: true, reason: 'Budget exceeded' };
      }

      log(`402 budget check: OK (${smallestToUsdc(amount)} USDC)`);
      return undefined;
    })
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

  // x402 picks the first offer it can sign. Leave it only the resolved one.
  if (required) {
    const accept = required;
    client.registerPolicy((_version, offers) => offers.filter((offer) => isSameOffer(offer, accept)));
  }

  // Create payment-aware fetch that wraps the native fetch
  // We use a custom fetch that returns the initial 402 response on the first call
  // to avoid making a second request to get the 402 again
  let firstCall = true;
  const interceptedFetch: typeof globalThis.fetch = async (input, init) => {
    if (firstCall) {
      firstCall = false;
      // Return the already-fetched 402 response (cloned to allow body re-read)
      return initialResponse;
    }
    // Subsequent calls (retry with payment header) go to the real fetch
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      return await fetch(input, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  };

  const wrappedFetch = wrapFetchWithPayment(interceptedFetch, client);

  try {
    const retryResponse = await wrappedFetch(url);

    // Check if budget was rejected via hook
    if (captured.budgetAbort) {
      return buildBudgetDeclined(url, captured.budgetAbort.amount, captured.budgetAbort.result);
    }

    const responseContentType = retryResponse.headers.get('content-type') ?? 'text/html';
    const responseContent = await retryResponse.text();

    // Extract settlement info from PAYMENT-RESPONSE or X-PAYMENT-RESPONSE header
    let txHash = '';
    let payerFromResponse = '';
    let networkFromResponse = '';
    const paymentResponseHeader =
      retryResponse.headers.get('payment-response') ??
      retryResponse.headers.get('x-payment-response');
    if (paymentResponseHeader) {
      try {
        const decoded = decodePaymentResponseHeader(paymentResponseHeader);
        txHash = decoded.transaction ?? '';
        payerFromResponse = decoded.payer ?? '';
        networkFromResponse = decoded.network ?? '';
      } catch {
        // If decode fails, use captured info
      }
    }

    // If we have captured payment info from hooks, build the payment result
    if (captured.payment) {
      const finalPayer = payerFromResponse || captured.payment.payer;
      const finalTxHash = txHash || 'unknown';
      const finalNetwork = networkFromResponse || captured.payment.network;

      // Append to history
      appendPayment({
        ts: new Date().toISOString(),
        url,
        amount: captured.payment.amount,
        asset: captured.payment.asset,
        network: finalNetwork,
        txHash: finalTxHash,
        mode: '402',
      });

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
          network: finalNetwork,
          txHash: finalTxHash,
          payTo: captured.payment.payTo,
          payer: finalPayer,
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

    // Check if budget hook aborted the payment
    if (captured.budgetAbort) {
      return buildBudgetDeclined(url, captured.budgetAbort.amount, captured.budgetAbort.result);
    }

    return {
      ok: false,
      error: 'payment_error',
      message: `402 payment flow failed: ${message}`,
      url,
    };
  }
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
      pendingSettlements.push(settlementPromise);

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
    );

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
    const publisherResult = await submitPayment(metaTag.paymentUrl, paymentPayload);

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
