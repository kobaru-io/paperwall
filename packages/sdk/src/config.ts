import type { AcceptEntry } from './types';
import { PaperwallConfig, PaperwallError } from './types';

/**
 * Validates that a string is a well-formed URL (http or https).
 */
function isValidUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Validates that a string is a valid Ethereum address (0x + 40 hex chars).
 */
function isValidEthAddress(value: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(value);
}

/**
 * Validates a CAIP-2 chain identifier (namespace:reference).
 * E.g. "eip155:1", "eip155:324705682".
 */
function isValidCaip2(value: string): boolean {
  return /^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$/.test(value);
}

/**
 * Validates that a string is a positive integer (no decimals).
 * Rejects decimal strings like "0.01" that would crash BigInt conversion.
 */
function isPositiveInteger(value: string): boolean {
  // Must be digits only (with optional leading zeros)
  if (!/^\d+$/.test(value)) return false;

  // Convert to BigInt to check it's positive
  try {
    return BigInt(value) > 0n;
  } catch {
    return false;
  }
}

/**
 * Detects Kobaru secret API keys, which must never be published in a page.
 * Also matches keys pasted with a prefix, quotes, whitespace or invisible characters.
 */
function isSecretApiKey(value: string): boolean {
  return /kbr_(live|test)_/i.test(value.replace(/[\s\p{Cf}]/gu, ''));
}

/**
 * Picks the publisher key among its current and deprecated names: the first
 * non-blank one wins. Each is validated, so a secret in the ignored one is
 * refused too.
 */
function resolvePublisherKey(publisherKey: unknown, siteKey: unknown): string | undefined {
  const [current, deprecated] = Object.entries({ publisherKey, siteKey }).map(([name, value]) => {
    // Plain JavaScript callers can pass any type
    if (value && typeof value !== 'string') {
      throw new PaperwallError(`Invalid ${name}: must be a string`);
    }
    const key = ((value || '') as string).trim();
    if (isSecretApiKey(key)) {
      throw new PaperwallError(
        'This is a secret API key. Never put it in a page. Use your publisher key (kbr_pub_…).'
      );
    }
    return key;
  });
  return current || deprecated || undefined;
}

/**
 * Parses and validates a partial config into a full PaperwallConfig.
 * Throws PaperwallError for missing or invalid fields.
 *
 * payTo may be left out in client mode when there is a publisherKey: the facilitator
 * then returns the wallet registered for each network.
 */
