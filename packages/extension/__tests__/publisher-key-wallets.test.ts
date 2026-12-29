import { describe, it, expect, vi } from 'vitest';
import {
  BASE,
  BASE_MAINNET,
  REFUSED,
  PUBLISHER_KEY,
  SKALE,
  SKALE_MAINNET,
  WALLET_A,
  WALLET_B,
  announce,
  answers,
  callsTo,
  fetchMock,
  history,
  json,
  kind,
  offer,
  pay,
  popup,
  send,
  session,
  setBalances,
  setUpPublisherKeyTests,
  signed,
  toPage,
} from './helpers/publisher-key-setup.js';

describe('publisher key wallets', () => {
  setUpPublisherKeyTests();

  describe('detection', () => {
    it('refuses a missing wallet without a publisher key', async () => {
      for (const publisherKey of [undefined, '', ' \n', 42]) {
        expect(await announce([offer(SKALE)], { publisherKey })).toEqual({ success: false, error: 'Invalid payment address' });
      }
    });

    it.each(['', 'not-an-address', null, 42])('refuses the invalid wallet %j even with a publisher key', async (payTo) => {
      expect(await announce([offer(SKALE), offer(BASE, payTo)])).toEqual({
        success: false,
        error: 'Invalid payment address',
      });
    });

    it('checks the balance of a page without a wallet, and does not contact the facilitator', async () => {
      for (const [raw, color] of [['1000000', '#6c5ce7'], ['0', '#fdcb6e']] as const) {
        setBalances({ [BASE]: raw });
        expect(await announce([offer(SKALE), offer(BASE)])).toEqual({ success: true });
        expect(chrome.action.setBadgeBackgroundColor).toHaveBeenLastCalledWith({ tabId: 1, color });
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each(['server', '', 42])('refuses a missing wallet in the mode %j', async (mode) => {
      expect(await announce([offer(SKALE)], { mode })).toEqual({ success: false, error: 'Invalid payment address' });
      expect(await announce([offer(SKALE, WALLET_A)], { mode })).toEqual({ success: true });
    });

    it('takes a page without a mode as client mode, and trims the publisher key', async () => {
      expect(await announce([offer(SKALE)], { mode: undefined, publisherKey: ` ${PUBLISHER_KEY}\n` })).toEqual({ success: true });
      expect((await pay()).success).toBe(true);
      expect(callsTo('/settle')[0]![1].headers).toMatchObject({ Authorization: `Bearer ${PUBLISHER_KEY}` });
    });

    it.each(['kbr_live_abc', ' "KBR_TEST_abc"', 'kbr_\u200blive_abc', 'kbr_ live_abc'])(
      'refuses the secret key %j without repeating or sending it',
      async (publisherKey) => {
        expect(await announce([offer(SKALE, WALLET_A)], { publisherKey })).toEqual({
          success: false,
          error: 'This page publishes a secret API key instead of a publisher key',
        });
        expect(await popup()).toMatchObject({ detected: false });
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );
  });

  describe('the network in the popup', () => {
    it.each([
      ['a testnet without one', [SKALE, SKALE_MAINNET], SKALE_MAINNET],
      ['a mainnet without one', [SKALE_MAINNET, BASE_MAINNET], BASE_MAINNET],
    ])('is the one with a wallet, not %s', async (_case, networks, withWallet) => {
      setBalances(Object.fromEntries(networks.map((network) => [network, '1000000'])));
      answers['/supported'] = () =>
        json({ kinds: networks.map((n) => kind(n, n === withWallet ? { payTo: WALLET_B } : {})) });
      await announce(networks.map((network) => offer(network)));

      expect(await popup()).toMatchObject({ network: withWallet, canAfford: true });
      expect((await pay()).success).toBe(true);
      expect(signed().map((r) => [r.network, r.payTo])).toEqual([[withWallet, WALLET_B]]);
    });

    it('is the one with a wallet even without balance', async () => {
      setBalances({ [SKALE]: '1000000' });
      answers['/supported'] = () => json({ kinds: [kind(SKALE), kind(BASE_MAINNET, { payTo: WALLET_B })] });
      await announce([offer(SKALE), offer(BASE_MAINNET)]);

      expect(await popup()).toMatchObject({ network: BASE_MAINNET, canAfford: false });
      expect((await pay()).error).toBe('Insufficient balance: have $0.00 USDC, need $0.01 USDC');
    });

    it('cannot be paid when the publisher key has no wallets left', async () => {
      answers['/supported'] = () => json({ kinds: [kind(SKALE)] });
      await announce([offer(SKALE)]);

      expect(await popup()).toMatchObject({ detected: true, canAfford: false });
      expect(await pay()).toEqual({ success: false, error: REFUSED });
    });

    it('stays the one with balance when the wallets cannot be read', async () => {
      answers['/supported'] = () => json({}, 500);
      await announce([offer(SKALE)]);

      expect(await popup()).toMatchObject({ network: SKALE, canAfford: true });
    });

    it('is shown after 5 seconds when the wallets never arrive', async () => {
      answers['/supported'] = () => new Promise((_resolve, reject) => {
        fetchMock.mock.lastCall![1].signal!.addEventListener('abort', () => reject(new Error('aborted')));
      });
      await announce([offer(SKALE)]);
      const shown = vi.fn();
      vi.useFakeTimers();
      try {
        void popup().then(shown);
        await vi.advanceTimersByTimeAsync(4_999);
        expect(shown).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(shown).toHaveBeenCalledWith(expect.objectContaining({ detected: true, network: SKALE }));
      } finally {
        vi.useRealTimers();
      }
    });

    it('is the one of the page, without contacting the facilitator, for the status only', async () => {
      setBalances({ [BASE]: '1000000' });
      await announce([offer(SKALE), offer(BASE)]);

      expect(await popup({ statusOnly: true })).toMatchObject({ detected: true, network: SKALE });
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('networks that Paperwall does not know', () => {
    const UNKNOWN = 'SKALE Testnet';

    it('are dropped, so the popup shows and approves a known one', async () => {
      setBalances({ [BASE_MAINNET]: '1000000' });
      answers['/supported'] = () => json({ kinds: [] });
      await announce([offer(UNKNOWN), offer(BASE_MAINNET)]);

      const { pageId, url, price, network } = await popup();
      expect(network).toBe(BASE_MAINNET);

      answers['/supported'] = () => json({ kinds: [kind(BASE_MAINNET, { payTo: WALLET_A })] });
      const approve = (approved: unknown) =>
        send({ type: 'SIGN_AND_PAY', tabId: 1, pageId, url, price, network: approved });
      expect((await approve(UNKNOWN)).error).toContain('This page changed');
      expect(signed()).toEqual([]);
      expect((await approve(network)).success).toBe(true);
      expect(signed().map((r) => r.network)).toEqual([BASE_MAINNET]);
    });

    it.each([
      ['unknown', UNKNOWN, BASE_MAINNET],
      ['known but not offered', SKALE, BASE_MAINNET],
      ['offered', SKALE_MAINNET, SKALE_MAINNET],
    ])('are never the network of the page (announced: %s)', async (_case, network, expected) => {
      await announce([offer(BASE_MAINNET), offer(SKALE_MAINNET)], { network });

      expect(await popup({ statusOnly: true })).toMatchObject({ network: expected });
    });

    it('leave a page with no other offer undetected', async () => {
      expect(await announce([offer(UNKNOWN), offer('eip155:1')])).toEqual({
        success: false,
        error: 'No supported payment option has the announced price',
      });
      expect(await popup()).toMatchObject({ detected: false });
    });
  });

  it('pays the wallet of the publisher key when the page has none', async () => {
    answers['/supported'] = () => json({ kinds: [kind(SKALE, { payTo: WALLET_A.toLowerCase() })] });
    await announce([offer(SKALE)]);

    expect(await pay()).toMatchObject({ success: true, receipt: { to: WALLET_A } });

    expect(signed()).toEqual([
      expect.objectContaining({ network: SKALE, payTo: WALLET_A, extra: { name: 'USD Coin', version: '2' } }),
    ]);
    // Once for the popup and once more for the payment
    expect(callsTo('/supported')).toHaveLength(2);
    for (const [, options] of fetchMock.mock.calls) {
      expect(options.headers).toMatchObject({ Authorization: `Bearer ${PUBLISHER_KEY}` });
    }
    expect((await history())[0]).toMatchObject({ to: WALLET_A, status: 'confirmed' });
  });

  it('pays automatically on a trusted site', async () => {
    await send({ type: 'AUTO_PAY_TRUST_SITE', origin: 'https://example.com', maxAmountRaw: '10000' });

    expect(await announce([offer(SKALE)])).toMatchObject({ autoPaid: true });

    expect(signed().map((r) => r.payTo)).toEqual([WALLET_A]);
  });

  it.each([
    ['', false, REFUSED],
    [' and the page payment cannot be read', true,
      'This payment could not be completed. An earlier payment for this page may still go through.'],
  ])('gives the budget back when an automatic payment is refused%s', async (_case, storageFails, error) => {
    answers['/supported'] = () => {
      if (storageFails) session.get.mockRejectedValueOnce(new Error('storage failed'));
      return json({ error: 'unauthorized' }, 401);
    };
    await send({ type: 'AUTO_PAY_TRUST_SITE', origin: 'https://example.com', maxAmountRaw: '10000' });

    await announce([offer(SKALE)]);

    const rules = (await send({ type: 'GET_AUTO_PAY_RULES' }))['rules'];
    expect(rules).toMatchObject({ dailySpentRaw: '0' });
    expect(toPage()).toEqual([expect.objectContaining({ type: 'PAYMENT_COMPLETE', success: false, error })]);
  });

  it('keeps the wallet of a page that has both, and signs none from extra', async () => {
    answers['/supported'] = () => json({ kinds: [kind(SKALE, { payTo: WALLET_B })] });
    await announce([{ ...offer(SKALE, WALLET_A), extra: { payTo: WALLET_B } }]);

    await pay();

    expect(signed()).toEqual([expect.objectContaining({ payTo: WALLET_A, extra: { name: 'USD Coin', version: '2' } })]);
  });

  it('ignores a wallet that the page puts in extra', async () => {
    await announce([{ ...offer(SKALE), extra: { payTo: WALLET_B } }]);
    await pay();
    expect(signed()).toEqual([expect.objectContaining({ payTo: WALLET_A, extra: { name: 'USD Coin', version: '2' } })]);

    answers['/supported'] = () => json({ kinds: [kind(SKALE)] });
    await announce([{ ...offer(SKALE), extra: { payTo: WALLET_B } }], { pageId: 'doc-2' });
    expect(await pay()).toEqual({ success: false, error: REFUSED });
    expect(signed()).toHaveLength(1);
  });

  describe('never crosses wallets between networks', () => {
    it('skips a network without a wallet and pays on the one that has it', async () => {
      answers['/supported'] = () => json({ kinds: [kind(SKALE), kind(BASE, { payTo: WALLET_B })] });
      await announce([offer(SKALE), offer(BASE)]);

      expect((await pay()).success).toBe(true);

      expect(signed().map((r) => [r.network, r.payTo])).toEqual([[BASE, WALLET_B]]);
    });

    it('does not pay when only a network without balance has a wallet', async () => {
      setBalances({ [SKALE]: '1000000' });
      answers['/supported'] = () => json({ kinds: [kind(SKALE), kind(BASE, { payTo: WALLET_B })] });
      await announce([offer(SKALE), offer(BASE)]);

      expect(await pay()).toMatchObject({ success: false, error: 'Insufficient balance: have $0.00 USDC, need $0.01 USDC' });
      expect(signed()).toEqual([]);
    });

    it('does not lend the wallet in the page to another network', async () => {
      setBalances({ [BASE]: '1000000' });
      answers['/supported'] = () => json({ kinds: [kind(SKALE), kind(BASE)] });
      await announce([offer(SKALE, WALLET_A), offer(BASE)]);

      expect((await pay()).success).toBe(false);
      expect(signed()).toEqual([]);
    });

    it('uses each wallet on its own network when the first attempt is refused', async () => {
      answers['/supported'] = () =>
        json({ kinds: [kind(SKALE, { payTo: WALLET_B }), kind(BASE, { payTo: WALLET_B })] });
      answers['/verify'] = () => json({ isValid: callsTo('/verify').length > 1 });
      await announce([offer(SKALE, WALLET_A), offer(BASE)]);

      expect((await pay()).success).toBe(true);

      expect(signed().map((r) => [r.network, r.payTo])).toEqual([[SKALE, WALLET_A], [BASE, WALLET_B]]);
    });
  });

  it.each([
    ['no payTo', [kind(SKALE)]],
    ['an invalid payTo', [kind(SKALE, { payTo: '0xnope' })]],
    ['another scheme', [kind(SKALE, { payTo: WALLET_B }, 'upto')]],
    ['another token', [kind(SKALE, { payTo: WALLET_B, asset: WALLET_A })]],
    ['no network', []],
  ])('never signs when /supported has %s', async (_case, kinds) => {
    answers['/supported'] = () => json({ kinds });
    await announce([offer(SKALE)]);

    expect(await pay()).toEqual({ success: false, error: REFUSED });
    expect(signed()).toEqual([]);
    expect(callsTo('/settle')).toHaveLength(0);
  });

  it('pays the new wallet after the publisher changes it', async () => {
    await announce([offer(SKALE)]);
    await pay();
    answers['/supported'] = () => json({ kinds: [kind(SKALE, { payTo: WALLET_B })] });

    await announce([offer(SKALE)], { pageId: 'doc-2' });
    await pay();

    expect(signed().map((r) => r.payTo)).toEqual([WALLET_A, WALLET_B]);
    // The browser's own HTTP cache must not bring the old wallet back
    expect(callsTo('/supported').map(([, options]) => options.cache)).toEqual(Array(4).fill('no-store'));
  });

  it('still caches /supported for pages without a publisher key', async () => {
    for (const pageId of ['doc-1', 'doc-2']) {
      await announce([offer(SKALE, WALLET_A)], { pageId, publisherKey: undefined });
      expect((await pay()).success).toBe(true);
    }

    expect(callsTo('/supported')).toHaveLength(1);
  });
});
