// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { emitSignal, removeSignal } from '../src/signal';
import type { PaperwallConfig, PaymentRequiredSignal } from '../src/types';

const VALID_CONFIG: PaperwallConfig = {
  facilitatorUrl: 'https://gateway.kobaru.io',
  payTo: '0xAbCdEf0123456789AbCdEf0123456789AbCdEf01',
  price: '10000',
  network: 'eip155:324705682',
  mode: 'client',
};

function getMetaTag(): HTMLMetaElement | null {
  return document.querySelector('meta[name="x402-payment-required"]');
}

function decodeMetaContent(meta: HTMLMetaElement): PaymentRequiredSignal {
  const json = atob(meta.content);
  return JSON.parse(json);
}

describe('emitSignal', () => {
  afterEach(() => {
    removeSignal();
  });

  it('inserts <meta name="x402-payment-required"> into head', () => {
    emitSignal(VALID_CONFIG);
    const meta = getMetaTag();
    expect(meta).not.toBeNull();
    expect(meta!.name).toBe('x402-payment-required');
    expect(document.head.contains(meta)).toBe(true);
  });

  it('meta content is base64-encoded valid JSON matching PaymentRequiredSignal', () => {
    emitSignal(VALID_CONFIG);
    const meta = getMetaTag()!;
    const signal = decodeMetaContent(meta);

    expect(signal.x402Version).toBe(2);
    expect(signal.accepts).toHaveLength(1);
    expect(signal.accepts[0].scheme).toBe('exact');
    expect(signal.accepts[0].payTo).toBe(VALID_CONFIG.payTo);
    expect(signal.accepts[0].amount).toBe(VALID_CONFIG.price);
    expect(signal.accepts[0].network).toBe(VALID_CONFIG.network);
    // Asset is omitted when not provided in config (no hardcoded fallback)
    expect(signal.accepts[0].asset).toBeUndefined();
  });

  it('resource.url matches window.location.href', () => {
    emitSignal(VALID_CONFIG);
    const meta = getMetaTag()!;
    const signal = decodeMetaContent(meta);
    expect(signal.resource.url).toBe(window.location.href);
  });

  it('sets data-facilitator-url attribute correctly', () => {
    emitSignal(VALID_CONFIG);
    const meta = getMetaTag()!;
    expect(meta.getAttribute('data-facilitator-url')).toBe(VALID_CONFIG.facilitatorUrl);
  });

  it('sets data-mode attribute correctly', () => {
    emitSignal(VALID_CONFIG);
    const meta = getMetaTag()!;
    expect(meta.getAttribute('data-mode')).toBe('client');
  });

  it('sets both key attributes and keeps payTo when both are present', () => {
    emitSignal({ ...VALID_CONFIG, publisherKey: 'kbr_pub_0123456789ABCDEFGHIJabcdefghij01' });
    const meta = getMetaTag()!;
    expect(meta.getAttribute('data-publisher-key')).toBe('kbr_pub_0123456789ABCDEFGHIJabcdefghij01');
    expect(meta.getAttribute('data-site-key')).toBe('kbr_pub_0123456789ABCDEFGHIJabcdefghij01');
    expect(decodeMetaContent(meta).accepts[0].payTo).toBe(VALID_CONFIG.payTo);
  });

  it('does not set the key attributes when publisherKey is absent', () => {
    emitSignal(VALID_CONFIG);
    const meta = getMetaTag()!;
    expect(meta.hasAttribute('data-publisher-key')).toBe(false);
    expect(meta.hasAttribute('data-site-key')).toBe(false);
  });

  it('should emit data-optimistic="true" by default', () => {
    emitSignal(VALID_CONFIG);
    const meta = getMetaTag()!;
    expect(meta.getAttribute('data-optimistic')).toBe('true');
  });

  it('should emit data-optimistic="false" when publisher opts out', () => {
    emitSignal({ ...VALID_CONFIG, optimistic: false });
    const meta = getMetaTag()!;
    expect(meta.getAttribute('data-optimistic')).toBe('false');
  });

  it('should emit data-optimistic="true" when explicitly set', () => {
    emitSignal({ ...VALID_CONFIG, optimistic: true });
    const meta = getMetaTag()!;
    expect(meta.getAttribute('data-optimistic')).toBe('true');
  });

  it('sets data-request-id only when a request ID is given', () => {
    emitSignal(VALID_CONFIG, 'req-1');
    expect(getMetaTag()!.getAttribute('data-request-id')).toBe('req-1');

    emitSignal(VALID_CONFIG);
    expect(getMetaTag()!.hasAttribute('data-request-id')).toBe(false);
  });

  it('calling emitSignal() twice replaces (not duplicates) the meta tag', () => {
    emitSignal(VALID_CONFIG);
    emitSignal({ ...VALID_CONFIG, price: '20000' });

    const metas = document.querySelectorAll('meta[name="x402-payment-required"]');
    expect(metas.length).toBe(1);

    const signal = decodeMetaContent(metas[0] as HTMLMetaElement);
    expect(signal.accepts[0].amount).toBe('20000');
  });

  describe('single-network asset handling', () => {
    it('omits asset field when config.asset is not set', () => {
      emitSignal(VALID_CONFIG);
      const meta = getMetaTag()!;
      const signal = decodeMetaContent(meta);
      expect(signal.accepts[0].asset).toBeUndefined();
      expect('asset' in signal.accepts[0]).toBe(false);
    });

    it('includes asset when config.asset is set', () => {
      const configWithAsset: PaperwallConfig = {
        ...VALID_CONFIG,
        asset: '0x1111111111111111111111111111111111111111',
      };
      emitSignal(configWithAsset);
      const meta = getMetaTag()!;
      const signal = decodeMetaContent(meta);
      expect(signal.accepts[0].asset).toBe('0x1111111111111111111111111111111111111111');
    });
  });

  describe('multi-network signal emission', () => {
    const MULTI_CONFIG: PaperwallConfig = {
      facilitatorUrl: 'https://gateway.kobaru.io',
      payTo: '0xAbCdEf0123456789AbCdEf0123456789AbCdEf01',
      price: '10000',
      mode: 'client',
      accepts: [
        { network: 'eip155:8453' },
        {
          network: 'eip155:324705682',
          asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD',
        },
        {
          network: 'eip155:1',
          payTo: '0x3333333333333333333333333333333333333333',
        },
      ],
    };

    it('emits one entry per accepts[] entry', () => {
      emitSignal(MULTI_CONFIG);
      const meta = getMetaTag()!;
      const signal = decodeMetaContent(meta);
      expect(signal.accepts).toHaveLength(3);
      expect(signal.accepts[0].network).toBe('eip155:8453');
      expect(signal.accepts[1].network).toBe('eip155:324705682');
      expect(signal.accepts[2].network).toBe('eip155:1');
    });

    it('all entries use the same amount from config.price', () => {
      emitSignal(MULTI_CONFIG);
      const meta = getMetaTag()!;
      const signal = decodeMetaContent(meta);
      for (const entry of signal.accepts) {
        expect(entry.amount).toBe('10000');
      }
    });

    it('entry without asset has no asset field in signal', () => {
      emitSignal(MULTI_CONFIG);
      const meta = getMetaTag()!;
      const signal = decodeMetaContent(meta);
      expect('asset' in signal.accepts[0]).toBe(false);
    });

    it('entry with asset includes it in signal', () => {
      emitSignal(MULTI_CONFIG);
      const meta = getMetaTag()!;
      const signal = decodeMetaContent(meta);
      expect(signal.accepts[1].asset).toBe('0x2e08028E3C4c2356572E096d8EF835cD5C6030bD');
    });

    it('entry without payTo falls back to the top-level payTo', () => {
      emitSignal(MULTI_CONFIG);
      const meta = getMetaTag()!;
      const signal = decodeMetaContent(meta);
      expect(signal.accepts[0].payTo).toBe(MULTI_CONFIG.payTo);
      expect(signal.accepts[1].payTo).toBe(MULTI_CONFIG.payTo);
    });

    it('entry with explicit payTo uses it in signal', () => {
      emitSignal(MULTI_CONFIG);
      const meta = getMetaTag()!;
      const signal = decodeMetaContent(meta);
      expect(signal.accepts[2].payTo).toBe('0x3333333333333333333333333333333333333333');
    });

    it('all entries have scheme "exact"', () => {
      emitSignal(MULTI_CONFIG);
      const meta = getMetaTag()!;
      const signal = decodeMetaContent(meta);
      for (const entry of signal.accepts) {
        expect(entry.scheme).toBe('exact');
      }
    });
  });
});

