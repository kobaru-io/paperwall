import { fetchWithPayment } from '../payment-engine.js';
import { readStoredBudget, smallestToUsdc, isValidUsdcAmount } from '../budget.js';
import { getTodayTotal, getLifetimeTotal } from '../history.js';
import { createReceipt, appendReceipt } from './receipt-manager.js';
import { recordAgentRequest } from './agent-registry.js';
import { isDeclineReason } from './types.js';
import type { Receipt, AuthorizationContext, RiskSignals, DeclineContext, DeclineReason } from './types.js';
import type { PaymentEvent } from './receipt-manager.js';

interface OrchestrateOptions {
  readonly url: string;
  readonly maxPrice?: string;
  readonly agentId: string | null;
  readonly network?: string;
  readonly timeout?: number;
  readonly requestSource: RiskSignals['requestSource'];
  readonly authTtl: number;
}

interface OrchestrateSuccess {
  readonly ok: true;
  readonly content: string;
  readonly contentType: string;
  readonly payment: {
    readonly mode: string;
    readonly amount: string;
    readonly amountFormatted: string;
    readonly network: string;
    readonly txHash: string;
    readonly payee: string;
  } | null;
  readonly receipt: Receipt;
}

interface OrchestrateFailure {
  readonly ok: false;
  readonly error: string;
  readonly message: string;
  /** Malformed stored budget entries (only with error "invalid_budget"). */
  readonly invalidKeys?: readonly string[];
  readonly receipt: Receipt;
}

export type OrchestrateResult = OrchestrateSuccess | OrchestrateFailure;

export async function orchestrateFetch(
  options: OrchestrateOptions,
): Promise<OrchestrateResult> {
  const now = new Date().toISOString();
  const authContext = buildAuthorizationContext(options.maxPrice, now, options.authTtl);
  const agentActivity = recordAgentRequest(options.agentId);
  const riskSignals: RiskSignals = {
    requestSource: options.requestSource,
    timestamp: now,
    agentFirstSeen: agentActivity?.firstSeen ?? null,
    agentRequestCount: agentActivity?.requestCount ?? 0,
  };

  const result = await fetchWithPayment(options.url, {
    maxPrice: options.maxPrice,
    network: options.network,
    timeout: options.timeout,
  });

  if (result.ok) {
    const payment = result.payment;

    let event: PaymentEvent;
    if (payment) {
      event = {
        type: 'settled',
        url: result.url,
        agentId: options.agentId,
        authorization: {
          ...authContext,
          requestedAmount: smallestToUsdc(payment.amount),
        },
        settlement: {
          txHash: payment.txHash,
          network: payment.network,
          amount: payment.amount,
          amountFormatted: payment.amountFormatted,
          currency: payment.asset,
          payer: payment.payer,
          payee: payment.payTo,
        },
        riskSignals,
      };
    } else {
      event = {
        type: 'intent',
        url: result.url,
        agentId: options.agentId,
        authorization: { ...authContext, requestedAmount: '0.00' },
        riskSignals,
      };
    }

    const receipt = createReceipt(event);
    appendReceipt(receipt);

    return {
      ok: true,
      content: result.content,
      contentType: result.contentType,
      payment: payment
        ? {
            mode: payment.mode,
            amount: payment.amount,
            amountFormatted: payment.amountFormatted,
            network: payment.network,
            txHash: payment.txHash,
            payee: payment.payTo,
          }
        : null,
      receipt,
    };
  }

  // Failure: declined (a budget rule or an invalid setting refused the payment) or error
  let event: PaymentEvent;
  if (isDeclineReason(result.error)) {
    const requestedAmount =
      'requestedAmountFormatted' in result
        ? (result.requestedAmountFormatted ?? '0.00')
        : '0.00';
    const budgetReason = 'budgetReason' in result ? result.budgetReason : undefined;
    event = {
      type: 'declined',
      url: result.url,
      agentId: options.agentId,
      authorization: { ...authContext, requestedAmount },
      decline: {
        reason: result.error,
        limit: mapErrorToLimit(result.error, budgetReason),
        // The budget limits have nothing to do with an invalid network preference
        limitValue: result.error === 'invalid_network_preference'
          ? '0.00'
          : authContext.perRequestLimit ??
            authContext.dailyLimit ??
            authContext.totalLimit ??
            '0.00',
        requestedAmount:
          'requestedAmountFormatted' in result
            ? (result.requestedAmountFormatted ?? null)
            : null,
      },
      riskSignals,
    };
  } else {
    event = {
      type: 'intent',
      url: result.url,
      agentId: options.agentId,
      authorization: { ...authContext, requestedAmount: '0.00' },
      riskSignals,
    };
  }

  const receipt = createReceipt(event);
  appendReceipt(receipt);

  return {
    ok: false,
    error: result.error,
    message: result.message,
    invalidKeys: 'invalidKeys' in result ? result.invalidKeys : undefined,
    receipt,
  };
}

function buildAuthorizationContext(
  maxPrice: string | undefined,
  authorizedAt: string,
  authTtl: number,
): Omit<AuthorizationContext, 'requestedAmount'> {
  // An unreadable or malformed budget.json yields no usable limits (budget is
  // null); fetchWithPayment then refuses any payment with "invalid_budget",
  // while free content still loads.
  const { budget } = readStoredBudget();
  const dailySpent = smallestToUsdc(getTodayTotal());
  const totalSpent = smallestToUsdc(getLifetimeTotal());

  const expiresAt =
    authTtl > 0
      ? new Date(Date.now() + authTtl * 1000).toISOString()
      : null;

  // Record only limits that are actually enforced: an omitted or empty maxPrice
  // means "no cap" (the stored per-request limit applies); an invalid maxPrice
  // is rejected by fetchWithPayment, so no per-request limit was authorized.
  const perRequestLimit =
    maxPrice === undefined || maxPrice === ''
      ? budget?.perRequestMax ?? null
      : validLimitOrNull(maxPrice);

  return {
    perRequestLimit,
    dailyLimit: budget?.dailyMax ?? null,
    totalLimit: budget?.totalMax ?? null,
    dailySpent,
    totalSpent,
    authorizedAt,
    expiresAt,
  };
}

/**
 * Return the maxPrice if it is a valid USDC amount string, otherwise null.
 */
function validLimitOrNull(value: string): string | null {
  return isValidUsdcAmount(value) ? value : null;
}

function mapErrorToLimit(
  error: DeclineReason,
  budgetReason?: string,
): DeclineContext['limit'] {
  if (error === 'invalid_budget' || error === 'invalid_network_preference') return error;
  if (error === 'max_price_exceeded') return 'max_price';
  if (budgetReason === 'daily') return 'daily';
  if (budgetReason === 'total') return 'total';
  if (budgetReason === 'max_price') return 'max_price';
  return 'per_request';
}
