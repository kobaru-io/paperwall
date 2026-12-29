import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BASE, BASE_MAINNET, REFUSED, SKALE, SKALE_MAINNET, WALLET_A, WALLET_B,
  announce, answers, callsTo, flush, json, kind, offer, popup, send, session, setBalances, setUpPublisherKeyTests, signed, toPage,
} from './helpers/publisher-key-setup.js';
import { clearBalanceCache } from '../src/background/balance.js';
import { clearSupportedCache } from '../src/background/facilitator.js';
import { refusedAfter } from '../src/background/network-selector.js';

// A second real network is only paid after the reader approves it.

const NETWORKS = [SKALE, BASE, SKALE_MAINNET, BASE_MAINNET];
const REAL = { [SKALE_MAINNET]: '1000000', [BASE_MAINNET]: '1000000' };
const RICH = { ...REAL, [SKALE]: '1000000', [BASE]: '1000000' };
const PAGE_CHANGED = 'This page changed. Open Paperwall again to see what you are paying for.';

const announceOn = (networks: string[], overrides: Record<string, unknown> = {}) =>
  announce(networks.map((network) => offer(network, WALLET_A)), overrides);
const announceReal = (overrides?: Record<string, unknown>) => announceOn([SKALE_MAINNET, BASE_MAINNET], overrides);
const approve = (shown: Record<string, unknown>) => send({ ...shown, type: 'SIGN_AND_PAY', tabId: 1 });
const signedOn = () => signed().map((requirements) => requirements.network);
const prefer = (preference: unknown) => send({ type: 'SET_NETWORK_PREFERENCE', preference });
const trust = () => send({ type: 'AUTO_PAY_TRUST_SITE', origin: 'https://example.com', maxAmountRaw: '10000' });
const spentToday = async () =>
  ((await send({ type: 'GET_AUTO_PAY_RULES' }))['rules'] as { dailySpentRaw: string }).dailySpentRaw;
const takes = (...networks: string[]) => {
  answers['/supported'] = () => json({ kinds: networks.map((network) => kind(network, { payTo: WALLET_B })) });
};

const works = { verify: () => json({ isValid: true }), settle: () => json({ success: true, transaction: '0xabc' }) };
const refuseAt = (path: '/verify' | '/settle', reason = 'refused') => {
  answers[path] = () => path === '/verify'
    ? json({ isValid: false, invalidReason: reason })
    : json({ success: false, errorReason: reason });
};
const acceptAgain = () => {
  answers['/verify'] = works.verify;
  answers['/settle'] = works.settle;
};

