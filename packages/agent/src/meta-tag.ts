/**
 * Meta tag parser for x402 payment detection.
 *
 * Extracts and validates the <meta name="x402-payment-required"> tag
 * from HTML content. The tag contains a base64-encoded JSON payload
 * describing the payment terms.
 */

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
  readonly siteKey?: string;
  readonly paymentUrl?: string;
  readonly accepts: readonly AcceptedPayment[];
  readonly optimistic: boolean;
}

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

  const siteKey = parsed['siteKey'];
  if (siteKey !== undefined && typeof siteKey !== 'string') {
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
  for (const entry of accepts) {
    if (!isRecord(entry)) continue;
    if (
      typeof entry['scheme'] !== 'string' ||
      typeof entry['network'] !== 'string' ||
      typeof entry['amount'] !== 'string'
    ) {
      continue;
    }
    // Validate asset if present (must be valid Ethereum address)
    const entryAsset = typeof entry['asset'] === 'string' ? entry['asset'] : undefined;
    if (entryAsset !== undefined && !isEthAddress(entryAsset)) {
      continue;
    }
    // payTo is optional — let the network selector resolve it if absent
    const entryPayTo = typeof entry['payTo'] === 'string' ? entry['payTo'] : undefined;
    validatedAccepts.push({
      scheme: entry['scheme'],
      network: entry['network'],
      amount: entry['amount'],
      ...(entryAsset !== undefined ? { asset: entryAsset } : {}),
      ...(entryPayTo !== undefined ? { payTo: entryPayTo } : {}),
    });
  }

  if (validatedAccepts.length === 0) {
    return null;
  }

  // Extract data-optimistic attribute from the full meta tag
  const optimisticMatch = /<meta[^>]*data-optimistic=["']([^"']+)["'][^>]*>/i.exec(html);
  const optimistic = optimisticMatch?.[1] !== 'false';

  return {
    x402Version: 2,
    mode,
    facilitatorUrl,
    ...(typeof siteKey === 'string' && siteKey.length > 0 ? { siteKey } : {}),
    ...(typeof paymentUrl === 'string' ? { paymentUrl } : {}),
    accepts: validatedAccepts,
    optimistic,
  };
}

// -- Script Tag Parser ---

interface ScriptElement {
  readonly attributes: string;
  readonly body: string;
}

/**
 * Yield the `<script>` elements of a page. HTML comments are skipped, and text
 * outside script elements is never returned: a visitor's comment that shows
 * payment code must not decide where the money goes.
 */
function* scriptElements(html: string): Generator<ScriptElement> {
  const lower = html.toLowerCase();
  let pos = 0;

  while (true) {
    const script = lower.indexOf('<script', pos);
    if (script === -1) return;

    const comment = lower.indexOf('<!--', pos);
    if (comment !== -1 && comment < script) {
      const commentEnd = lower.indexOf('-->', comment + 4);
      if (commentEnd === -1) return;
      pos = commentEnd + 3;
      continue;
    }

    const attributesStart = script + '<script'.length;
    const attributesEnd = findTagEnd(html, attributesStart);
    if (attributesEnd === -1) return;
    const bodyEnd = lower.indexOf('</script', attributesEnd);
    if (bodyEnd === -1) return;

    yield {
      attributes: html.slice(attributesStart, attributesEnd),
      body: html.slice(attributesEnd + 1, bodyEnd),
    };
    pos = bodyEnd + '</script'.length;
  }
}

/** Index of the `>` that closes a tag, ignoring the ones in quoted attributes. */
function findTagEnd(html: string, start: number): number {
  let quote = '';
  for (let i = start; i < html.length; i++) {
    const char = html[i];
    if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '>') {
      return i;
    }
  }
  return -1;
}

function isPaperwallScript(attributes: string): boolean {
  const src = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attributes);
  return (src?.[1] ?? src?.[2] ?? '').toLowerCase().includes('paperwall');
}

/**
 * Extract a data-* attribute value from a tag string.
 */
function extractDataAttr(tag: string, name: string): string | undefined {
  // Try single-quoted attribute first (allows double quotes inside, e.g. JSON)
  const singleQuoteRegex = new RegExp(`data-${name}\\s*=\\s*'([^']+)'`, 'i');
  const singleMatch = singleQuoteRegex.exec(tag);
  if (singleMatch?.[1]) return singleMatch[1];

  // Try double-quoted attribute (allows single quotes inside)
  const doubleQuoteRegex = new RegExp(`data-${name}\\s*=\\s*"([^"]+)"`, 'i');
  const doubleMatch = doubleQuoteRegex.exec(tag);
  return doubleMatch?.[1];
}

/**
 * Parse SDK payment config from a `<script src="...paperwall..." data-*>` tag.
 *
 * @param html - Raw HTML content
 * @returns Parsed and validated MetaTagPayload, or null if no valid tag found
 */
