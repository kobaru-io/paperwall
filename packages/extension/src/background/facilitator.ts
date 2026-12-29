// ── Facilitator Client ───────────────────────────────────────────
// HTTP client for the Paperwall facilitator service.
// Endpoints: GET /supported, POST /verify, POST /settle

import type {
  PaymentPayload,
  PaymentRequirements,
  VerifyResponse,
  SettleResponse,
  SupportedResponse,
} from '@x402/core/types';
import { isPrivateIP } from '../shared/origin-security.js';

export type { PaymentPayload, PaymentRequirements, VerifyResponse, SettleResponse, SupportedResponse };

/** Longest hash or error text kept from a facilitator. */
const MAX_TEXT_LENGTH = 300;

/** Request timeout in milliseconds. */
const REQUEST_TIMEOUT_MS = 30_000;

// ── Supported Response Cache ─────────────────────────────────────

const supportedCache = new Map<string, { data: SupportedResponse; timestamp: number }>();
const SUPPORTED_CACHE_TTL = 3_600_000; // 1 hour

export function clearSupportedCache(): void {
  supportedCache.clear();
}

// ── Client Functions ─────────────────────────────────────────────

/**
 * Fetches supported payment kinds from the facilitator.
 * Without a site key, results are cached in-memory for 1 hour per facilitatorUrl.
 * With one, the answer holds the publisher's current wallets, so it is always
 * fetched again: a cached one could send a payment to a wallet they replaced.
 */
export async function getSupported(
  facilitatorUrl: string,
  siteKey?: string,
  timeoutMs?: number,
): Promise<SupportedResponse> {
  // Validate facilitator URL for security
  if (!isAllowedFacilitatorUrl(facilitatorUrl)) {
    throw new FacilitatorError(
      'Facilitator URL must be HTTPS and cannot be a private IP address',
      'INVALID_URL',
    );
  }

  const cached = siteKey ? undefined : supportedCache.get(facilitatorUrl);
  if (cached && Date.now() - cached.timestamp < SUPPORTED_CACHE_TTL) {
    return cached.data;
  }

  const url = `${facilitatorUrl.replace(/\/$/, '')}/supported`;
  const headers = buildHeaders(siteKey);
  const data = await fetchWithTimeout(
    url,
    { method: 'GET', headers, ...(siteKey ? { cache: 'no-store' as const } : {}) },
    readSupported,
    timeoutMs,
  );
  if (!siteKey) supportedCache.set(facilitatorUrl, { data, timestamp: Date.now() });
  return data;
}

/**
 * Verifies a signed payment with the facilitator.
 */
export async function verify(
  facilitatorUrl: string,
  siteKey: string | undefined,
  payload: PaymentPayload,
  requirements: PaymentRequirements,
): Promise<VerifyResponse> {
  // Validate facilitator URL for security
  if (!isAllowedFacilitatorUrl(facilitatorUrl)) {
    throw new FacilitatorError(
      'Facilitator URL must be HTTPS and cannot be a private IP address',
      'INVALID_URL',
    );
  }

  const url = `${facilitatorUrl.replace(/\/$/, '')}/verify`;
  const headers = buildHeaders(siteKey);

  return fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ paymentPayload: payload, paymentRequirements: requirements }),
  }, readJson<VerifyResponse>);
}

/**
 * Statuses that mean the facilitator refused before sending anything on-chain.
 * Any other error may come after the broadcast: a 409 `settlement_pending`, a
 * gateway timeout or a dropped connection, for example.
 */
const REFUSED_STATUSES: ReadonlySet<number> = new Set([400, 401, 402, 403, 404, 422, 429, 503]);

/**
 * Settles a signed payment on-chain via the facilitator.
 *
 * Throws SettlementUnknownError when the payment may have gone through, and any
 * other error only when the reader was not charged.
 */
