/**
 * Meta tag parser for x402 payment detection.
 *
 * Extracts and validates the <meta name="x402-payment-required"> tag
 * from HTML content. The tag contains a base64-encoded JSON payload
 * describing the payment terms.
 */

import { findInitConfigs, findScripts, UNREADABLE } from './page-scripts.js';

export interface AcceptedPayment {
  readonly scheme: string;
  readonly network: string;
  readonly amount: string;
  readonly asset?: string;
  readonly payTo?: string;
}

export interface MetaTagPayload {
  readonly x402Version: 2;
  readonly mode: 'client' | 'server';
  readonly facilitatorUrl: string;
  readonly publisherKey?: string;
  readonly paymentUrl?: string;
  /** Empty when the page asks for a payment that must not be made. */
  readonly accepts: readonly AcceptedPayment[];
  readonly optimistic: boolean;
}

/**
 * The page asks for a payment, but its terms are refused. Not null, which would
 * mean a free page, and without the key, so it can't be sent or logged.
 */
const REFUSED: MetaTagPayload = {
  x402Version: 2,
  mode: 'client',
  facilitatorUrl: '',
  accepts: [],
  optimistic: false,
};

/**
 * Regex to match the x402 payment meta tag.
 * Matches: <meta name="x402-payment-required" content="...">
 * Case-insensitive, supports single or double quotes.
 * Allows extra attributes between name and content.
 */
const META_TAG_REGEX =
  /<meta\s+name=["']x402-payment-required["']\s+content=["']([^"']+)["']/i;

/**
 * Parse an HTML string for the x402 payment meta tag.
 *
 * @param html - Raw HTML content
 * @returns Parsed and validated MetaTagPayload, or null if no valid tag found
 */
export function parseMetaTag(html: string): MetaTagPayload | null {
  const match = META_TAG_REGEX.exec(html);
  if (!match?.[1]) {
    return null;
  }

  const base64Content = match[1];

  // Base64-decode
  let jsonString: string;
  try {
    jsonString = Buffer.from(base64Content, 'base64').toString('utf-8');
  } catch {
    return null;
  }

  // JSON-parse
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonString);
  } catch {
    return null;
  }

  // Validate structure
  if (!isRecord(parsed)) {
    return null;
  }

  // Validate x402Version === 2
  if (parsed['x402Version'] !== 2) {
    return null;
  }

  // Validate mode
  const mode = parsed['mode'];
  if (mode !== 'client' && mode !== 'server') {
    return null;
  }

  // Validate required string fields
  const facilitatorUrl = parsed['facilitatorUrl'];
  if (typeof facilitatorUrl !== 'string' || facilitatorUrl.length === 0) {
    return null;
  }

  const publisherKey = readPublisherKey(parsed);
  if (publisherKey === null) {
    return REFUSED;
  }
  if (!isOptionalString(parsed['publisherKey']) || !isOptionalString(parsed['siteKey'])) {
    return null;
  }

  // Validate accepts array
  const accepts = parsed['accepts'];
  if (!Array.isArray(accepts) || accepts.length === 0) {
    return null;
  }

  // Validate first accepted payment
  const first: unknown = accepts[0];
  if (!isRecord(first)) {
    return null;
  }

  if (
    typeof first['scheme'] !== 'string' ||
    typeof first['network'] !== 'string' ||
    typeof first['amount'] !== 'string'
  ) {
    return null;
  }
  // asset and payTo are optional — validated below if present

  // Validate optional paymentUrl
  const paymentUrl = parsed['paymentUrl'];
  if (paymentUrl !== undefined && typeof paymentUrl !== 'string') {
    return null;
  }

  // Build validated accepts array
  const validatedAccepts: AcceptedPayment[] = [];
  let invalidPayTo = false;
  for (const entry of accepts) {
    if (!isRecord(entry)) continue;
    if (
      typeof entry['scheme'] !== 'string' ||
      typeof entry['network'] !== 'string' ||
      typeof entry['amount'] !== 'string'
    ) {
      continue;
    }
    // payTo may be absent, but one that is present and invalid is never replaced
    const entryPayTo = entry['payTo'];
    if (entryPayTo !== undefined && (typeof entryPayTo !== 'string' || !isEthAddress(entryPayTo))) {
      invalidPayTo = true;
      continue;
    }
    // Validate asset if present (must be valid Ethereum address)
    const entryAsset = typeof entry['asset'] === 'string' ? entry['asset'] : undefined;
    if (entryAsset !== undefined && !isEthAddress(entryAsset)) {
      continue;
    }
    validatedAccepts.push({
      scheme: entry['scheme'],
      network: entry['network'],
      amount: entry['amount'],
      ...(entryAsset !== undefined ? { asset: entryAsset } : {}),
      ...(entryPayTo !== undefined ? { payTo: entryPayTo } : {}),
    });
  }

  if (validatedAccepts.length === 0) {
    return invalidPayTo ? REFUSED : null;
  }

  // Extract data-optimistic attribute from the full meta tag
  const optimisticMatch = /<meta[^>]*data-optimistic=["']([^"']+)["'][^>]*>/i.exec(html);
  const optimistic = optimisticMatch?.[1] !== 'false';

  return {
    x402Version: 2,
    mode,
    facilitatorUrl,
    ...(publisherKey ? { publisherKey } : {}),
    ...(typeof paymentUrl === 'string' ? { paymentUrl } : {}),
    accepts: validatedAccepts,
    optimistic,
  };
}

