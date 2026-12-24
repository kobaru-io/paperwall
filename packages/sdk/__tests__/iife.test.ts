// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import * as PaperwallGlobal from '../src/iife';

// The IIFE bundle exposes this module's exports as `window.Paperwall`.

describe('script tag global', () => {
  afterEach(() => {
    document.querySelectorAll('meta[name="x402-payment-required"]').forEach((el) => el.remove());
  });

  it('exposes the documented Paperwall.init() and Paperwall.sendPing()', () => {
    const instance = PaperwallGlobal.init({
      facilitatorUrl: 'https://gateway.kobaru.io',
      payTo: '0xAbCdEf0123456789AbCdEf0123456789AbCdEf01',
      price: '10000',
      network: 'eip155:324705682',
    });

    expect(document.querySelector('meta[name="x402-payment-required"]')).not.toBeNull();
    expect(typeof PaperwallGlobal.sendPing).toBe('function');
    instance.destroy();
  });

  it('keeps Paperwall.Paperwall.init() working for pages that already use it', () => {
    expect(PaperwallGlobal.Paperwall.init).toBe(PaperwallGlobal.init);
  });
});