export function parseScriptTag(html: string): MetaTagPayload | null {
  for (const { attributes: tag } of scriptElements(html)) {
    if (!isPaperwallScript(tag)) continue;

    const facilitatorUrl = extractDataAttr(tag, 'facilitator-url');
    const payTo = extractDataAttr(tag, 'pay-to');
    const price = extractDataAttr(tag, 'price');
    const network = extractDataAttr(tag, 'network');
    const dataAccepts = extractDataAttr(tag, 'accepts');

    // Mode B: multi-network via data-accepts attribute
    if (!network && dataAccepts && facilitatorUrl) {
      let parsedAccepts: unknown;
      try {
        parsedAccepts = JSON.parse(dataAccepts);
      } catch {
        continue;
      }
      if (!Array.isArray(parsedAccepts) || parsedAccepts.length === 0) continue;

      const acceptEntries: RawAcceptEntry[] = [];
      for (const entry of parsedAccepts) {
        if (!isRecord(entry)) continue;
        const resolved = resolveAcceptEntry(entry, { price, payTo });
        if (resolved) acceptEntries.push(resolved);
      }

      const result = buildMultiNetworkPayload({
        facilitatorUrl,
        accepts: acceptEntries,
        mode: extractDataAttr(tag, 'mode'),
        paymentUrl: extractDataAttr(tag, 'payment-url'),
        siteKey: extractDataAttr(tag, 'site-key'),
        optimistic: extractDataAttr(tag, 'optimistic'),
      });

      if (result) return result;
      continue;
    }

    // Mode A: single-network via individual data-* attributes
    if (!facilitatorUrl || !payTo || !price || !network) continue;

    const result = buildPayload({
      facilitatorUrl,
      payTo,
      price,
      network,
      mode: extractDataAttr(tag, 'mode'),
      asset: extractDataAttr(tag, 'asset'),
      paymentUrl: extractDataAttr(tag, 'payment-url'),
      siteKey: extractDataAttr(tag, 'site-key'),
      optimistic: extractDataAttr(tag, 'optimistic'),
    });

    if (result) return result;
  }

  return null;
}

// -- Init Call Parser ---

/** Longest config read after `Paperwall.init(`, in characters. */
const MAX_INIT_CONFIG_LENGTH = 8192;

/** Calls examined per page, so a hostile page cannot keep the parser busy. */
const MAX_INIT_CALLS = 20;

/**
 * Parse SDK payment config from a `Paperwall.init({ ... })` call in HTML.
 *
 * Reads the object literal without running it: only properties written as
 * plain strings are understood. A payment property that is present but not a
 * plain string (a variable, for example) makes the config unusable, because
 * guessing it could pay the wrong amount or address.
 *
 * @param html - Raw HTML content
 * @returns Parsed and validated MetaTagPayload, or null if no valid call found
 */
export function parseInitCall(html: string): MetaTagPayload | null {
  const marker = 'Paperwall.init(';
  let calls = 0;

  for (const { body } of scriptElements(html)) {
    let idx = body.indexOf(marker);
    while (idx !== -1) {
      if (++calls > MAX_INIT_CALLS) return null;

      const start = idx + marker.length;
      const config = parseObjectLiteral(body.slice(start, start + MAX_INIT_CONFIG_LENGTH).trimStart());
      const result = config && buildFromInitConfig(config);
      if (result) return result;

      idx = body.indexOf(marker, start);
    }
  }

  return null;
}

function buildFromInitConfig(config: LiteralProps): MetaTagPayload | null {
  const facilitatorUrl = config['facilitatorUrl'];
  if (typeof facilitatorUrl !== 'string') return null;

  const { price, payTo, network, asset, accepts } = config;
  const shared = {
    facilitatorUrl,
    mode: readString(config['mode']),
    paymentUrl: readString(config['paymentUrl']),
    siteKey: readString(config['siteKey']),
    optimistic: readString(config['optimistic']),
  };

  // Mode A: single-network with individual properties
  if (network !== undefined) {
    if (typeof payTo !== 'string' || typeof price !== 'string' || typeof network !== 'string') return null;
    if (asset !== undefined && typeof asset !== 'string') return null;
    return buildPayload({ ...shared, payTo, price, network, asset });
  }

  // Mode B: multi-network with accepts array
  if (!Array.isArray(accepts)) return null;
  const entries: RawAcceptEntry[] = [];
  for (const item of accepts) {
    const entry = typeof item === 'string' ? parseObjectLiteral(item) : null;
    const resolved = entry && resolveAcceptEntry(entry, { price, payTo });
    if (resolved) entries.push(resolved);
  }
  return buildMultiNetworkPayload({ ...shared, accepts: entries });
}

// -- Object Literal Reader ---

/** Marks a property that exists but is not a plain string, boolean or array. */
const UNREADABLE = Symbol('unreadable');

