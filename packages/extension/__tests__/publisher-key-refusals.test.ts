import { beforeEach, describe, it, expect, vi } from 'vitest';
import {
  BASE,
  REFUSED,
  SKALE,
  WALLET_A,
  WALLET_B,
  announce,
  answers,
  callsTo,
  fetchMock,
  flush,
  history,
  json,
  kind,
  offer,
  pay,
  popup,
  session,
  setBalances,
  setUpPublisherKeyTests,
  signed,
  toPage,
  type Answer,
} from './helpers/publisher-key-setup.js';
import { clearBalanceCache } from '../src/background/balance.js';

describe('publisher key refusals', () => {
  setUpPublisherKeyTests();

  describe('refusals', () => {
    const refusals = (['/supported', '/verify', '/settle'] as const).flatMap((path) =>
      [401, 403, 429, 503].map((status) => [path, status] as const));

    it.each(refusals)('hides the reason when %s answers %i', async (path, status) => {
      answers[path] = () => json({ error: 'internal_reason', errorReason: 'internal_reason' }, status);
      await announce([offer(SKALE)]);

      expect(await pay()).toEqual({ success: false, error: REFUSED });
      await flush();

      expect(toPage()).toEqual([expect.objectContaining({ type: 'PAYMENT_COMPLETE', success: false, error: REFUSED })]);
      const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
      expect(logged).toMatch(/internal_reason|Unauthorized|rate limit/);
      const { privateKey } = await session.get('privateKey') as { privateKey: string };
      expect(logged).not.toContain(privateKey);
    });

    it('hides the reason of a failed verification', async () => {
      answers['/verify'] = () => json({ isValid: false, invalidReason: 'publisher_key_recipient_mismatch' });
      await announce([offer(SKALE)]);

      expect(await pay()).toEqual({ success: false, error: REFUSED });
      await flush();

      expect(toPage()).toEqual([expect.objectContaining({ type: 'PAYMENT_COMPLETE', error: REFUSED })]);
      expect(JSON.stringify(vi.mocked(console.error).mock.calls)).toContain('publisher_key_recipient_mismatch');
    });

    it('hides the reason in the history and the page after an optimistic unlock', async () => {
      answers['/settle'] = () => json({ success: false, errorReason: 'amount_below_minimum' }, 400);
      await announce([offer(SKALE)], { optimistic: 'true' });
      await pay();
      await vi.waitFor(() => expect(toPage().at(-1)).toMatchObject({ type: 'PAYMENT_SETTLE_FAILED', error: REFUSED }));

      expect(await history()).toEqual([expect.objectContaining({ status: 'failed', error: REFUSED })]);
    });
  });

  it('still explains an insufficient balance', async () => {
    setBalances({});
    await announce([offer(SKALE)]);

    expect(await pay()).toMatchObject({
      success: false,
      error: 'Insufficient balance: have $0.00 USDC, need $0.01 USDC',
      needed: '0.01',
      networkBalances: { [SKALE]: { formatted: '0.00' } },
    });
  });

  it.each(['true', 'false'])('still warns when the outcome is unknown (optimistic=%s)', async (optimistic) => {
    answers['/settle'] = () => json({}, 500);
    await announce([offer(SKALE)], { optimistic });
    await pay();

    await vi.waitFor(() => expect(toPage().at(-1)).toMatchObject({
      success: false,
      error: 'The payment service gave no clear answer. The payment may still go through, so check your balance before paying again.',
    }));
    expect((await history()).map((record) => record.status)).toEqual(['pending']);
  });

  it.each([
    ['/supported', 'null'], ['/supported', '{}'], ['/supported', '{"kinds":null}'], ['/supported', '{"kinds":[null]}'],
    ['/supported', 'not json'], ['/verify', 'null'], ['/verify', 'not json'],
  ] as const)('refuses when %s answers 200 with %s', async (path, body) => {
    answers[path] = () => new Response(body);
    for (const [pageId, payTo] of [['doc-1', undefined], ['doc-2', WALLET_A]]) {
      await announce([offer(SKALE, payTo)], { pageId });
      expect(await pay()).toEqual({ success: false, error: REFUSED });
    }
    expect(callsTo('/settle')).toHaveLength(0);
  });

  it('keeps the error text of an unsafe facilitator URL', async () => {
    await announce([offer(SKALE)], { facilitatorUrl: 'http://gateway.kobaru.io' });

    expect((await pay()).error).toBe('Facilitator URL must be HTTPS and cannot be a private IP address');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['true', 'false'])('does not promise that an earlier unknown payment was not charged (optimistic=%s)', async (optimistic) => {
    const error = 'This payment could not be completed. An earlier payment for this page may still go through.';
    answers['/settle'] = () => json({}, 500);
    await announce([offer(SKALE)], { optimistic });
    await pay();
    await vi.waitFor(async () => expect(await popup()).toMatchObject({ payment: 'unknown' }));
    await flush();

    answers['/settle'] = () => json({ errorReason: 'internal_reason' }, 400);
    const second = await pay();
    if (optimistic === 'false') expect(second).toEqual({ success: false, error });
    await vi.waitFor(() => expect(toPage().at(-1)).toMatchObject({ success: false, error }));
    await flush();

    if (optimistic === 'true') expect((await history())[0]).toMatchObject({ status: 'failed', error: REFUSED });
    expect(await popup()).toMatchObject({ payment: 'unknown' });
  });

  describe('insufficient funds reported by the facilitator', () => {
    const reports: Array<['/verify' | '/settle', Answer]> = [
      ['/verify', () => json({ isValid: false, invalidReason: 'insufficient_funds' })],
      ['/verify', () => json({ isValid: false, invalidReason: 'insufficient_funds' }, 402)],
      ['/settle', () => json({ success: false, errorReason: 'insufficient_funds' }, 400)],
      ['/verify', () => json({ isValid: false, invalidReason: 'invalid_exact_evm_insufficient_balance' })],
    ];

    it.each(reports)('shows the balance read again after %s', async (path, answer) => {
      await announce([offer(SKALE)]);
      vi.mocked(clearBalanceCache).mockImplementationOnce(() => setBalances({}));
      answers[path] = answer;

      expect(await pay()).toEqual({
        success: false,
        error: 'Insufficient balance: have $0.00 USDC, need $0.01 USDC',
        needed: '0.01',
        networkBalances: { [SKALE]: { network: SKALE, formatted: '0.00' } },
      });
      // The page learns nothing about the balance
      expect(toPage()).toEqual([expect.objectContaining({ error: REFUSED })]);
    });

    it.each([[1], [2]])('stays a refusal when only attempt %i of two reports them', async (attempt) => {
      answers['/supported'] = () => json({ kinds: [kind(SKALE, { payTo: WALLET_A }), kind(BASE, { payTo: WALLET_B })] });
      answers['/verify'] = () =>
        json({ isValid: false, invalidReason: callsTo('/verify').length === attempt ? 'insufficient_funds' : 'other' });
      await announce([offer(SKALE), offer(BASE)]);

      expect(await pay()).toEqual({ success: false, error: REFUSED });
      expect(signed()).toHaveLength(2);
    });

    it('leaves out a balance that looks sufficient', async () => {
      await announce([offer(SKALE)]);
      answers['/verify'] = reports[0]![1];

      expect(await pay()).toEqual({ success: false, error: 'Insufficient balance: need $0.01 USDC' });
    });

    it('explains it in the history after an optimistic unlock', async () => {
      answers['/settle'] = reports[2]![1];
      await announce([offer(SKALE)], { optimistic: 'true' });
      await pay();

      await vi.waitFor(async () => expect(await history()).toEqual([
        expect.objectContaining({ status: 'failed', error: 'Insufficient balance: need $0.01 USDC' }),
      ]));
    });
  });

  describe('insufficient funds after an earlier unknown payment', () => {
    const warning = 'An earlier payment for this page may still go through.';

    beforeEach(async () => {
      answers['/settle'] = () => json({}, 500);
      await announce([offer(SKALE)]);
      await pay();
      expect(await popup()).toMatchObject({ payment: 'unknown' });
    });

    it('keeps the warning when the local check finds them', async () => {
      const before = toPage();
      setBalances({});

      expect((await pay()).error).toBe(`Insufficient balance: have $0.00 USDC, need $0.01 USDC. ${warning}`);
      await flush();
      expect(toPage()).toEqual(before);
    });

    it('keeps the warning when the facilitator reports them', async () => {
      answers['/verify'] = () => json({ isValid: false, invalidReason: 'insufficient_funds' });

      expect((await pay()).error).toBe(`Insufficient balance: need $0.01 USDC. ${warning}`);
      await flush();
      expect(toPage().at(-1)).toMatchObject({ error: `This payment could not be completed. ${warning}` });
    });
  });

  it.each([
    ['true', 200], ['false', 200], ['true', 500], ['false', 500],
  ])('reads the balance again after a payment (optimistic=%s, /settle answers %i)', async (optimistic, status) => {
    if (status === 500) answers['/settle'] = () => json({}, status);
    await announce([offer(SKALE)], { optimistic });
    expect(clearBalanceCache).not.toHaveBeenCalled();
    await pay();

    await vi.waitFor(() => expect(clearBalanceCache).toHaveBeenCalledTimes(1));
  });

  it.each([401, 403, 429, 500].map((status) =>
    status === 500 ? [status, [SKALE], false] as const : [status, [SKALE, BASE], true] as const))(
    'after /verify answers %i, tries the networks %j',
    async (status, networks, success) => {
      answers['/supported'] = () => json({ kinds: [kind(SKALE, { payTo: WALLET_A }), kind(BASE, { payTo: WALLET_B })] });
      answers['/verify'] = () => (callsTo('/verify').length > 1 ? json({ isValid: true }) : json({}, status));
      await announce([offer(SKALE), offer(BASE)]);

      expect((await pay()).success).toBe(success);
      expect(signed().map((r) => r.network)).toEqual(networks);
    },
  );
});