export function parseConfig(input: Partial<PaperwallConfig>): PaperwallConfig {
  const mode = input.mode ?? 'client';
  const publisherKey = resolvePublisherKey(input.publisherKey, input.siteKey);
  const payTo = input.payTo || undefined;

  if (!input.facilitatorUrl) {
    throw new PaperwallError('Missing required field: facilitatorUrl');
  }
  if (!isValidUrl(input.facilitatorUrl)) {
    throw new PaperwallError('Invalid facilitatorUrl: must be a valid HTTP(S) URL');
  }

  if (!payTo && !(publisherKey && mode === 'client')) {
    throw new PaperwallError('Missing required field: payTo');
  }
  if (payTo && !isValidEthAddress(payTo)) {
    throw new PaperwallError('Invalid payTo: must be a valid Ethereum address (0x + 40 hex chars)');
  }

  if (!input.price) {
    throw new PaperwallError('Missing required field: price');
  }
  if (!isPositiveInteger(input.price)) {
    throw new PaperwallError('Invalid price: must be a positive integer (smallest unit, e.g. "1000000" for $1 USDC)');
  }

  if (input.network && input.accepts && input.accepts.length > 0) {
    throw new PaperwallError('network and accepts are mutually exclusive: use one or the other');
  }
  if (!input.network && (!input.accepts || input.accepts.length === 0)) {
    throw new PaperwallError('Missing required field: network (or accepts for multi-network)');
  }

  if (input.network && !isValidCaip2(input.network)) {
    throw new PaperwallError('Invalid network: must be a valid CAIP-2 identifier (e.g. eip155:1)');
  }

  if (input.accepts) {
    for (const entry of input.accepts) {
      if (!entry.network || !isValidCaip2(entry.network)) {
        throw new PaperwallError(
          `Invalid accepts entry: network must be a valid CAIP-2 identifier (got "${entry.network ?? ''}")`
        );
      }
      if (entry.asset !== undefined && !isValidEthAddress(entry.asset)) {
        throw new PaperwallError(
          `Invalid accepts entry: asset must be a valid Ethereum address (got "${entry.asset}")`
        );
      }
      if (entry.payTo !== undefined && !isValidEthAddress(entry.payTo)) {
        throw new PaperwallError(
          `Invalid accepts entry: payTo must be a valid Ethereum address (got "${entry.payTo}")`
        );
      }
    }
  }

  if (input.asset && !isValidEthAddress(input.asset)) {
    throw new PaperwallError('Invalid asset: must be a valid Ethereum address (0x + 40 hex chars)');
  }

  if (mode === 'server' && !input.paymentUrl) {
    throw new PaperwallError('Missing paymentUrl: required when mode is "server"');
  }

  if (input.paymentUrl && !isValidUrl(input.paymentUrl)) {
    throw new PaperwallError('Invalid paymentUrl: must be a valid HTTP(S) URL');
  }

  return {
    facilitatorUrl: input.facilitatorUrl,
    payTo,
    price: input.price,
    network: input.network,
    accepts: input.accepts,
    asset: input.asset,
    mode,
    paymentUrl: input.paymentUrl,
    publisherKey,
    onPaymentSuccess: input.onPaymentSuccess,
    onPaymentError: input.onPaymentError,
    optimistic: input.optimistic,
    onOptimisticAccess: input.onOptimisticAccess,
  };
}

/**
 * Reads data-* attributes from a script element and parses them into a PaperwallConfig.
 * Returns null if the script tag lacks required data attributes.
 * Throws PaperwallError for a secret API key, even when other attributes are missing.
 */
export function parseScriptTag(scriptElement: HTMLScriptElement): PaperwallConfig | null {
  const facilitatorUrl = scriptElement.getAttribute('data-facilitator-url');
  const payTo = scriptElement.getAttribute('data-pay-to') ?? undefined;
  // Resolved before the checks below: a secret key is refused even on an incomplete tag
  const publisherKey = resolvePublisherKey(
    scriptElement.getAttribute('data-publisher-key'),
    scriptElement.getAttribute('data-site-key'),
  );
  const price = scriptElement.getAttribute('data-price');
  const network = scriptElement.getAttribute('data-network');

  if (!facilitatorUrl || (!payTo && !publisherKey) || !price) {
    return null;
  }

  // Parse multi-network accepts array from data-accepts JSON attribute
  const rawAccepts = scriptElement.getAttribute('data-accepts');
  let accepts: AcceptEntry[] | undefined;
  if (rawAccepts) {
    try {
      accepts = JSON.parse(rawAccepts) as AcceptEntry[];
    } catch {
      // Malformed JSON -- pass empty array so parseConfig validation catches it
      accepts = [];
    }
  }

  // If neither network nor accepts is provided, return null
  if (!network && !accepts) {
    return null;
  }

  // Validate mode attribute value
  const rawMode = scriptElement.getAttribute('data-mode');
  const mode = rawMode === 'client' || rawMode === 'server' ? rawMode : undefined;

  const asset = scriptElement.getAttribute('data-asset') ?? undefined;
  const paymentUrl = scriptElement.getAttribute('data-payment-url') ?? undefined;
  const rawOptimistic = scriptElement.getAttribute('data-optimistic');
  const optimistic = rawOptimistic === 'false' ? false : undefined;

  return parseConfig({
    facilitatorUrl,
    payTo,
    price,
    network: network ?? undefined,
    accepts,
    asset,
    mode,
    paymentUrl,
    publisherKey,
    optimistic,
  });
}
