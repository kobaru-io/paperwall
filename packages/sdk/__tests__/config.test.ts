// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { parseConfig, parseScriptTag } from '../src/config';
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

describe('parseConfig', () => {
  it('returns parsed config with all required fields', () => {
    const config = parseConfig(VALID_CONFIG);
    expect(config.facilitatorUrl).toBe('https://gateway.kobaru.io');
    expect(config.payTo).toBe('0xAbCdEf0123456789AbCdEf0123456789AbCdEf01');
    expect(config.price).toBe('10000');
    expect(config.network).toBe('eip155:324705682');
  });

  it('defaults mode to "client"', () => {
    const config = parseConfig(VALID_CONFIG);
    expect(config.mode).toBe('client');
  });

  it('throws PaperwallError when facilitatorUrl is missing', () => {
    const { facilitatorUrl, ...rest } = VALID_CONFIG;
    expect(() => parseConfig(rest)).toThrow(PaperwallError);
    expect(() => parseConfig(rest)).toThrow(/facilitatorUrl/);
  });

  it('throws PaperwallError when payTo is missing', () => {
    const { payTo, ...rest } = VALID_CONFIG;
    expect(() => parseConfig(rest)).toThrow(PaperwallError);
    expect(() => parseConfig(rest)).toThrow(/payTo/);
  });

  it('throws PaperwallError when price is missing', () => {
    const { price, ...rest } = VALID_CONFIG;
    expect(() => parseConfig(rest)).toThrow(PaperwallError);
    expect(() => parseConfig(rest)).toThrow(/price/);
  });

  it('throws PaperwallError when both network and accepts are missing', () => {
    const { network, ...rest } = VALID_CONFIG;
    expect(() => parseConfig(rest)).toThrow(PaperwallError);
    expect(() => parseConfig(rest)).toThrow(/network/);
  });

  it('throws PaperwallError for invalid URL', () => {
    expect(() => parseConfig({ ...VALID_CONFIG, facilitatorUrl: 'not-a-url' }))
      .toThrow(PaperwallError);
    expect(() => parseConfig({ ...VALID_CONFIG, facilitatorUrl: 'not-a-url' }))
      .toThrow(/facilitatorUrl/);
  });

  it('throws PaperwallError for invalid Ethereum address', () => {
    expect(() => parseConfig({ ...VALID_CONFIG, payTo: '0xINVALID' }))
      .toThrow(PaperwallError);
    expect(() => parseConfig({ ...VALID_CONFIG, payTo: '0xINVALID' }))
      .toThrow(/payTo/);
  });

  it('throws PaperwallError for invalid CAIP-2 network', () => {
    expect(() => parseConfig({ ...VALID_CONFIG, network: 'invalid-network' }))
      .toThrow(PaperwallError);
    expect(() => parseConfig({ ...VALID_CONFIG, network: 'invalid-network' }))
      .toThrow(/network/);
  });

  it('throws PaperwallError for decimal price (must be integer)', () => {
    expect(() => parseConfig({ ...VALID_CONFIG, price: '0.01' }))
      .toThrow(PaperwallError);
    expect(() => parseConfig({ ...VALID_CONFIG, price: '0.01' }))
      .toThrow(/integer/);
  });

  it('throws PaperwallError for negative price', () => {
    expect(() => parseConfig({ ...VALID_CONFIG, price: '-100' }))
      .toThrow(PaperwallError);
    expect(() => parseConfig({ ...VALID_CONFIG, price: '-100' }))
      .toThrow(/positive/);
  });

  it('accepts large integer prices', () => {
    const config = parseConfig({ ...VALID_CONFIG, price: '1000000000000' });
    expect(config.price).toBe('1000000000000');
  });

  it('throws PaperwallError when mode is "server" without paymentUrl', () => {
    expect(() => parseConfig({ ...VALID_CONFIG, mode: 'server' }))
      .toThrow(PaperwallError);
    expect(() => parseConfig({ ...VALID_CONFIG, mode: 'server' }))
      .toThrow(/paymentUrl/);
  });

  it('accepts mode "server" with valid paymentUrl', () => {
    const config = parseConfig({
      ...VALID_CONFIG,
      mode: 'server',
      paymentUrl: 'https://example.com/payment',
    });
    expect(config.mode).toBe('server');
    expect(config.paymentUrl).toBe('https://example.com/payment');
  });

  it('preserves optional asset when provided', () => {
    const config = parseConfig({ ...VALID_CONFIG, asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD' });
    expect(config.asset).toBe('0x2e08028E3C4c2356572E096d8EF835cD5C6030bD');
  });

  it('throws PaperwallError for invalid asset address', () => {
    expect(() => parseConfig({ ...VALID_CONFIG, asset: 'not-an-address' }))
      .toThrow(PaperwallError);
    expect(() => parseConfig({ ...VALID_CONFIG, asset: 'not-an-address' }))
      .toThrow(/asset/);
  });

  it('allows omitting asset (undefined)', () => {
    const config = parseConfig(VALID_CONFIG);
    expect(config.asset).toBeUndefined();
  });

  it('preserves optional publisherKey when provided', () => {
    const config = parseConfig({ ...VALID_CONFIG, publisherKey: 'my-publisher-key' });
    expect(config.publisherKey).toBe('my-publisher-key');
  });

  it('preserves optional callbacks when provided', () => {
    const onSuccess = () => {};
    const onError = () => {};
    const config = parseConfig({
      ...VALID_CONFIG,
      onPaymentSuccess: onSuccess,
      onPaymentError: onError,
    });
    expect(config.onPaymentSuccess).toBe(onSuccess);
    expect(config.onPaymentError).toBe(onError);
  });

  it('should pass through optimistic field', () => {
    const config = parseConfig({ ...VALID_CONFIG, optimistic: false });
    expect(config.optimistic).toBe(false);
  });

  it('should default optimistic to undefined when not provided', () => {
    const config = parseConfig(VALID_CONFIG);
    expect(config.optimistic).toBeUndefined();
  });

  it('should pass through onOptimisticAccess callback', () => {
    const cb = () => {};
    const config = parseConfig({ ...VALID_CONFIG, onOptimisticAccess: cb });
    expect(config.onOptimisticAccess).toBe(cb);
  });

  describe('publisher key', () => {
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

  describe('deprecated siteKey alias', () => {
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

  describe('multi-network (accepts[])', () => {
    const MULTI_CONFIG_BASE = {
      facilitatorUrl: 'https://gateway.kobaru.io',
      payTo: '0xAbCdEf0123456789AbCdEf0123456789AbCdEf01',
      price: '10000',
    };

    const VALID_ACCEPTS: AcceptEntry[] = [
      { network: 'eip155:8453' },
      { network: 'eip155:324705682', asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD' },
    ];

    it('accepts config with accepts[] instead of network', () => {
      const config = parseConfig({ ...MULTI_CONFIG_BASE, accepts: VALID_ACCEPTS });
      expect(config.accepts).toHaveLength(2);
      expect(config.accepts![0].network).toBe('eip155:8453');
      expect(config.accepts![1].network).toBe('eip155:324705682');
      expect(config.network).toBeUndefined();
    });

    it('throws when both network and accepts are provided', () => {
      expect(() => parseConfig({
        ...MULTI_CONFIG_BASE,
        network: 'eip155:1',
        accepts: VALID_ACCEPTS,
      })).toThrow(PaperwallError);
      expect(() => parseConfig({
        ...MULTI_CONFIG_BASE,
        network: 'eip155:1',
        accepts: VALID_ACCEPTS,
      })).toThrow(/mutually exclusive/);
    });

    it('throws when neither network nor accepts is provided', () => {
      expect(() => parseConfig(MULTI_CONFIG_BASE)).toThrow(PaperwallError);
      expect(() => parseConfig(MULTI_CONFIG_BASE)).toThrow(/network/);
    });

    it('throws when accepts is an empty array and network is absent', () => {
      expect(() => parseConfig({ ...MULTI_CONFIG_BASE, accepts: [] })).toThrow(PaperwallError);
      expect(() => parseConfig({ ...MULTI_CONFIG_BASE, accepts: [] })).toThrow(/network/);
    });

    it('throws for accepts entry with invalid CAIP-2 network', () => {
      expect(() => parseConfig({
        ...MULTI_CONFIG_BASE,
        accepts: [{ network: 'bad' }],
      })).toThrow(PaperwallError);
      expect(() => parseConfig({
        ...MULTI_CONFIG_BASE,
        accepts: [{ network: 'bad' }],
      })).toThrow(/CAIP-2/);
    });

    it('throws for accepts entry with invalid asset address', () => {
      expect(() => parseConfig({
        ...MULTI_CONFIG_BASE,
        accepts: [{ network: 'eip155:8453', asset: 'not-an-address' }],
      })).toThrow(PaperwallError);
      expect(() => parseConfig({
        ...MULTI_CONFIG_BASE,
        accepts: [{ network: 'eip155:8453', asset: 'not-an-address' }],
      })).toThrow(/asset/);
    });

    it('throws for accepts entry with invalid payTo address', () => {
      expect(() => parseConfig({
        ...MULTI_CONFIG_BASE,
        accepts: [{ network: 'eip155:8453', payTo: '0xBAD' }],
      })).toThrow(PaperwallError);
      expect(() => parseConfig({
        ...MULTI_CONFIG_BASE,
        accepts: [{ network: 'eip155:8453', payTo: '0xBAD' }],
      })).toThrow(/payTo/);
    });

    it('accepts entries with valid optional asset and payTo', () => {
      const accepts: AcceptEntry[] = [
        {
          network: 'eip155:8453',
          asset: '0x1111111111111111111111111111111111111111',
          payTo: '0x2222222222222222222222222222222222222222',
        },
      ];
      const config = parseConfig({ ...MULTI_CONFIG_BASE, accepts });
      expect(config.accepts![0].asset).toBe('0x1111111111111111111111111111111111111111');
      expect(config.accepts![0].payTo).toBe('0x2222222222222222222222222222222222222222');
    });

    it('preserves accepts in the returned config object', () => {
      const config = parseConfig({ ...MULTI_CONFIG_BASE, accepts: VALID_ACCEPTS });
      expect(config.accepts).toEqual(VALID_ACCEPTS);
    });
  });
});

describe('parseScriptTag', () => {
  let scriptElement: HTMLScriptElement;

  beforeEach(() => {
    scriptElement = document.createElement('script');
    scriptElement.setAttribute('data-facilitator-url', 'https://gateway.kobaru.io');
    scriptElement.setAttribute('data-pay-to', '0xAbCdEf0123456789AbCdEf0123456789AbCdEf01');
    scriptElement.setAttribute('data-price', '10000');
    scriptElement.setAttribute('data-network', 'eip155:324705682');
    document.head.appendChild(scriptElement);
  });

  afterEach(() => {
    scriptElement.remove();
  });

  it('returns null when no script tag with data attributes is found', () => {
    scriptElement.remove();
    const result = parseScriptTag(document.createElement('script'));
    expect(result).toBeNull();
  });

  it('parses config from script tag data attributes', () => {
    const config = parseScriptTag(scriptElement);
    expect(config).not.toBeNull();
    expect(config!.facilitatorUrl).toBe('https://gateway.kobaru.io');
    expect(config!.payTo).toBe('0xAbCdEf0123456789AbCdEf0123456789AbCdEf01');
    expect(config!.price).toBe('10000');
    expect(config!.network).toBe('eip155:324705682');
  });

  it('parses optional data-mode attribute', () => {
    scriptElement.setAttribute('data-mode', 'server');
    scriptElement.setAttribute('data-payment-url', 'https://example.com/pay');
    const config = parseScriptTag(scriptElement);
    expect(config).not.toBeNull();
    expect(config!.mode).toBe('server');
    expect(config!.paymentUrl).toBe('https://example.com/pay');
  });

  it('parses optional data-publisher-key attribute', () => {
    scriptElement.setAttribute('data-publisher-key', PUBLISHER_KEY);
    const config = parseScriptTag(scriptElement);
    expect(config).not.toBeNull();
    expect(config!.publisherKey).toBe(PUBLISHER_KEY);
  });

  it('parses a script tag with only a publisher key', () => {
    scriptElement.removeAttribute('data-pay-to');
    scriptElement.setAttribute('data-publisher-key', PUBLISHER_KEY);
    const config = parseScriptTag(scriptElement);
    expect(config!.publisherKey).toBe(PUBLISHER_KEY);
    expect(config!.payTo).toBeUndefined();
  });

  it('treats an empty data-pay-to as absent when there is a publisher key', () => {
    scriptElement.setAttribute('data-pay-to', '');
    scriptElement.setAttribute('data-publisher-key', PUBLISHER_KEY);
    expect(parseScriptTag(scriptElement)!.payTo).toBeUndefined();
  });

  it('refuses an invalid data-pay-to even with a publisher key', () => {
    scriptElement.setAttribute('data-pay-to', '0xBAD');
    scriptElement.setAttribute('data-publisher-key', PUBLISHER_KEY);
    expect(() => parseScriptTag(scriptElement)).toThrow(/Invalid payTo/);
  });

  it('returns null without data-pay-to and with an absent or blank data-publisher-key', () => {
    scriptElement.removeAttribute('data-pay-to');
    expect(parseScriptTag(scriptElement)).toBeNull();
    scriptElement.setAttribute('data-publisher-key', '');
    expect(parseScriptTag(scriptElement)).toBeNull();
    scriptElement.setAttribute('data-publisher-key', '  ');
    expect(parseScriptTag(scriptElement)).toBeNull();
  });

  it.each(['data-price', 'data-facilitator-url', 'data-network'])(
    'refuses a secret key even when %s is missing',
    (attribute) => {
      scriptElement.removeAttribute(attribute);
      scriptElement.setAttribute('data-publisher-key', SECRET_KEYS[0]);
      expect(() => parseScriptTag(scriptElement)).toThrow(SECRET_KEY_MESSAGE);
    },
  );

  it('requires data-pay-to in server mode even with a publisher key', () => {
    scriptElement.removeAttribute('data-pay-to');
    scriptElement.setAttribute('data-publisher-key', PUBLISHER_KEY);
    scriptElement.setAttribute('data-mode', 'server');
    scriptElement.setAttribute('data-payment-url', 'https://example.com/pay');
    expect(() => parseScriptTag(scriptElement)).toThrow('Missing required field: payTo');
  });

  it('reads the deprecated data-site-key attribute', () => {
    scriptElement.removeAttribute('data-pay-to');
    scriptElement.setAttribute('data-site-key', ` ${PUBLISHER_KEY} `);
    expect(parseScriptTag(scriptElement)!.publisherKey).toBe(PUBLISHER_KEY);
  });

  it('prefers data-publisher-key over data-site-key', () => {
    scriptElement.setAttribute('data-publisher-key', PUBLISHER_KEY);
    scriptElement.setAttribute('data-site-key', 'kbr_pub_other');
    expect(parseScriptTag(scriptElement)!.publisherKey).toBe(PUBLISHER_KEY);
  });

  it('falls back to data-site-key when data-publisher-key is blank', () => {
    scriptElement.setAttribute('data-publisher-key', '  ');
    scriptElement.setAttribute('data-site-key', PUBLISHER_KEY);
    expect(parseScriptTag(scriptElement)!.publisherKey).toBe(PUBLISHER_KEY);
  });

  it.each([
    [undefined, SECRET_KEYS[0]],
    [PUBLISHER_KEY, SECRET_KEYS[0]],
    [SECRET_KEYS[0], PUBLISHER_KEY],
  ])('refuses a secret key in data-publisher-key=%s / data-site-key=%s', (publisherKey, siteKey) => {
    if (publisherKey) scriptElement.setAttribute('data-publisher-key', publisherKey);
    scriptElement.setAttribute('data-site-key', siteKey!);
    expect(() => parseScriptTag(scriptElement)).toThrow(SECRET_KEY_MESSAGE);
  });

  it('parses optional data-asset attribute', () => {
    scriptElement.setAttribute('data-asset', '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD');
    const config = parseScriptTag(scriptElement);
    expect(config).not.toBeNull();
    expect(config!.asset).toBe('0x2e08028E3C4c2356572E096d8EF835cD5C6030bD');
  });

  it('parses data-accepts JSON array for multi-network', () => {
    scriptElement.removeAttribute('data-network');
    const accepts = JSON.stringify([
      { network: 'eip155:8453' },
      { network: 'eip155:324705682', asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD' },
    ]);
    scriptElement.setAttribute('data-accepts', accepts);
    const config = parseScriptTag(scriptElement);
    expect(config).not.toBeNull();
    expect(config!.accepts).toHaveLength(2);
    expect(config!.accepts![0].network).toBe('eip155:8453');
    expect(config!.accepts![1].asset).toBe('0x2e08028E3C4c2356572E096d8EF835cD5C6030bD');
  });

  it('returns null when both data-network and data-accepts are missing', () => {
    scriptElement.removeAttribute('data-network');
    const config = parseScriptTag(scriptElement);
    expect(config).toBeNull();
  });

  it('throws on malformed data-accepts JSON (empty array fails validation)', () => {
    scriptElement.removeAttribute('data-network');
    scriptElement.setAttribute('data-accepts', 'not-json');
    // Malformed JSON is parsed as empty array, which fails validation
    expect(() => parseScriptTag(scriptElement)).toThrow(PaperwallError);
  });

  it('still works with data-network single-network mode', () => {
    // data-network is already set in beforeEach
    const config = parseScriptTag(scriptElement);
    expect(config).not.toBeNull();
    expect(config!.network).toBe('eip155:324705682');
    expect(config!.accepts).toBeUndefined();
  });
});
