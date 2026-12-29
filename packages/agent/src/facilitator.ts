/**
 * Facilitator client for x402 payment settlement (client mode).
 *
 * In client mode, the agent calls the facilitator directly — the same role
 * that the browser extension plays. Uses the publisher's key (kbr_pub_*)
 * for authentication.
 */

import type {
  PaymentPayload as X402PaymentPayload,
  PaymentRequirements as X402PaymentRequirements,
  SettleResponse as X402SettleResponse,
  SupportedResponse as X402SupportedResponse,
} from '@x402/core/types';
import { getAddress } from 'viem';
import { PAYMENT_ANSWER_DEADLINE_MS } from './budget-reservation.js';
import { assertAllowedUrl } from './url-validation.js';

export type {
  X402PaymentPayload as PaymentPayload,
  X402PaymentRequirements as PaymentRequirements,
  X402SupportedResponse as SupportedResponse,
};

/**
 * Statuses that mean the facilitator refused before sending anything on-chain.
 * Any other error may come after the broadcast: a 409 `settlement_pending`, a
 * gateway timeout or a dropped connection, for example.
 */
const REFUSED_STATUSES: ReadonlySet<number> = new Set([400, 401, 402, 403, 404, 422, 429, 503]);

/** Longest refusal reason kept from a facilitator. */
const MAX_REASON_LENGTH = 300;

/**
 * The facilitator refused the payment and nothing was charged. The message is
 * neutral on purpose; `reason` has the technical cause, for the log only.
 */
export class PaymentNotAcceptedError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super('The payment could not be completed. You were not charged.');
    this.name = 'PaymentNotAcceptedError';
    this.reason = reason;
  }
}

export interface EIP712DomainInfo {
  readonly name: string;
  readonly version: string;
  readonly verifyingContract: string;
  /** What /supported returned for the network, without the publisher's wallet. */
  readonly extra: Record<string, unknown>;
}

export interface SettleResult {
  readonly success: true;
  readonly txHash: string;
  readonly network: string;
  readonly payer?: string;
}

/**
 * Fetch the facilitator's /supported endpoint. Never cached: with a publisher key it
 * carries the publisher's wallets, which can change between two payments.
 *
 * @param facilitatorUrl - Base URL of the facilitator (e.g., "https://gateway.kobaru.io")
 * @param publisherKey - Publisher key (kbr_pub_*)
 * @throws PaymentNotAcceptedError if a request with a publisher key is refused
 * @throws Error on any other failure, or if the response has no `kinds` list
 */
export async function fetchSupported(
  facilitatorUrl: string,
  publisherKey: string,
): Promise<X402SupportedResponse> {
  assertAllowedUrl(facilitatorUrl, 'Facilitator URL');
  const url = `${facilitatorUrl}/supported`;

  const headers: Record<string, string> = {};
  if (publisherKey) {
    headers['Authorization'] = `Bearer ${publisherKey}`;
  }

  const response = await fetch(url, {
    method: 'GET',
    headers,
    // Covers the body too
    signal: AbortSignal.timeout(PAYMENT_ANSWER_DEADLINE_MS),
  });

  if (!response.ok) {
    if (publisherKey && REFUSED_STATUSES.has(response.status)) {
      throw new PaymentNotAcceptedError(refusalReason(response.status, await readBody(response)));
    }
    throw new Error(`Facilitator /supported failed: HTTP ${response.status}`);
  }

  const data = await readBody(response);
  const kinds = data['kinds'];
  if (!Array.isArray(kinds)) {
    throw new Error('Facilitator /supported failed: invalid response');
  }
  return { ...data, kinds: kinds.filter(Boolean) } as X402SupportedResponse;
}

/** Whether a /supported response has the `exact` scheme on a network. */
export function supportsExact(supported: X402SupportedResponse, network: string): boolean {
  return findExactKind(supported, network) !== undefined;
}

/**
 * Read the publisher's wallet on a network from a /supported response.
 *
 * @returns The checksummed address, or null when the network has no valid wallet
 */
export function readPayTo(supported: X402SupportedResponse, network: string): string | null {
  const payTo: unknown = findExactKind(supported, network)?.extra?.['payTo'];
  if (typeof payTo !== 'string') return null;
  try {
    return getAddress(payTo);
  } catch {
    return null;
  }
}

