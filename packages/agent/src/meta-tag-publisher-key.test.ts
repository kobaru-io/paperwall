/**
 * The publisher key under its current name and under `siteKey`, the deprecated
 * one that pages with SDK 0.2.0 and 0.3.0 use.
 */

import { describe, it, expect } from 'vitest';
import { parseMetaTag, parseScriptTag, parseInitCall, type MetaTagPayload } from './meta-tag.js';

const PAY_TO = '0x1234567890abcdef1234567890abcdef12345678';
const FACILITATOR = 'https://gateway.kobaru.io';
const NEW_KEY = 'kbr_pub_new';
const OLD_KEY = 'kbr_pub_old';
const SECRET = 'kbr_live_abc123';

interface Keys {
  readonly publisherKey?: unknown;
  readonly siteKey?: unknown;
}

/** One page of each kind with the given keys. Without `payTo`, only a key makes it payable. */
const ENTRY_POINTS: ReadonlyArray<[string, (keys: Keys, payTo?: string) => MetaTagPayload | null]> = [
  ['meta tag', (keys, payTo) => {
    const payload = {
      x402Version: 2,
      mode: 'client',
      facilitatorUrl: FACILITATOR,
      ...keys,
      accepts: [{ scheme: 'exact', network: 'eip155:8453', amount: '10000', payTo }],
    };
    const content = Buffer.from(JSON.stringify(payload)).toString('base64');
    return parseMetaTag(`<meta name="x402-payment-required" content="${content}">`);
  }],
  ['script tag', (keys, payTo) => {
    const attributes = [
      ['data-publisher-key', keys.publisherKey],
      ['data-site-key', keys.siteKey],
      ['data-pay-to', payTo],
    ]
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => `${String(name)}="${String(value)}"`)
      .join(' ');
    return parseScriptTag(
      `<script src="paperwall.js" data-facilitator-url="${FACILITATOR}" data-price="10000" data-network="eip155:8453" ${attributes}></script>`,
    );
  }],
  ['init call', (keys, payTo) => {
    const config = { facilitatorUrl: FACILITATOR, price: '10000', network: 'eip155:8453', payTo, ...keys };
    return parseInitCall(`<script>Paperwall.init(${JSON.stringify(config)});</script>`);
  }],
];

describe.each(ENTRY_POINTS)('publisher key in a %s', (_name, parse) => {
  it.each<[string, Keys, string]>([
    ['only the deprecated name', { siteKey: OLD_KEY }, OLD_KEY],
    ['both names', { publisherKey: NEW_KEY, siteKey: OLD_KEY }, NEW_KEY],
    ['a blank publisherKey', { publisherKey: '  ', siteKey: ` ${OLD_KEY} ` }, OLD_KEY],
    ['an empty publisherKey', { publisherKey: '', siteKey: OLD_KEY }, OLD_KEY],
    ['a blank siteKey', { publisherKey: NEW_KEY, siteKey: '  ' }, NEW_KEY],
  ])('reads %s', (_case, keys, expected) => {
    const result = parse(keys);

    expect(result?.publisherKey).toBe(expected);
    expect(result).not.toHaveProperty('siteKey');
    expect(result?.accepts).toHaveLength(1);
  });

  it.each<[string, Keys]>([
    ['publisherKey, with a valid siteKey', { publisherKey: SECRET, siteKey: OLD_KEY }],
    ['siteKey, with a valid publisherKey', { publisherKey: NEW_KEY, siteKey: ` ${SECRET}` }],
    ['siteKey alone', { siteKey: SECRET }],
  ])('refuses a secret API key in %s', (_case, keys) => {
    const result = parse(keys, PAY_TO);

    expect(result?.accepts).toEqual([]);
    expect(result).not.toHaveProperty('publisherKey');
    expect(result).not.toHaveProperty('siteKey');
  });
});

describe('publisher key that is not a string', () => {
  const [, meta] = ENTRY_POINTS[0]!;

  it.each<[string, Keys]>([
    ['publisherKey', { publisherKey: 42, siteKey: OLD_KEY }],
    ['siteKey', { publisherKey: NEW_KEY, siteKey: null }],
  ])('rejects a meta tag with such a %s', (_case, keys) => {
    expect(meta(keys, PAY_TO)).toBeNull();
  });

  it('refuses a meta tag with a secret under the other name', () => {
    expect(meta({ publisherKey: 42, siteKey: SECRET }, PAY_TO)?.accepts).toEqual([]);
  });
});

describe('a publisherKey that is a variable in an init call', () => {
  const init = (rest: string): MetaTagPayload | null =>
    parseInitCall(
      `<script>Paperwall.init({ facilitatorUrl: '${FACILITATOR}', price: '10000', network: 'eip155:8453', publisherKey: KEY, ${rest} });</script>`,
    );

  it('is not replaced with siteKey, which may name another account', () => {
    expect(init(`siteKey: '${OLD_KEY}'`)).toBeNull();
    expect(init(`siteKey: '${OLD_KEY}', payTo: '${PAY_TO}'`)?.publisherKey).toBeUndefined();
  });

  it('still refuses a secret siteKey', () => {
    expect(init(`siteKey: '${SECRET}', payTo: '${PAY_TO}'`)?.accepts).toEqual([]);
  });
});

describe('an empty publisherKey in an init call', () => {
  const init = (keys: string, rest = ''): MetaTagPayload | null =>
    parseInitCall(
      `<script>Paperwall.init({ facilitatorUrl: '${FACILITATOR}', price: '10000', network: 'eip155:8453', publisherKey: ${keys}, ${rest} });</script>`,
    );

  it.each(['null', 'undefined', 'false'])('falls back to siteKey when it is %s, like the SDK', (empty) => {
    expect(init(empty, `siteKey: '${OLD_KEY}'`)?.publisherKey).toBe(OLD_KEY);
  });

  it('does not make a null payTo acceptable', () => {
    expect(init(`'${NEW_KEY}'`, 'payTo: null')).toBeNull();
  });
});