/** Array items keep their source text, to be read when needed. */
type LiteralProps = Readonly<Record<string, string | readonly string[] | typeof UNREADABLE | undefined>>;

const CLOSING: Readonly<Record<string, string>> = { '{': '}', '[': ']', '(': ')' };

/**
 * Read the top-level properties of the JS object literal at the start of
 * `text`. Returns null when `text` does not start with an object literal or
 * the literal does not end inside it.
 */
function parseObjectLiteral(text: string): LiteralProps | null {
  const parts = splitLiteral(text, '{');
  if (!parts) return null;

  const props: Record<string, string | readonly string[] | typeof UNREADABLE> = Object.create(null);
  for (const part of parts) {
    // Methods, shorthand properties and spreads have no `key:` and are skipped
    const match = /^(?:([\w$]+)|'([^']*)'|"([^"]*)")\s*:([\s\S]*)$/.exec(part);
    const key = match?.[1] ?? match?.[2] ?? match?.[3];
    if (!match || key === undefined) continue;
    props[key] = parseLiteralValue((match[4] ?? '').trim());
  }
  return props;
}

function parseLiteralValue(source: string): string | readonly string[] | typeof UNREADABLE {
  if (source === 'true' || source === 'false') return source;
  if (source.startsWith('[')) return splitLiteral(source, '[') ?? UNREADABLE;
  const match = /^(?:'([^'\\]*)'|"([^"\\]*)")$/.exec(source);
  return match?.[1] ?? match?.[2] ?? UNREADABLE;
}

/**
 * Split the array or object literal at the start of `text` into its items,
 * at the commas that belong to it. Quotes, comments and nested brackets are
 * skipped over, and comments are left out of the result.
 */
function splitLiteral(text: string, open: '{' | '['): string[] | null {
  if (text[0] !== open) return null;

  const items: string[] = [];
  const closers: string[] = [];
  let current = '';

  for (let i = 1; i < text.length; i++) {
    const char = text[i] ?? '';

    if (char === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
      const line = text[i + 1] === '/';
      const end = text.indexOf(line ? '\n' : '*/', i + 2);
      if (end === -1) return null;
      i = line ? end : end + 1;
      current += ' ';
      continue;
    }

    if (char === "'" || char === '"' || char === '`') {
      let end = i + 1;
      while (end < text.length && text[end] !== char) end += text[end] === '\\' ? 2 : 1;
      if (end >= text.length) return null;
      current += text.slice(i, end + 1);
      i = end;
      continue;
    }

    if (closers.length === 0 && (char === ',' || char === CLOSING[open])) {
      if (current.trim()) items.push(current.trim());
      current = '';
      if (char !== ',') return items;
      continue;
    }

    const closer = CLOSING[char];
    if (closer) closers.push(closer);
    else if (char === closers.at(-1)) closers.pop();
    current += char;
  }

  return null;
}

// -- Shared Helpers ---

interface RawPaymentConfig {
  readonly facilitatorUrl: string;
  readonly payTo: string;
  readonly price: string;
  readonly network: string;
  readonly mode?: string;
  readonly asset?: string;
  readonly paymentUrl?: string;
  readonly siteKey?: string;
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
}

interface RawMultiNetworkConfig {
  readonly facilitatorUrl: string;
  readonly accepts: readonly RawAcceptEntry[];
  readonly mode?: string;
  readonly paymentUrl?: string;
  readonly siteKey?: string;
  readonly optimistic?: string;
}

/**
 * Complete an accepts entry with the top-level price and payTo, the same way
 * the publisher SDK does: one price for every network, and the entry's own
 * payTo when it has one.
 *
 * Only a missing value is inherited. Returns null when a value is present but
 * not a string, or when no payTo is left: filling it in could pay an address
 * the publisher did not choose for that network.
 */
function resolveAcceptEntry(
  entry: Readonly<Record<string, unknown>>,
  defaults: AcceptDefaults,
): RawAcceptEntry | null {
  const { scheme, network, asset } = entry;
  const amount = defaults.price !== undefined ? defaults.price : entry['amount'];
  const payTo = entry['payTo'] !== undefined ? entry['payTo'] : defaults.payTo;

  if (typeof network !== 'string' || typeof amount !== 'string' || typeof payTo !== 'string') return null;
  if (!isOptionalString(scheme) || !isOptionalString(asset)) return null;
  return { scheme, network, amount, asset, payTo };
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string';
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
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

  // Validate payTo is an Ethereum address
  if (!isEthAddress(config.payTo)) return null;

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
    ...(config.siteKey ? { siteKey: config.siteKey } : {}),
    ...(config.paymentUrl ? { paymentUrl: config.paymentUrl } : {}),
    accepts: [
      {
        scheme: 'exact',
        network: config.network,
        amount: config.price,
        ...(asset !== undefined ? { asset } : {}),
        payTo: config.payTo,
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
    ...(config.siteKey ? { siteKey: config.siteKey } : {}),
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