describe('emitSignal without payTo', () => {
  const PUBLISHER_KEY_CONFIG: PaperwallConfig = {
    facilitatorUrl: 'https://gateway.kobaru.io',
    price: '10000',
    mode: 'client',
    publisherKey: 'kbr_pub_0123456789ABCDEFGHIJabcdefghij01',
  };

  afterEach(() => {
    removeSignal();
  });

  it('leaves payTo out of a single-network signal', () => {
    emitSignal({ ...PUBLISHER_KEY_CONFIG, network: 'eip155:8453' });
    const meta = getMetaTag()!;
    expect(atob(meta.content)).not.toContain('payTo');
    expect(decodeMetaContent(meta).accepts).toEqual([
      { scheme: 'exact', network: 'eip155:8453', amount: '10000' },
    ]);
    expect(meta.getAttribute('data-publisher-key')).toBe(PUBLISHER_KEY_CONFIG.publisherKey);
  });

  it('keeps the payTo of an entry without lending it to the others', () => {
    const payTo = '0x3333333333333333333333333333333333333333';
    emitSignal({
      ...PUBLISHER_KEY_CONFIG,
      accepts: [{ network: 'eip155:1', payTo }, { network: 'eip155:8453' }],
    });
    expect(decodeMetaContent(getMetaTag()!).accepts).toEqual([
      { scheme: 'exact', network: 'eip155:1', amount: '10000', payTo },
      { scheme: 'exact', network: 'eip155:8453', amount: '10000' },
    ]);
  });
});

describe('removeSignal', () => {
  it('removes the meta tag', () => {
    emitSignal(VALID_CONFIG);
    expect(getMetaTag()).not.toBeNull();

    removeSignal();
    expect(getMetaTag()).toBeNull();
  });

  it('does not throw when no meta tag exists', () => {
    expect(() => removeSignal()).not.toThrow();
  });
});