export async function settle(
  facilitatorUrl: string,
  siteKey: string | undefined,
  payload: PaymentPayload,
  requirements: PaymentRequirements,
): Promise<SettleResponse> {
  // Validate facilitator URL for security
  if (!isAllowedFacilitatorUrl(facilitatorUrl)) {
    throw new FacilitatorError(
      'Facilitator URL must be HTTPS and cannot be a private IP address',
      'INVALID_URL',
    );
  }

  const url = `${facilitatorUrl.replace(/\/$/, '')}/settle`;
  const headers = buildHeaders(siteKey);

  let status: number;
  let result: Partial<SettleResponse> & { readonly error?: unknown };
  try {
    [status, result] = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ paymentPayload: payload, paymentRequirements: requirements }),
      },
      async (response) => {
        // A refusal is final even without a readable body
        const body: unknown = await response.json().catch(() => null);
        return [response.status, body !== null && typeof body === 'object' ? body : {}];
      },
    );
  } catch (err) {
    throw new SettlementUnknownError(err);
  }

  // A failure that names a transaction, or says it is pending, was broadcast
  const broadcast = Boolean(result.transaction) || [result.errorReason, result.error].includes('settlement_pending');

  if (status === 200 && result.success !== false && typeof result.transaction === 'string' && result.transaction) {
    return { ...result, transaction: result.transaction.slice(0, MAX_TEXT_LENGTH) } as SettleResponse;
  }
  if (!broadcast && (REFUSED_STATUSES.has(status) || (status === 200 && result.success === false))) {
    const reason = result.errorReason ?? result.error;
    throw new FacilitatorError(
      typeof reason === 'string' ? reason.slice(0, MAX_TEXT_LENGTH) : `Facilitator error: HTTP ${status}`,
      'FACILITATOR_ERROR',
    );
  }
  throw new SettlementUnknownError(new Error(`HTTP ${status}`));
}

// ── URL Validation ──────────────────────────────────────────────

/**
 * Validates that a facilitator URL is safe to use.
 * Enforces HTTPS and blocks private/internal IPs to prevent SSRF.
 */
function isAllowedFacilitatorUrl(url: string): boolean {
  try {
    const parsed = new URL(url);

    // Enforce HTTPS only
    if (parsed.protocol !== 'https:') {
      return false;
    }

    // Block private/internal IPs
    if (isPrivateIP(parsed.hostname)) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

// ── Internal Helpers ─────────────────────────────────────────────

function buildHeaders(
  siteKey?: string,
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (siteKey) {
    headers['Authorization'] = `Bearer ${siteKey}`;
  }
  return headers;
}

/** The timeout also covers `read`, because a response body can stall too. */
async function fetchWithTimeout<T>(
  url: string,
  options: RequestInit,
  read: (response: Response) => Promise<T>,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    timeoutMs,
  );

  try {
    return await read(await fetch(url, {
      ...options,
      signal: controller.signal,
    }));
  } finally {
    clearTimeout(timeoutId);
  }
}

async function readJson<T>(response: Response): Promise<T> {
  await assertOk(response);
  const body: unknown = await response.json().catch((err: unknown) => {
    // A dropped or timed out body is a network error, not an answer
    if (err instanceof SyntaxError) return null;
    throw err;
  });
  if (body === null || typeof body !== 'object') throw malformedAnswer();
  return body as T;
}

async function readSupported(response: Response): Promise<SupportedResponse> {
  const data = await readJson<SupportedResponse>(response);
  if (!Array.isArray(data.kinds)) throw malformedAnswer();
  return { ...data, kinds: data.kinds.filter((kind) => kind !== null && typeof kind === 'object') };
}

function malformedAnswer(): FacilitatorError {
  return new FacilitatorError('The facilitator sent a malformed answer', 'FACILITATOR_ERROR');
}

async function assertOk(response: Response): Promise<void> {
  if (response.ok) return;
  const refused = REFUSED_STATUSES.has(response.status);

  if (response.status === 401) {
    throw new FacilitatorError(
      'Unauthorized: invalid or missing site key',
      'UNAUTHORIZED',
      refused,
    );
  }

  if (response.status === 429) {
    throw new FacilitatorError(
      'Facilitator rate limit exceeded',
      'RATE_LIMITED',
      refused,
    );
  }

  // Try to parse error body
  let message = `Facilitator error: HTTP ${response.status}`;
  try {
    const body = (await response.json()) as { error?: unknown; invalidReason?: unknown };
    const reason = body.invalidReason ?? body.error;
    if (typeof reason === 'string' && reason) {
      message = reason.slice(0, MAX_TEXT_LENGTH);
    }
  } catch {
    // Ignore parse errors
  }

  throw new FacilitatorError(message, 'FACILITATOR_ERROR', refused);
}

/** The payment may have gone through, although no confirmation arrived. */
export class SettlementUnknownError extends Error {
  constructor(cause: unknown) {
    super(
      'The payment service gave no clear answer. The payment may still go through, so check your balance before paying again.',
      { cause },
    );
    this.name = 'SettlementUnknownError';
  }
}

export class FacilitatorError extends Error {
  readonly code: string;
  /** True for the HTTP statuses that settle() also takes as a clear refusal. */
  readonly refused: boolean;

  constructor(message: string, code: string, refused = false) {
    super(message);
    this.name = 'FacilitatorError';
    this.code = code;
    this.refused = refused;
  }
}
