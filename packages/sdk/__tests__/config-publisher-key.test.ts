import { describe, it, expect } from 'vitest';
import { parseConfig } from '../src/config';
import { PaperwallError } from '../src/types';
import type { AcceptEntry } from '../src/types';

const VALID_CONFIG = {
  facilitatorUrl: 'https://gateway.kobaru.io',
  payTo: '0xAbCdEf0123456789AbCdEf0123456789AbCdEf01',
  price: '10000',
  network: 'eip155:324705682',
};

const PUBLISHER_KEY = 'kbr_pub_0123456789ABCDEFGHIJabcdefghij01';
const SECRET_KEYS = [
  'kbr_live_s3cr3tvalue',
  'kbr_test_s3cr3tvalue',
  ' kbr_live_s3cr3tvalue',
  'KBR_LIVE_s3cr3tvalue',
  '\u200Bkbr_live_s3cr3tvalue',
  'kbr_\u200Blive_s3cr3tvalue',
  '"kbr_live_s3cr3tvalue"',
  'Bearer kbr_test_s3cr3tvalue',
];
const SECRET_KEY_MESSAGE =
  'This is a secret API key. Never put it in a page. Use your publisher key (kbr_pub_…).';

function catchError(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    return error as Error;
  }
  throw new Error('Expected an error');
}

describe('parseConfig with a publisher key', () => {
  const { payTo: _payTo, ...WITHOUT_WALLET } = VALID_CONFIG;

  it('makes payTo optional in client mode', () => {
    const config = parseConfig({ ...WITHOUT_WALLET, publisherKey: PUBLISHER_KEY });
    expect(config.payTo).toBeUndefined();
    expect(config.publisherKey).toBe(PUBLISHER_KEY);
    expect(config.mode).toBe('client');
  });

  it('treats an empty payTo as no payTo', () => {
    expect(parseConfig({ ...WITHOUT_WALLET, payTo: '', publisherKey: PUBLISHER_KEY }).payTo).toBeUndefined();
  });

  it('keeps payTo when both are given', () => {
    expect(parseConfig({ ...VALID_CONFIG, publisherKey: PUBLISHER_KEY }).payTo).toBe(VALID_CONFIG.payTo);
  });

  it.each(['0xBAD', ' ', 'kobaru.eth'])('refuses the invalid payTo "%s"', (payTo) => {
    expect(() => parseConfig({ ...WITHOUT_WALLET, payTo, publisherKey: PUBLISHER_KEY })).toThrow(/Invalid payTo/);
  });

  it('still requires payTo in server mode', () => {
    expect(() => parseConfig({
      ...WITHOUT_WALLET,
      publisherKey: PUBLISHER_KEY,
      mode: 'server',
      paymentUrl: 'https://example.com/pay',
    })).toThrow('Missing required field: payTo');
  });

  it.each(['', '   '])('still requires payTo when the publisher key is blank ("%s")', (publisherKey) => {
    expect(() => parseConfig({ ...WITHOUT_WALLET, publisherKey })).toThrow('Missing required field: payTo');
  });

  it.each([null, false, 0])('treats the publisherKey %s from plain JavaScript as absent', (value) => {
    const publisherKey = value as unknown as string;
    expect(parseConfig({ ...VALID_CONFIG, publisherKey }).publisherKey).toBeUndefined();
    expect(() => parseConfig({ ...WITHOUT_WALLET, publisherKey })).toThrow('Missing required field: payTo');
  });

  it.each([123, true, {}])('refuses the non-string publisherKey %s', (value) => {
    const error = catchError(() => parseConfig({ ...VALID_CONFIG, publisherKey: value as unknown as string }));
    expect(error).toBeInstanceOf(PaperwallError);
    expect(error.message).toBe('Invalid publisherKey: must be a string');
  });

  it('trims the publisher key', () => {
    expect(parseConfig({ ...WITHOUT_WALLET, publisherKey: ` ${PUBLISHER_KEY}\n` }).publisherKey).toBe(PUBLISHER_KEY);
  });

  it('allows accepts[] entries with and without their own payTo', () => {
    const { network: _network, ...base } = WITHOUT_WALLET;
    const accepts: AcceptEntry[] = [
      { network: 'eip155:8453' },
      { network: 'eip155:1', payTo: '0x3333333333333333333333333333333333333333' },
    ];
    const config = parseConfig({ ...base, publisherKey: PUBLISHER_KEY, accepts });
    expect(config.payTo).toBeUndefined();
    expect(config.accepts).toEqual(accepts);
  });

  it.each(['', '0xBAD'])('refuses an accepts[] entry with the invalid payTo "%s"', (payTo) => {
    const { network: _network, ...base } = WITHOUT_WALLET;
    expect(() => parseConfig({
      ...base,
      publisherKey: PUBLISHER_KEY,
      accepts: [{ network: 'eip155:8453', payTo }],
    })).toThrow(/Invalid accepts entry: payTo/);
  });

  it.each(SECRET_KEYS)('refuses the secret key "%s" without repeating it', (publisherKey) => {
    const error = catchError(() => parseConfig({ ...VALID_CONFIG, publisherKey }));
    expect(error).toBeInstanceOf(PaperwallError);
    expect(error.message).toBe(SECRET_KEY_MESSAGE);
  });
});

describe('parseConfig with the deprecated siteKey', () => {
  const { payTo: _payTo, ...WITHOUT_WALLET } = VALID_CONFIG;
  const OTHER_KEY = 'kbr_pub_zyxwvutsrqZYXWVUTSRQ9876543210zz';

  it('is read as publisherKey and left out of the parsed config', () => {
    const config = parseConfig({ ...WITHOUT_WALLET, siteKey: ` ${PUBLISHER_KEY}\n` });
    expect(config.publisherKey).toBe(PUBLISHER_KEY);
    expect(config).not.toHaveProperty('siteKey');
  });

  it('loses to publisherKey when both are given', () => {
    const config = parseConfig({ ...VALID_CONFIG, publisherKey: PUBLISHER_KEY, siteKey: OTHER_KEY });
    expect(config.publisherKey).toBe(PUBLISHER_KEY);
  });

  it.each(['', '   '])('wins over a blank publisherKey ("%s")', (publisherKey) => {
    const config = parseConfig({ ...WITHOUT_WALLET, publisherKey, siteKey: PUBLISHER_KEY });
    expect(config.publisherKey).toBe(PUBLISHER_KEY);
  });

  it('is refused when it is not a string, even next to a valid publisherKey', () => {
    const siteKey = 123 as unknown as string;
    expect(() => parseConfig({ ...VALID_CONFIG, publisherKey: PUBLISHER_KEY, siteKey }))
      .toThrow('Invalid siteKey: must be a string');
  });

  it.each([
    { siteKey: SECRET_KEYS[0] },
    { publisherKey: PUBLISHER_KEY, siteKey: SECRET_KEYS[0] },
    { publisherKey: SECRET_KEYS[0], siteKey: PUBLISHER_KEY },
  ])('refuses a secret key in either name: %o', (keys) => {
    const error = catchError(() => parseConfig({ ...VALID_CONFIG, ...keys }));
    expect(error).toBeInstanceOf(PaperwallError);
    expect(error.message).toBe(SECRET_KEY_MESSAGE);
  });
});
