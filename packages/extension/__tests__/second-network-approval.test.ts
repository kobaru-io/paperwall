import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BASE, BASE_MAINNET, REFUSED, REFUSED_REAL, SKALE, SKALE_MAINNET, WALLET_A, WALLET_B,
  announce, answers, callsTo, flush, history, json, kind, offer, popup, send, session, setBalances, setUpPublisherKeyTests, signed, toPage,
} from './helpers/publisher-key-setup.js';
import { clearBalanceCache } from '../src/background/balance.js';
import { createSignedPayload } from '../src/background/payment-client.js';

// An approval for a real network covers only the network that the prompt showed.

const NETWORKS = [SKALE, BASE, SKALE_MAINNET, BASE_MAINNET];
const REAL = { [SKALE_MAINNET]: '1000000', [BASE_MAINNET]: '1000000' };
const RICH = { ...REAL, [SKALE]: '1000000', [BASE]: '1000000' };
const SKALE_ONLY = { order: ['skale'], fallback: false };
const PAGE_CHANGED = 'This page changed. Open Paperwall again to see what you are paying for.';
const WARNING = 'An earlier payment for this page may still go through for up to 10 minutes. Check your balance before paying again.';

const announceOn = (networks: string[], overrides: Record<string, unknown> = {}) =>
  announce(networks.map((network) => offer(network, WALLET_A)), overrides);
const announceReal = (overrides?: Record<string, unknown>) => announceOn([SKALE_MAINNET, BASE_MAINNET], overrides);
/** A page that only names a publisher key: the facilitator announces the wallets. */
const announceWithoutWallets = () => announce([offer(SKALE_MAINNET), offer(BASE_MAINNET)]);
const approve = (shown: Record<string, unknown>) => send({ ...shown, type: 'SIGN_AND_PAY', tabId: 1 });
/** The prompt that the popup draws after `approvalNeeded`. */
const nextPrompt = () => popup({ failedNetwork: SKALE_MAINNET });
const signedOn = () => signed().map((requirements) => requirements.network);
const prefer = (preference: unknown) => send({ type: 'SET_NETWORK_PREFERENCE', preference });
const trust = () => send({ type: 'AUTO_PAY_TRUST_SITE', origin: 'https://example.com', maxAmountRaw: '10000' });
const spentToday = async () =>
  ((await send({ type: 'GET_AUTO_PAY_RULES' }))['rules'] as { dailySpentRaw: string }).dailySpentRaw;
/** The networks the facilitator supports, each with a wallet. */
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
const settledInBackground = () =>
  vi.waitFor(() => expect(toPage().at(-1)).toMatchObject({ type: 'PAYMENT_SETTLE_FAILED' })).then(flush);

/** Rejects the writes to the session storage that `matches` picks. */
function failWrites(matches: (page: { realPaymentSigned?: boolean; refusedNetworks?: string[] }) => boolean): void {
  const save = session.set.getMockImplementation()!;
  session.set.mockImplementation(async (items) => {
    if (Object.values(items).some((item) => item !== null && typeof item === 'object' && matches(item))) {
      throw new Error('Storage failed');
    }
    return save(items);
  });
  restoreWrites = () => session.set.mockImplementation(save);
}
let restoreWrites = () => {};