// -- Script Tag Parser ---

/**
 * Parse SDK payment config from a `<script src="...paperwall..." data-*>` tag.
 *
 * @param html - Raw HTML content
 * @returns Parsed and validated MetaTagPayload, or null if no valid tag found
 */
export function parseScriptTag(html: string): MetaTagPayload | null {
  for (const { attributes } of findScripts(html)) {
    if (!attributes.get('src')?.toLowerCase().includes('paperwall')) continue;

    const data = (name: string): string | undefined => attributes.get(`data-${name}`) || undefined;
    const result = buildFromConfig({
      facilitatorUrl: data('facilitator-url'),
      payTo: data('pay-to'),
      price: data('price'),
      network: data('network'),
      accepts: parseJsonArray(data('accepts')),
      mode: data('mode'),
      asset: data('asset'),
      paymentUrl: data('payment-url'),
      publisherKey: data('publisher-key'),
      siteKey: data('site-key'),
      optimistic: data('optimistic'),
    });
    if (result) return result;
  }

  return null;
}

function parseJsonArray(json: string | undefined): readonly unknown[] | undefined {
  if (json === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

// -- Init Call Parser ---

/**
 * Parse SDK payment config from a `Paperwall.init({ ... })` call in HTML.
 *
 * Reads the call without running the page (see page-scripts.ts). A value that
 * is not written in the call, such as a variable, is never guessed: guessing
 * could pay the wrong amount or address.
 *
 * @param html - Raw HTML content
 * @returns Parsed and validated MetaTagPayload, or null if no valid call found
 */
export function parseInitCall(html: string): MetaTagPayload | null {
  if (!html.includes('Paperwall')) return null;

  for (const { code, isModule } of findScripts(html)) {
    for (const config of findInitConfigs(code, isModule)) {
      const result = buildFromConfig(config);
      if (result) return result;
    }
  }

  return null;
}

/** Build the payload from a config whose values may be missing or unreadable. */
function buildFromConfig(config: Readonly<Record<string, unknown>>): MetaTagPayload | null {
  const { facilitatorUrl, price, payTo, network, asset, accepts } = config;
  const publisherKey = readPublisherKey(config);
  if (publisherKey === null) return REFUSED;
  if (typeof facilitatorUrl !== 'string') return null;

  const shared = {
    facilitatorUrl,
    mode: readString(config['mode']),
    paymentUrl: readString(config['paymentUrl']),
    publisherKey,
    optimistic: String(config['optimistic']),
  };

  // With a publisher key, the facilitator knows the wallet of each network. Only in
  // client mode, and a mode that cannot be read is not assumed to be one.
  const payToOptional = Boolean(publisherKey) && (config['mode'] === undefined || config['mode'] === 'client');

  // Mode A: single-network with individual properties
  if (network !== undefined) {
    if (typeof price !== 'string' || typeof network !== 'string') return null;
    if (!isOptionalString(asset) || !isOptionalString(payTo)) return null;
    if (payTo === undefined && !payToOptional) return null;
    return buildPayload({ ...shared, payTo, price, network, asset });
  }

  // Mode B: multi-network with accepts array. Like in the SDK, one entry that
  // cannot be used makes the whole config invalid.
  if (!Array.isArray(accepts)) return null;
  const entries: RawAcceptEntry[] = [];
  for (const entry of accepts) {
    const resolved = isRecord(entry) ? resolveAcceptEntry(entry, { price, payTo, payToOptional }) : null;
    if (!resolved) return null;
    entries.push(resolved);
  }
  return buildMultiNetworkPayload({ ...shared, accepts: entries });
}

// -- Shared Helpers ---

interface RawPaymentConfig {
  readonly facilitatorUrl: string;
  readonly payTo?: string | undefined;
  readonly price: string;
  readonly network: string;
  readonly mode?: string;
  readonly asset?: string;
  readonly paymentUrl?: string;
  readonly publisherKey?: string;
  readonly optimistic?: string;
}

interface RawAcceptEntry {
  readonly scheme?: string | undefined;
  readonly network: string;
  readonly amount: string;
  readonly asset?: string | undefined;
  readonly payTo?: string | undefined;
}

interface AcceptDefaults {
  readonly price: unknown;
  readonly payTo: unknown;
  /** Accept an entry left without a payTo, to be filled in from /supported. */
  readonly payToOptional: boolean;
}

interface RawMultiNetworkConfig {
  readonly facilitatorUrl: string;
  readonly accepts: readonly RawAcceptEntry[];
  readonly mode?: string;
  readonly paymentUrl?: string;
  readonly publisherKey?: string;
  readonly optimistic?: string;
}

/**
 * Complete an accepts entry with the top-level price and payTo, the same way
 * the publisher SDK does: one price for every network, and the entry's own
 * payTo when it has one.
 *
 * Only a missing value is inherited. Returns null when a value is present but
 * not a string, or when no payTo is left and it is not optional: filling it in
 * could pay an address the publisher did not choose for that network.
 */
function resolveAcceptEntry(
  entry: Readonly<Record<string, unknown>>,
  defaults: AcceptDefaults,
): RawAcceptEntry | null {
  const { scheme, network, asset } = entry;
  const amount = defaults.price !== undefined ? defaults.price : entry['amount'];
  const payTo = entry['payTo'] !== undefined ? entry['payTo'] : defaults.payTo;

  if (typeof network !== 'string' || typeof amount !== 'string') return null;
  if (!isOptionalString(scheme) || !isOptionalString(asset) || !isOptionalString(payTo)) return null;
  if (payTo === undefined && !defaults.payToOptional) return null;
  return { scheme, network, amount, asset, payTo };
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string';
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * Read the publisher key of a page like the publisher SDK does: trimmed, and
 * absent when blank. `siteKey` is its deprecated name, used by pages with SDK
 * 0.2.0 and 0.3.0: the first non-blank of the two wins, `publisherKey` first.
 *
 * Returns null, to refuse the page, when either name holds a secret API key.
 */
function readPublisherKey(page: Readonly<Record<string, unknown>>): string | undefined | null {
  const keys = [page['publisherKey'], page['siteKey']].map((value) => readString(value)?.trim());
  if (keys.some((key) => key !== undefined && isSecretApiKey(key))) return null;
  // Set but unreadable, such as a variable: siteKey may name another account
  if (keys[0] === undefined && page['publisherKey'] === UNREADABLE) return undefined;
  return keys.find((key) => key);
}

/** Detects a Kobaru secret API key, even with invisible characters in it. Same rule as the SDK. */
function isSecretApiKey(value: string): boolean {
  return /kbr_(live|test)_/i.test(value.replace(/[\s\p{Cf}]/gu, ''));
}

/**
 * Validate raw config values and build a MetaTagPayload.
 * Shared by parseScriptTag and parseInitCall.
 */
function buildPayload(config: RawPaymentConfig): MetaTagPayload | null {
  // Validate facilitatorUrl
  try {
    const parsed = new URL(config.facilitatorUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  } catch {
    return null;
  }

  // Validate payTo is an Ethereum address if present
  if (config.payTo !== undefined && !isEthAddress(config.payTo)) return null;

  // Validate price is a positive integer (smallest unit)
  if (!/^\d+$/.test(config.price) || config.price === '0') return null;

  // Validate network is CAIP-2 format
  if (!/^eip155:\d+$/.test(config.network)) return null;

  // Validate mode
  const mode = config.mode ?? 'client';
  if (mode !== 'client' && mode !== 'server') return null;

  // Validate asset if present (no default — let network selector resolve)
  const asset = config.asset;
  if (asset !== undefined && !isEthAddress(asset)) return null;

  // Validate paymentUrl if present
  if (config.paymentUrl) {
    try {
      new URL(config.paymentUrl);
    } catch {
      return null;
    }
  }

  return {
    x402Version: 2,
    mode,
    facilitatorUrl: config.facilitatorUrl,
    ...(config.publisherKey ? { publisherKey: config.publisherKey } : {}),
    ...(config.paymentUrl ? { paymentUrl: config.paymentUrl } : {}),
    accepts: [
      {
        scheme: 'exact',
        network: config.network,
        amount: config.price,
        ...(asset !== undefined ? { asset } : {}),
        ...(config.payTo !== undefined ? { payTo: config.payTo } : {}),
      },
    ],
    optimistic: config.optimistic !== 'false',
  };
}

/**
 * Validate a multi-network config and build a MetaTagPayload.
 * Used when publishers specify accepts[] instead of a single network.
 */
function buildMultiNetworkPayload(config: RawMultiNetworkConfig): MetaTagPayload | null {
  // Validate facilitatorUrl
  try {
    const parsed = new URL(config.facilitatorUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  } catch {
    return null;
  }

  if (config.accepts.length === 0) return null;

  // Validate mode
  const mode = config.mode ?? 'client';
  if (mode !== 'client' && mode !== 'server') return null;

  // Validate paymentUrl if present
  if (config.paymentUrl) {
    try {
      new URL(config.paymentUrl);
    } catch {
      return null;
    }
  }

  // Build validated accepts array
  const validatedAccepts: AcceptedPayment[] = [];
  for (const entry of config.accepts) {
    // Validate network is CAIP-2 format
    if (!/^eip155:\d+$/.test(entry.network)) continue;

    // Validate amount is a positive integer
    if (!/^\d+$/.test(entry.amount) || entry.amount === '0') continue;

    // Validate asset if present
    if (entry.asset !== undefined && !isEthAddress(entry.asset)) continue;

    // Validate payTo if present
    if (entry.payTo !== undefined && !isEthAddress(entry.payTo)) continue;

    validatedAccepts.push({
      scheme: entry.scheme ?? 'exact',
      network: entry.network,
      amount: entry.amount,
      ...(entry.asset !== undefined ? { asset: entry.asset } : {}),
      ...(entry.payTo !== undefined ? { payTo: entry.payTo } : {}),
    });
  }

  if (validatedAccepts.length === 0) return null;

  return {
    x402Version: 2,
    mode,
    facilitatorUrl: config.facilitatorUrl,
    ...(config.publisherKey ? { publisherKey: config.publisherKey } : {}),
    ...(config.paymentUrl ? { paymentUrl: config.paymentUrl } : {}),
    accepts: validatedAccepts,
    optimistic: config.optimistic !== 'false',
  };
}

/**
 * Type guard for plain objects.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Check if a value is a valid Ethereum address (0x + 40 hex chars).
 */
function isEthAddress(value: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(value);
}