/**
 * Get EIP-712 domain info from the facilitator's /supported endpoint.
 *
 * @param facilitatorUrl - Base URL of the facilitator (e.g., "https://gateway.kobaru.io")
 * @param publisherKey - Publisher key (kbr_pub_*)
 * @param network - CAIP-2 network identifier to match
 * @param supported - Response already fetched for this payment, used instead of a new request
 * @returns EIP-712 domain info (name, version, verifyingContract)
 */
export async function getSupported(
  facilitatorUrl: string,
  publisherKey: string,
  network: string,
  supported?: X402SupportedResponse,
): Promise<EIP712DomainInfo> {
  const data = supported ?? (await fetchSupported(facilitatorUrl, publisherKey));
  const matchingKind = findExactKind(data, network);

  if (!matchingKind) {
    throw new Error(`No supported kind found for network ${network}`);
  }

  const extra = matchingKind.extra as Record<string, unknown> | undefined;
  if (!extra) {
    throw new Error(`No EIP-712 domain info for network ${network}`);
  }

  const name = extra['name'];
  const version = extra['version'];
  const asset = extra['asset'];
  if (typeof name !== 'string' || typeof version !== 'string' || typeof asset !== 'string') {
    throw new Error(`Incomplete EIP-712 domain info for network ${network}: missing name, version, or asset`);
  }

  const { payTo: _payTo, ...signingExtra } = extra;

  return {
    name,
    version,
    verifyingContract: asset,
    extra: signingExtra,
  };
}

/**
 * Submit a signed payment to the facilitator's /settle endpoint.
 *
 * @param facilitatorUrl - Base URL of the facilitator
 * @param publisherKey - Publisher key (kbr_pub_*)
 * @param paymentPayload - Signed payment payload (x402 v2 envelope)
 * @param paymentRequirements - The payment requirements for settlement
 * @returns Settlement result with txHash
 * @throws PaymentNotAcceptedError if the facilitator refused and nothing was charged
 * @throws Error if settlement fails, does not end in time or server returns any other error
 */
export async function settle(
  facilitatorUrl: string,
  publisherKey: string,
  paymentPayload: X402PaymentPayload,
  paymentRequirements: X402PaymentRequirements,
): Promise<SettleResult> {
  assertAllowedUrl(facilitatorUrl, 'Facilitator URL');
  const url = `${facilitatorUrl}/settle`;

  const settleHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (publisherKey) {
    settleHeaders['Authorization'] = `Bearer ${publisherKey}`;
  }

  // Covers the body too
  const signal = AbortSignal.timeout(PAYMENT_ANSWER_DEADLINE_MS);
  const response = await fetch(url, {
    method: 'POST',
    headers: settleHeaders,
    body: JSON.stringify({ paymentPayload, paymentRequirements }),
    signal,
  });

  if (!response.ok) {
    const body = await readBody(response);
    // An unfinished answer is not a refusal
    signal.throwIfAborted();
    // A failure that names a transaction, or says it is pending, was broadcast
    const broadcast = Boolean(body['transaction']) ||
      [body['errorReason'], body['error']].includes('settlement_pending');
    if (!broadcast && REFUSED_STATUSES.has(response.status)) {
      throw new PaymentNotAcceptedError(refusalReason(response.status, body));
    }
    throw new Error(`Facilitator /settle failed: HTTP ${response.status}`);
  }

  const data = (await response.json()) as X402SettleResponse;

  if (!data.success) {
    throw new Error(`Settlement failed: ${data.errorReason ?? data.errorMessage ?? 'unknown'}`);
  }

  return {
    success: true,
    txHash: data.transaction,
    network: data.network,
    payer: data.payer,
  };
}

// -- Internal Helpers ---

function findExactKind(
  supported: X402SupportedResponse,
  network: string,
): X402SupportedResponse['kinds'][number] | undefined {
  return supported.kinds.find((kind) => kind.network === network && kind.scheme === 'exact');
}

/** Read a JSON object from a response, or an empty one when there is none to read. */
async function readBody(response: Response): Promise<Record<string, unknown>> {
  const body: unknown = await response.json().catch(() => null);
  return typeof body === 'object' && body !== null ? { ...body } : {};
}

function refusalReason(status: number, body: Readonly<Record<string, unknown>>): string {
  const details = [body['errorReason'] ?? body['error'], body['message']]
    .filter((detail) => typeof detail === 'string' && detail !== '');
  return [`HTTP ${status}`, ...details].join(': ').slice(0, MAX_REASON_LENGTH);
}