describe('approval of a real network', () => {
  setUpPublisherKeyTests();
  beforeEach(() => {
    takes(...NETWORKS);
    setBalances(REAL);
  });
  afterEach(() => {
    restoreWrites();
    restoreWrites = () => {};
  });

  /** Leaves the page with SKALE Mainnet refused, and returns the prompt that follows. */
  async function refuseSkaleMainnet(networks = [SKALE_MAINNET, BASE_MAINNET]): Promise<Record<string, unknown>> {
    refuseAt('/verify');
    await announceOn(networks);
    expect(await approve(await popup())).toMatchObject({ approvalNeeded: true });
    const next = await nextPrompt();
    expect(next).toMatchObject({ network: BASE_MAINNET, canAfford: true, refusedNetworks: [SKALE_MAINNET] });
    return next;
  }

  describe.each(['/verify', '/settle'] as const)('refused at %s', (path) => {
    beforeEach(() => refuseAt(path));

    it('signs for no other network', async () => {
      await announceReal();
      const shown = await popup();
      expect(shown).toMatchObject({ network: SKALE_MAINNET, refusedNetworks: [] });

      expect(await approve(shown)).toEqual({ success: false, error: REFUSED_REAL, approvalNeeded: true });
      expect(signedOn()).toEqual([SKALE_MAINNET]);
      expect(callsTo('/supported')).toHaveLength(1);
      expect(toPage()).toEqual([expect.objectContaining({ type: 'PAYMENT_COMPLETE', success: false, error: REFUSED_REAL })]);
    });

    it('is followed by a prompt for the other one, paid once approved', async () => {
      await announceReal();
      await approve(await popup());

      const next = await nextPrompt();
      expect(next).toMatchObject({ network: BASE_MAINNET, canAfford: true, refusedNetworks: [SKALE_MAINNET] });
      expect(signedOn()).toEqual([SKALE_MAINNET]);

      acceptAgain();
      expect(await approve(next)).toMatchObject({ success: true, network: BASE_MAINNET });
      expect(signedOn()).toEqual([SKALE_MAINNET, BASE_MAINNET]);
      expect(toPage().at(-1)).toMatchObject({ success: true, receipt: { network: BASE_MAINNET } });
    });
  });

  it('takes an error answer of /verify as a refusal', async () => {
    answers['/verify'] = () => json({ error: 'refused' }, 402);
    await announceReal();

    expect(await approve(await popup())).toMatchObject({ approvalNeeded: true });
    expect(signedOn()).toEqual([SKALE_MAINNET]);
  });

  it('signs for no test network either', async () => {
    refuseAt('/verify');
    await announceOn(NETWORKS);
    const shown = await popup();
    expect(shown).toMatchObject({ network: SKALE_MAINNET });
    setBalances(RICH);

    expect(await approve(shown)).toMatchObject({ success: false, approvalNeeded: true });
    expect(signedOn()).toEqual([SKALE_MAINNET]);
  });

  describe('that cannot be used', () => {
    it.each([
      ['its balance is gone', () => setBalances({ [BASE_MAINNET]: '1000000' })],
      ['the facilitator does not support it', () => takes(BASE_MAINNET)],
      ['the facilitator announces no wallet for it', () => {
        answers['/supported'] = () => json({ kinds: [kind(SKALE_MAINNET), kind(BASE_MAINNET, { payTo: WALLET_B })] });
      }],
      ['signing fails', () => vi.mocked(createSignedPayload).mockRejectedValueOnce(new Error('Signing failed'))],
    ])('asks for the other one when %s, and signs nothing', async (_case, change) => {
      await announceWithoutWallets();
      const shown = await popup();
      expect(shown).toMatchObject({ network: SKALE_MAINNET });
      change();

      expect(await approve(shown)).toMatchObject({ success: false, approvalNeeded: true });
      await flush();
      expect(callsTo('/verify')).toEqual([]);
      // The prompt is still open, so nothing failed for the page
      expect(toPage()).toEqual([]);

      const next = await nextPrompt();
      expect(next).toMatchObject({ network: BASE_MAINNET, canAfford: true, refusedNetworks: [], realPaymentSigned: false });
      expect(await approve(next)).toMatchObject({ success: true, network: BASE_MAINNET });
      expect(callsTo('/verify')).toHaveLength(1);
    });

    it('asks for the other one when the page names the wallets and the facilitator does not support it', async () => {
      takes(BASE_MAINNET);
      await announceReal();
      const shown = await popup();
      expect(shown).toMatchObject({ network: SKALE_MAINNET });
      expect(callsTo('/supported')).toEqual([]);

      expect(await approve(shown)).toMatchObject({ approvalNeeded: true });
      expect(await nextPrompt()).toMatchObject({ network: BASE_MAINNET, refusedNetworks: [] });
      expect(signed()).toEqual([]);
    });

    it('explains the balance when no other one can be paid', async () => {
      await announceReal();
      const shown = await popup();
      setBalances({});

      const answer = await approve(shown);
      expect(answer['error']).toBe('Insufficient balance: have $0.00 USDC, need $0.01 USDC');
      expect(answer).not.toHaveProperty('approvalNeeded');
      expect(Object.keys(answer['networkBalances'] as object)).toEqual([SKALE_MAINNET]);
      expect(callsTo('/supported')).toEqual([]);
    });

    it('does not ask for a network that the facilitator does not support', async () => {
      takes(SKALE_MAINNET);
      await announceReal();
      const shown = await popup();
      setBalances({ [BASE_MAINNET]: '1000000' });

      expect(await approve(shown)).not.toHaveProperty('approvalNeeded');
    });
  });

  describe('the refused networks', () => {
    it('are kept when the popup is opened again or the page announces itself again', async () => {
      await refuseSkaleMainnet();
      expect(await popup()).toMatchObject({ network: BASE_MAINNET, refusedNetworks: [SKALE_MAINNET] });
      await announceReal();
      expect(await popup()).toMatchObject({ network: BASE_MAINNET, refusedNetworks: [SKALE_MAINNET] });
    });

    it('are forgotten after a reload', async () => {
      await refuseSkaleMainnet();
      await announceReal({ pageId: 'doc-2' });
      expect(await popup()).toMatchObject({ network: SKALE_MAINNET, refusedNetworks: [] });
    });

    it('can all be tried again once every one was refused', async () => {
      const next = await refuseSkaleMainnet();

      expect(await approve(next)).toEqual({ success: false, error: REFUSED_REAL });
      expect(signedOn()).toEqual([SKALE_MAINNET, BASE_MAINNET]);
      const again = await popup();
      expect(again).toMatchObject({ network: SKALE_MAINNET, refusedNetworks: [], realPaymentSigned: true });

      acceptAgain();
      expect(await approve(again)).toMatchObject({ success: true, network: SKALE_MAINNET });
    });

    it('can be tried again when the only other one fails without a refusal', async () => {
      const next = await refuseSkaleMainnet();
      answers['/verify'] = () => json({}, 500);

      expect(await approve(next)).toEqual({ success: false, error: REFUSED_REAL });
      expect(await popup()).toMatchObject({ network: SKALE_MAINNET, refusedNetworks: [] });
    });

    it('do not include the only one that the facilitator supports', async () => {
      takes(SKALE_MAINNET);
      refuseAt('/verify');
      await announceReal();

      expect(await approve(await popup())).toEqual({ success: false, error: REFUSED_REAL });
      expect(await popup()).toMatchObject({ network: SKALE_MAINNET, refusedNetworks: [] });
    });

    it('stay when a test network is refused later', async () => {
      await refuseSkaleMainnet(NETWORKS);
      setBalances(RICH);
      acceptAgain();
      refuseAt('/settle');
      await announceOn(NETWORKS, { optimistic: 'true' });
      expect(await approve(await popup())).toMatchObject({ success: true, network: SKALE });
      await settledInBackground();
      expect(toPage().at(-1)).toMatchObject({ error: REFUSED_REAL });
      setBalances(REAL);
      expect(await popup()).toMatchObject({ network: BASE_MAINNET, refusedNetworks: [SKALE_MAINNET] });
    });

    describe('are offered again when no other real network is left', () => {
      const paysOnSkaleMainnet = async () => {
        const again = await nextPrompt();
        expect(again).toMatchObject({ network: SKALE_MAINNET, refusedNetworks: [SKALE_MAINNET], realPaymentSigned: true });
        acceptAgain();
        expect(await approve(again)).toMatchObject({ success: true, network: SKALE_MAINNET });
        expect(signedOn()).toEqual([SKALE_MAINNET, SKALE_MAINNET]);
      };

      it('because the facilitator stopped announcing its wallet', async () => {
        refuseAt('/verify');
        await announceWithoutWallets();
        expect(await approve(await popup())).toMatchObject({ approvalNeeded: true });
        takes(SKALE_MAINNET);

        await paysOnSkaleMainnet();
      });

      it('because the preference changed', async () => {
        await refuseSkaleMainnet(NETWORKS);
        await prefer(SKALE_ONLY);

        await paysOnSkaleMainnet();
      });

      it('because its balance dropped', async () => {
        await refuseSkaleMainnet(NETWORKS);
        setBalances({ [SKALE_MAINNET]: '1000000' });

        await paysOnSkaleMainnet();
      });

      it('because the page accepts fewer networks', async () => {
        const next = await refuseSkaleMainnet();
        await announceOn([SKALE_MAINNET]);

        expect(await approve(next)).toEqual({ success: false, error: PAGE_CHANGED });
        await paysOnSkaleMainnet();
      });
    });
  });

  describe('on a prompt that is still open', () => {
    it('pays on the network shown after the page announces itself again', async () => {
      const next = await refuseSkaleMainnet();
      acceptAgain();
      await announceReal();

      expect(await approve(next)).toMatchObject({ success: true, network: BASE_MAINNET });
      expect(signedOn()).toEqual([SKALE_MAINNET, BASE_MAINNET]);
    });

    it.each([
      ['its balance dropped', () => setBalances({ [SKALE_MAINNET]: '1000000' })],
      ['it is no longer supported', () => takes(SKALE_MAINNET)],
    ])('signs nothing more after every network was refused and %s', async (_case, change) => {
      const next = await refuseSkaleMainnet();
      await approve(next);
      change();

      expect((await approve(next))['success']).toBe(false);
      expect((await approve(next))['success']).toBe(false);
      expect(signedOn()).toEqual([SKALE_MAINNET, BASE_MAINNET]);
    });

    it.each([
      ['its balance dropped', () => setBalances({ [BASE_MAINNET]: '1000000' })],
      ['it is no longer supported', () => takes(BASE_MAINNET)],
    ])('signs for no other network after /verify answered 500 and %s', async (_case, change) => {
      answers['/verify'] = () => json({}, 500);
      await announceReal();
      const shown = await popup();
      expect(await approve(shown)).toEqual({ success: false, error: REFUSED_REAL, approvalNeeded: true });
      acceptAgain();
      change();

      expect(await approve(shown)).toMatchObject({ success: false, approvalNeeded: true });
      expect(signedOn()).toEqual([SKALE_MAINNET]);
      expect(await nextPrompt()).toMatchObject({ network: BASE_MAINNET, refusedNetworks: [SKALE_MAINNET] });
    });

    it('only signs for the refused network that it shows', async () => {
      refuseAt('/verify');
      await announceReal();
      const shown = await popup();
      await approve(shown);

      expect(await approve(shown)).toMatchObject({ approvalNeeded: true });
      expect(signedOn()).toEqual([SKALE_MAINNET, SKALE_MAINNET]);
      expect(await popup()).toMatchObject({ network: BASE_MAINNET, refusedNetworks: [SKALE_MAINNET] });
    });

    it('is refused when the price changed during /verify', async () => {
      await announceReal();
      const shown = await popup();
      const accepts = [SKALE_MAINNET, BASE_MAINNET].map((network) => ({ ...offer(network, WALLET_A), amount: '20000' }));
      answers['/verify'] = async () => {
        await announce(accepts, { price: '20000' });
        return json({ isValid: false });
      };
      await approve(shown);

      expect(await nextPrompt()).toMatchObject({ price: '20000' });
      expect(await approve({ ...shown, network: BASE_MAINNET })).toEqual({ success: false, error: PAGE_CHANGED });
      expect(signedOn()).toEqual([SKALE_MAINNET]);
    });
  });

  it.each([
    ['before', () => prefer(SKALE_ONLY), () => json({ isValid: false })],
    ['during', async () => {}, async () => {
      await prefer(SKALE_ONLY);
      return json({ isValid: false });
    }],
  ])('offers no network that the preference ruled out %s the payment', async (_case, before, verify) => {
    await before();
    answers['/verify'] = verify;
    await announceReal();

    expect(await approve(await popup())).toEqual({ success: false, error: REFUSED_REAL });
    expect(signedOn()).toEqual([SKALE_MAINNET]);
    expect(await popup()).toMatchObject({ network: SKALE_MAINNET, refusedNetworks: [], realPaymentSigned: true });
  });

  it('keeps the warning when the preference rules the network out during /verify', async () => {
    answers['/verify'] = () => prefer({ order: ['base'], fallback: false }).then(works.verify);
    await announceOn([SKALE_MAINNET]);
    expect(await approve(await popup())).toEqual({ success: false, error: `${PAGE_CHANGED} ${WARNING}` });
    expect(await popup()).toMatchObject({ networkProblem: 'not_accepted', realPaymentSigned: true });
  });

  it.each(['false', 'true'])('stops at an unknown outcome, which is no refusal (optimistic=%s)', async (optimistic) => {
    answers['/settle'] = () => json({}, 500);
    await announceReal({ optimistic });
    expect(await approve(await popup())).not.toHaveProperty('approvalNeeded');
    await vi.waitFor(() => expect(toPage().at(-1)).toMatchObject({ success: false }));
    await flush();

    expect(signedOn()).toEqual([SKALE_MAINNET]);
    expect(await popup()).toMatchObject({ payment: 'unknown', network: SKALE_MAINNET, refusedNetworks: [] });
  });

  describe('refused in the background, after the page was unlocked', () => {
    beforeEach(() => refuseAt('/settle'));

    it('is followed by a prompt for the other one', async () => {
      await announceReal({ optimistic: 'true' });
      expect(await approve(await popup())).toMatchObject({ success: true, network: SKALE_MAINNET });
      await settledInBackground();

      expect(toPage().at(-1)).toMatchObject({ error: REFUSED_REAL });
      expect((await history())[0]).toMatchObject({ status: 'failed', error: REFUSED_REAL });
      const next = await popup();
      expect(next).toMatchObject({ network: BASE_MAINNET, refusedNetworks: [SKALE_MAINNET] });
      expect(signedOn()).toEqual([SKALE_MAINNET]);

      expect(await approve(next)).toMatchObject({ success: true, network: BASE_MAINNET });
      await vi.waitFor(async () => expect(await popup()).toMatchObject({ network: SKALE_MAINNET, refusedNetworks: [] }));
    });
  });

  describe('when the refused networks cannot be saved', () => {
    beforeEach(() => failWrites((page) => Boolean(page.refusedNetworks?.length)));

    it('answers the refusal, without asking for another approval', async () => {
      refuseAt('/verify');
      await announceReal();

      expect(await approve(await popup())).toEqual({ success: false, error: REFUSED_REAL });
      expect(signedOn()).toEqual([SKALE_MAINNET]);
    });

    it('still frees the page after an optimistic payment', async () => {
      refuseAt('/settle');
      await trust();
      await announceReal({ optimistic: 'true' });
      await settledInBackground();

      expect(await spentToday()).toBe('10000');
      const shown = await popup();
      expect(shown['payment']).toBeUndefined();
      acceptAgain();
      expect(await approve(shown)).toMatchObject({ success: true });
    });
  });

  describe('with a balance that turns out too low', () => {
    beforeEach(() => refuseAt('/verify', 'insufficient_funds'));

    it('reads the balances again for the next prompt', async () => {
      await announceReal();
      vi.mocked(clearBalanceCache).mockImplementationOnce(() => setBalances({ [BASE_MAINNET]: '1000000' }));

      expect(await approve(await popup())).toMatchObject({ approvalNeeded: true });
      expect(await nextPrompt()).toMatchObject({ network: BASE_MAINNET, canAfford: true });
      expect(signedOn()).toEqual([SKALE_MAINNET]);
    });

    it('explains it when no other network is left', async () => {
      await announceReal();
      await approve(await popup());

      expect(await approve(await nextPrompt())).toEqual({ success: false, error: `Insufficient balance: need $0.01 USDC. ${WARNING}` });
      expect(signedOn()).toEqual([SKALE_MAINNET, BASE_MAINNET]);
    });
  });

  describe('texts', () => {
    it.each([
      ['answers with an error', () => json({}, 500)],
      ['does not answer', () => Promise.reject(new TypeError('Failed to fetch'))],
      ['answers with something else', () => new Response('not json')],
    ])('never promise that nothing was charged when /verify %s', async (_case, verify) => {
      answers['/verify'] = verify;
      await announceReal();

      expect(await approve(await popup())).toMatchObject({ success: false, error: REFUSED_REAL });
      await flush();
      expect(toPage()).toEqual([expect.objectContaining({ error: REFUSED_REAL })]);
    });

    it('do not promise it for a later payment that was not signed', async () => {
      const next = await refuseSkaleMainnet();
      takes();

      expect(await approve(next)).toEqual({ success: false, error: REFUSED_REAL });
    });

    it('stay the same when nothing was signed, or only for test networks', async () => {
      takes();
      await announceOn([SKALE_MAINNET]);
      expect(await approve(await popup())).toEqual({ success: false, error: REFUSED });

      takes(...NETWORKS);
      setBalances(RICH);
      refuseAt('/verify');
      await announceOn(NETWORKS, { pageId: 'doc-2' });
      expect(await approve(await popup())).toEqual({ success: false, error: REFUSED });
      expect(signedOn()).toEqual([SKALE, BASE]);
    });
  });

  describe('auto-pay', () => {
    beforeEach(trust);

    it.each(['/verify', '/settle'] as const)('stops after a refusal at %s and leaves it to the popup', async (path) => {
      refuseAt(path);
      expect(await announceReal()).toEqual({ success: true });

      expect(signedOn()).toEqual([SKALE_MAINNET]);
      expect(await spentToday()).toBe('10000');
      const next = await popup();
      expect(next).toMatchObject({ network: BASE_MAINNET, canAfford: true, refusedNetworks: [SKALE_MAINNET] });
      acceptAgain();
      expect(await approve(next)).toMatchObject({ success: true, network: BASE_MAINNET });
    });

    it('goes on to the next real network when nothing was signed', async () => {
      takes(BASE_MAINNET);

      expect(await announceReal()).toMatchObject({ autoPaid: true });
      expect(signedOn()).toEqual([BASE_MAINNET]);
    });

    it.each([
      ['a refusal', () => json({ isValid: false })],
      ['an error', () => json({}, 500)],
    ])('does not use real money on the same page again after %s', async (_case, answer) => {
      answers['/verify'] = answer;
      await announceOn([SKALE_MAINNET]);
      acceptAgain();

      expect(await announceOn([BASE_MAINNET])).toEqual({ success: true });
      expect(signedOn()).toEqual([SKALE_MAINNET]);
      expect(await spentToday()).toBe('10000');
      expect(await popup()).toMatchObject({ network: BASE_MAINNET, refusedNetworks: [], realPaymentSigned: true });
    });

    it('keeps the budget and stops after an unknown outcome', async () => {
      answers['/settle'] = () => json({}, 500);
      expect(await announceReal()).toEqual({ success: true, autoPaid: false });
      expect(signedOn()).toEqual([SKALE_MAINNET]);
      expect(await popup()).toMatchObject({ payment: 'unknown', refusedNetworks: [] });
      expect(await spentToday()).toBe('10000');
    });

    it.each([
      ['test networks', NETWORKS, {}, SKALE],
      ['another article of the document', [SKALE_MAINNET], { url: 'https://example.com/other' }, SKALE_MAINNET],
    ])('still pays on %s after that', async (_case, networks, overrides, expected) => {
      refuseAt('/verify');
      await announceOn([SKALE_MAINNET]);
      acceptAgain();
      setBalances(RICH);

      expect(await announceOn(networks, overrides)).toMatchObject({ autoPaid: true });
      expect(signedOn()).toEqual([SKALE_MAINNET, expected]);
    });

    it('keeps the budget of an optimistic payment and stops', async () => {
      refuseAt('/settle', 'insufficient_funds');
      await announceReal({ optimistic: 'true' });
      await settledInBackground();
      expect((await history())[0]).toMatchObject({ error: `Insufficient balance: need $0.01 USDC. ${WARNING}` });

      expect(await spentToday()).toBe('10000');
      expect(await popup()).toMatchObject({ network: BASE_MAINNET, refusedNetworks: [SKALE_MAINNET] });
      expect(signedOn()).toEqual([SKALE_MAINNET]);
    });

    it('sends nothing when the page state cannot be saved', async () => {
      failWrites((page) => page.realPaymentSigned === true);
      await announceReal();

      expect(signed()).toEqual([]);
      expect(callsTo('/verify')).toEqual([]);
      expect(await spentToday()).toBe('0');
    });
  });
});