describe('a second real network', () => {
  setUpPublisherKeyTests();
  beforeEach(() => {
    takes(...NETWORKS);
    setBalances(REAL);
  });

  describe.each(['/verify', '/settle'] as const)('after a refusal at %s', (path) => {
    beforeEach(() => refuseAt(path));

    it('is not signed for under the same approval', async () => {
      await announceReal();
      const shown = await popup();
      expect(shown).toMatchObject({ network: SKALE_MAINNET, refusedNetworks: [] });

      expect(await approve(shown)).toMatchObject({ success: false, approvalNeeded: true });
      expect(signedOn()).toEqual([SKALE_MAINNET]);
    });

    it('is shown next, and paid once approved', async () => {
      await announceReal();
      await approve(await popup());

      const next = await popup();
      expect(next).toMatchObject({ network: BASE_MAINNET, canAfford: true, refusedNetworks: [SKALE_MAINNET] });
      expect(signedOn()).toEqual([SKALE_MAINNET]);

      acceptAgain();
      expect(await approve(next)).toMatchObject({ success: true, network: BASE_MAINNET });
      expect(signedOn()).toEqual([SKALE_MAINNET, BASE_MAINNET]);
      expect(toPage().at(-1)).toMatchObject({ success: true, receipt: { network: BASE_MAINNET } });
    });
  });

  it('counts an error answer of /verify as a refusal', async () => {
    answers['/verify'] = () => json({ error: 'refused' }, 402);
    await announceReal();

    expect(await approve(await popup())).toMatchObject({ approvalNeeded: true });
    expect(signedOn()).toEqual([SKALE_MAINNET]);
  });

  it('stays the one shown when the popup is opened again', async () => {
    refuseAt('/verify');
    await announceReal();
    await approve(await popup());

    await popup();
    expect(await popup()).toMatchObject({ network: BASE_MAINNET, refusedNetworks: [SKALE_MAINNET] });
    // The page may also announce itself again without a reload
    await announceReal();
    expect(await popup()).toMatchObject({ network: BASE_MAINNET, refusedNetworks: [SKALE_MAINNET] });
  });

  it('is not paid by an older prompt that still shows the refused network', async () => {
    refuseAt('/verify');
    await announceReal();
    const shown = await popup();
    await approve(shown);

    expect(await approve(shown)).toEqual({ success: false, error: PAGE_CHANGED });
    expect(signedOn()).toEqual([SKALE_MAINNET]);
  });

  it('ends with the final message when every one was refused, and starts over', async () => {
    refuseAt('/verify');
    await announceReal();
    await approve(await popup());

    expect(await approve(await popup())).toEqual({ success: false, error: REFUSED });
    expect(signedOn()).toEqual([SKALE_MAINNET, BASE_MAINNET]);
    expect(await popup()).toMatchObject({ network: SKALE_MAINNET, refusedNetworks: [] });
  });

  it('starts clean after a reload', async () => {
    refuseAt('/verify');
    await announceReal();
    await approve(await popup());

    await announceReal({ pageId: 'doc-2' });
    expect(await popup()).toMatchObject({ network: SKALE_MAINNET, refusedNetworks: [] });
  });

  it('is used at once when the first one was skipped before signing', async () => {
    takes(BASE_MAINNET);
    await announceReal();

    expect(await approve(await popup())).toMatchObject({ success: true, network: BASE_MAINNET });
    expect(signedOn()).toEqual([BASE_MAINNET]);
  });

  it('is not offered when the facilitator does not support it', async () => {
    takes(SKALE_MAINNET);
    refuseAt('/verify');
    await announceReal();

    expect(await approve(await popup())).toEqual({ success: false, error: REFUSED });
    expect(await popup()).toMatchObject({ network: SKALE_MAINNET, refusedNetworks: [] });
  });

  it('lets the first one be tried again when it turns out that it cannot be paid', async () => {
    refuseAt('/verify');
    await announceReal();
    await approve(await popup());
    const next = await popup();
    takes(SKALE_MAINNET);
    clearSupportedCache();

    expect(await approve(next)).toEqual({ success: false, error: REFUSED });
    // The prompt still shows the other network, so it may not pay on this one
    expect(await approve(next)).toEqual({ success: false, error: PAGE_CHANGED });
    expect(signedOn()).toEqual([SKALE_MAINNET]);
    expect(await popup()).toMatchObject({ network: SKALE_MAINNET, refusedNetworks: [] });
  });

  it('is not offered when the preference rules it out', async () => {
    refuseAt('/verify');
    await prefer({ order: ['skale'], fallback: false });
    await announceReal();

    expect(await approve(await popup())).toEqual({ success: false, error: REFUSED });
    expect(signedOn()).toEqual([SKALE_MAINNET]);
    expect(await popup()).toMatchObject({ network: SKALE_MAINNET, refusedNetworks: [] });
  });

  it('is not shown when the preference ruled it out during the payment', async () => {
    answers['/verify'] = async () => {
      await prefer({ order: ['skale'], fallback: false });
      return json({ isValid: false });
    };
    await announceReal();
    await approve(await popup());

    expect(await popup()).toMatchObject({ network: SKALE_MAINNET, refusedNetworks: [SKALE_MAINNET] });
    expect(signedOn()).toEqual([SKALE_MAINNET]);
  });

  it('is not tried after an unknown outcome', async () => {
    answers['/settle'] = () => json({}, 500);
    await announceReal();

    expect(await approve(await popup())).toMatchObject({ success: false, outcomeUnknown: true });
    expect(signedOn()).toEqual([SKALE_MAINNET]);
    expect(await popup()).toMatchObject({ payment: 'unknown', network: SKALE_MAINNET, refusedNetworks: [] });
  });

  it('is shown after an optimistic payment was refused in the background', async () => {
    refuseAt('/settle');
    await announceReal({ optimistic: 'true' });
    expect(await approve(await popup())).toMatchObject({ success: true, network: SKALE_MAINNET });
    await vi.waitFor(() => expect(toPage().at(-1)).toMatchObject({ type: 'PAYMENT_SETTLE_FAILED' }));
    await flush();

    const next = await popup();
    expect(next).toMatchObject({ network: BASE_MAINNET, refusedNetworks: [SKALE_MAINNET] });
    expect(signedOn()).toEqual([SKALE_MAINNET]);
    acceptAgain();
    expect(await approve(next)).toMatchObject({ success: true, network: BASE_MAINNET });
  });

  describe('with test networks', () => {
    it('keeps the automatic fallback between them, and never moves real money', async () => {
      setBalances(RICH);
      refuseAt('/verify');
      await announceOn(NETWORKS);

      expect(await approve(await popup())).toEqual({ success: false, error: REFUSED });
      expect(signedOn()).toEqual([SKALE, BASE]);
      expect(await popup()).toMatchObject({ network: SKALE, refusedNetworks: [] });
    });

    it('still tries them after a real one, but no second real one', async () => {
      refuseAt('/verify');
      await announceOn(NETWORKS);
      const shown = await popup();
      expect(shown).toMatchObject({ network: SKALE_MAINNET });
      setBalances(RICH);

      expect(await approve(shown)).toMatchObject({ success: false, approvalNeeded: true });
      expect(signedOn()).toEqual([SKALE_MAINNET, SKALE, BASE]);
      setBalances(REAL);
      expect(await popup()).toMatchObject({ network: BASE_MAINNET, refusedNetworks: [SKALE_MAINNET] });
    });
  });

  describe('without enough balance', () => {
    it('is offered with fresh balances, and explains the balance once approved', async () => {
      refuseAt('/verify', 'insufficient_funds');
      await announceReal();
      vi.mocked(clearBalanceCache).mockClear();

      expect(await approve(await popup())).toMatchObject({ approvalNeeded: true });
      expect(clearBalanceCache).toHaveBeenCalled();
      expect(signedOn()).toEqual([SKALE_MAINNET]);

      setBalances({});
      const next = await popup();
      expect(next).toMatchObject({ network: BASE_MAINNET, canAfford: false, refusedNetworks: [SKALE_MAINNET] });
      const refused = await approve(next);
      expect(refused['error']).toBe('Insufficient balance: have $0.00 USDC, need $0.01 USDC');
      expect(Object.keys(refused['networkBalances'] as object)).toEqual([BASE_MAINNET]);
      expect(await popup()).toMatchObject({ refusedNetworks: [] });
    });

    it('explains the balance when the approved one was the last', async () => {
      refuseAt('/verify', 'insufficient_funds');
      await announceReal();
      await approve(await popup());

      expect(await approve(await popup())).toEqual({
        success: false, error: 'Insufficient balance: need $0.01 USDC',
      });
      expect(signedOn()).toEqual([SKALE_MAINNET, BASE_MAINNET]);
    });
  });

  describe('auto-pay', () => {
    beforeEach(trust);

    it.each(['/verify', '/settle'] as const)('stops after a refusal at %s and leaves it to the popup', async (path) => {
      refuseAt(path);
      expect(await announceReal()).toEqual({ success: true });

      expect(signedOn()).toEqual([SKALE_MAINNET]);
      expect(await spentToday()).toBe('0');
      const next = await popup();
      expect(next).toMatchObject({ network: BASE_MAINNET, canAfford: true, refusedNetworks: [SKALE_MAINNET] });
      acceptAgain();
      expect(await approve(next)).toMatchObject({ success: true, network: BASE_MAINNET });
    });

    it.each([
      ['a refusal', () => json({ isValid: false })],
      ['an error', () => json({}, 500)],
    ])('does not pay the same page again after %s', async (_case, answer) => {
      answers['/verify'] = answer;
      await announceOn([SKALE_MAINNET]);
      acceptAgain();

      expect(await announceOn([BASE_MAINNET])).toEqual({ success: true });
      expect(signedOn()).toEqual([SKALE_MAINNET]);
      expect(await spentToday()).toBe('0');
      expect(await popup()).toMatchObject({ network: BASE_MAINNET });
    });

    it('refunds an optimistic payment and stops', async () => {
      refuseAt('/settle');
      await announceReal({ optimistic: 'true' });
      await vi.waitFor(async () => expect(await spentToday()).toBe('0'));
      await flush();

      expect(await popup()).toMatchObject({ network: BASE_MAINNET, refusedNetworks: [SKALE_MAINNET] });
      expect(signedOn()).toEqual([SKALE_MAINNET]);
    });

    it('sends nothing when the page state cannot be saved', async () => {
      const save = session.set.getMockImplementation()!;
      session.set.mockImplementation(async (items) => {
        if (Object.values(items).some((item) => (item as { autoPayStopped?: boolean } | null)?.autoPayStopped)) {
          throw new Error('Storage failed');
        }
        return save(items);
      });
      await announceReal();
      session.set.mockImplementation(save);

      expect(signed()).toEqual([]);
      expect(callsTo('/verify')).toEqual([]);
      expect(await spentToday()).toBe('0');
    });
  });

  it('remembers a refused network only while another real one is left', () => {
    expect(refusedAfter(SKALE_MAINNET, [SKALE_MAINNET, BASE_MAINNET], [])).toEqual([SKALE_MAINNET]);
    expect(refusedAfter(BASE_MAINNET, [BASE_MAINNET, SKALE], [SKALE_MAINNET])).toEqual([]);
    expect(refusedAfter(SKALE, NETWORKS, [])).toBeUndefined();
  });
});
