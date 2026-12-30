import { describe, it, expect } from 'vitest';
import { flushPendingSettlements } from './payment-engine.js';
import { usePublisherKeyBackend, json, PAGE_URL, SKALE, WALLET_A } from './__tests__/helpers/publisher-key-backend.js';

const NEUTRAL_MESSAGE = 'The payment could not be completed. You were not charged.';

describe('fetchWithPayment with a publisher key: refusals', () => {
  const { backend, requests, signed, stderr, pay, history } = usePublisherKeyBackend();

  const REFUSED = [400, 401, 402, 403, 404, 422, 429, 503];

  it.each(REFUSED)('answers a %i from /settle with the neutral message', async (status) => {
    backend.settle = () => json({ error: 'amount_below_minimum', message: 'Too low' }, status);

    expect(await pay()).toEqual({ ok: false, error: 'payment_not_accepted', message: NEUTRAL_MESSAGE, url: PAGE_URL });
    expect(stderr()).toContain(`HTTP ${status}: amount_below_minimum: Too low`);
    expect(history()).toEqual([]);
  });

  it.each(REFUSED)('answers a %i from /supported with the neutral message', async (status) => {
    backend.supported = () => json({ error: 'refused' }, status);

    expect(await pay()).toEqual({ ok: false, error: 'payment_not_accepted', message: NEUTRAL_MESSAGE, url: PAGE_URL });
    expect(stderr()).toContain(`HTTP ${status}: refused`);
    expect(signed).toEqual([]);
  });

  it('treats a refusal without a readable body the same way', async () => {
    backend.settle = () => new Response('Forbidden', { status: 403 });
    expect(await pay()).toMatchObject({ error: 'payment_not_accepted', message: NEUTRAL_MESSAGE });
  });

  it('answers a refusal from /supported in server mode the same way', async () => {
    backend.mode = 'server';
    backend.offers = [{ network: SKALE, payTo: WALLET_A }];
    backend.supported = () => json({ error: 'refused' }, 403);
    expect(await pay()).toMatchObject({ error: 'payment_not_accepted', message: NEUTRAL_MESSAGE });
    expect(signed).toEqual([]);
  });

  it.each([
    ['a 500', () => json({}, 500), 'HTTP 500'],
    ['a 502', () => json({}, 502), 'HTTP 502'],
    ['a body that is not JSON', () => new Response('<html>'), 'invalid response'],
    ['a body without kinds', () => json({ kinds: null }), 'invalid response'],
  ])('answers %s from /supported with a facilitator error', async (_name, supported, text) => {
    backend.supported = supported;
    expect(await pay()).toMatchObject({
      error: 'facilitator_error',
      message: `Facilitator error: Facilitator /supported failed: ${text}`,
    });
    expect(signed).toEqual([]);
  });

  it.each(['', null, '0x12'])('does not take a page with a payTo of %j for a free one', async (payTo) => {
    backend.offers = [{ network: SKALE, payTo }];
    expect(await pay()).toMatchObject({ ok: false, error: 'invalid_meta_tag' });
    expect(requests).toEqual([]);
  });

  it('refuses a page with a secret key, and never sends or logs the key', async () => {
    backend.publisherKey = ' kbr_live_abc123';
    backend.offers = [{ network: SKALE, payTo: WALLET_A }];

    const result = await pay();
    expect(result).toMatchObject({ ok: false, error: 'invalid_meta_tag' });
    expect(requests).toEqual([]);
    expect(JSON.stringify(result) + stderr()).not.toContain('abc123');
  });

  it('keeps the facilitator error for /supported without a key', async () => {
    backend.publisherKey = undefined;
    backend.offers = [{ network: SKALE, payTo: WALLET_A }];
    backend.supported = () => json({}, 429);
    expect(await pay()).toMatchObject({ error: 'facilitator_error' });
  });

  it.each([
    ['a status that may come after the broadcast', () => json({}, 500), 'HTTP 500'],
    ['a conflict', () => json({ error: 'settlement_pending' }, 409), 'HTTP 409'],
    ['a refused status that says the payment is pending', () => json({ errorReason: 'settlement_pending' }, 503), 'HTTP 503'],
    ['the same in the error field', () => json({ error: 'settlement_pending' }, 503), 'HTTP 503'],
    ['a refused status that names a transaction', () => json({ transaction: '0xabc' }, 400), 'HTTP 400'],
  ])('does not say that nothing was charged for %s', async (_name, settle, text) => {
    backend.settle = settle;
    expect(await pay()).toMatchObject({
      error: 'settle_failed',
      message: `Payment settlement failed: Facilitator /settle failed: ${text}`,
    });
  });

  it('records an optimistic refusal as failed', async () => {
    backend.settle = () => json({ error: 'publisher_key_recipient_mismatch' }, 403);

    expect(await pay({ optimistic: true })).toMatchObject({ ok: true, payment: { status: 'pending' } });
    await flushPendingSettlements();

    expect(history()).toMatchObject([{ status: 'failed', txHash: '', error: NEUTRAL_MESSAGE }]);
    expect(stderr()).toContain('HTTP 403: publisher_key_recipient_mismatch');
  });
});
