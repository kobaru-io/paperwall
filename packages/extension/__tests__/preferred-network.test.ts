import { describe, it, expect, vi } from 'vitest';
import {
  BASE,
  BASE_MAINNET,
  SKALE,
  SKALE_MAINNET,
  WALLET_A,
  WALLET_B,
  announce,
  answers,
  callsTo,
  fetchMock,
  json,
  kind,
  offer,
  popup,
  send,
  setBalances,
  setUpPublisherKeyTests,
  signed,
  toPage,
} from './helpers/publisher-key-setup.js';
import { handleMessage } from '../src/background/message-router.js';
import { fetchBalances } from '../src/background/balance.js';

// The preferred network of the reader, in every place that chooses a network.

const BASE_FIRST = { order: ['base'], fallback: true };
const BASE_ONLY = { order: ['base'], fallback: false };
const PURPLE = '#6c5ce7';
const AMBER = '#fdcb6e';
const PAGE_CHANGED = 'This page changed. Open Paperwall again to see what you are paying for.';
const RICH = Object.fromEntries([SKALE, BASE, SKALE_MAINNET, BASE_MAINNET].map((n) => [n, '1000000']));

const prefer = (preference: unknown) => send({ type: 'SET_NETWORK_PREFERENCE', preference });
const corrupt = () => chrome.storage.local.set({ networkPreference: { order: ['solana'], fallback: true } });
const withWallets = (...networks: string[]) => networks.map((network) => offer(network, WALLET_A));

/** Approves what the popup showed, with the preference it was shown under. */
const approve = ({ pageId, url, price, network, networkPreference }: Record<string, unknown>) =>
  send({ type: 'SIGN_AND_PAY', tabId: 1, pageId, url, price, network, networkPreference });
const pay = async () => approve(await popup());

const signedOn = () => signed().map((requirements) => requirements.network);
const queried = () => [...new Set(vi.mocked(fetchBalances).mock.calls.flatMap(([, networks]) => networks))];
const badge = () => {
  const [text] = vi.mocked(chrome.action.setBadgeText).mock.lastCall!;
  const [color] = vi.mocked(chrome.action.setBadgeBackgroundColor).mock.lastCall!;
  return [(text as { text: string }).text, (color as { color: string }).color];
};
const trust = () => send({ type: 'AUTO_PAY_TRUST_SITE', origin: 'https://example.com', maxAmountRaw: '10000' });
const spentToday = async () =>
  ((await send({ type: 'GET_AUTO_PAY_RULES' }))['rules'] as { dailySpentRaw: string }).dailySpentRaw;

function facilitatorTakesEverything(): void {
  answers['/supported'] = () =>
    json({ kinds: Object.keys(RICH).map((network) => kind(network, { payTo: WALLET_B })) });
}

describe('preferred network', () => {
  setUpPublisherKeyTests();

  describe('messages', () => {
    it('stores a preference and goes back to automatic', async () => {
      expect(await send({ type: 'GET_NETWORK_PREFERENCE' })).toEqual({ success: true, preference: null });
      expect(await prefer(BASE_ONLY)).toEqual({ success: true, preference: BASE_ONLY });
      expect(await send({ type: 'GET_NETWORK_PREFERENCE' })).toEqual({ success: true, preference: BASE_ONLY });
      expect(await prefer(null)).toEqual({ success: true, preference: null });
      expect(await send({ type: 'GET_NETWORK_PREFERENCE' })).toEqual({ success: true, preference: null });
    });

    it('refuses an invalid preference and keeps the stored one', async () => {
      await prefer(BASE_ONLY);
      for (const value of [undefined, 'base', { order: ['solana'], fallback: true }]) {
        expect(await prefer(value)).toEqual({ success: false, error: expect.stringContaining('Invalid network preference') });
      }
      expect(await send({ type: 'GET_NETWORK_PREFERENCE' })).toEqual({ success: true, preference: BASE_ONLY });
    });

    it('reports an invalid stored value, which a new choice replaces', async () => {
      await corrupt();
      expect(await send({ type: 'GET_NETWORK_PREFERENCE' })).toEqual({ success: true, preference: null, invalid: true });
      expect(await prefer(BASE_FIRST)).toEqual({ success: true, preference: BASE_FIRST });
      expect(await send({ type: 'GET_NETWORK_PREFERENCE' })).toEqual({ success: true, preference: BASE_FIRST });
    });

    it.each(['GET_NETWORK_PREFERENCE', 'SET_NETWORK_PREFERENCE', 'GET_PAGE_STATE'])('refuses %s from a page', (type) => {
      const respond = vi.fn();
      const url = 'https://example.com/article';
      handleMessage({ type, preference: BASE_ONLY }, { tab: { id: 1, url }, url } as chrome.runtime.MessageSender, respond);
      expect(respond).toHaveBeenCalledWith({ success: false, error: 'Unauthorized sender' });
    });

    it('is kept when the wallet is imported or replaced', async () => {
      await prefer(BASE_ONLY);
      const imported = await send({ type: 'IMPORT_PRIVATE_KEY', privateKey: 'a'.repeat(64), password: 'test-pw-123' });
      expect(imported['success']).toBe(true);
      expect(await send({ type: 'GET_NETWORK_PREFERENCE' })).toMatchObject({ preference: BASE_ONLY });

      const replaced = await send({ type: 'CREATE_WALLET', password: 'test-pw-123', replaceAddress: imported['address'] });
      expect(replaced['success']).toBe(true);
      expect(await send({ type: 'GET_NETWORK_PREFERENCE' })).toMatchObject({ preference: BASE_ONLY });
    });
  });

  describe('with the fallback on', () => {
    it('shows and pays the preferred network first', async () => {
      facilitatorTakesEverything();
      await prefer(BASE_FIRST);
      await announce(withWallets(SKALE, BASE));

      expect(await popup()).toMatchObject({ network: BASE, canAfford: true, networkPreference: BASE_FIRST });
      expect(await pay()).toMatchObject({ success: true, network: BASE });
      expect(signedOn()).toEqual([BASE]);
    });

    it('still uses a test network before a real one', async () => {
      setBalances(RICH);
      facilitatorTakesEverything();
      await prefer(BASE_FIRST);
      await announce(withWallets(BASE_MAINNET, SKALE));

      expect(await popup()).toMatchObject({ network: SKALE });
    });

    it('uses the other family when the preferred one has no balance', async () => {
      setBalances({ [SKALE]: '1000000' });
      await prefer(BASE_FIRST);
      await announce(withWallets(SKALE, BASE));

      expect(await popup()).toMatchObject({ network: SKALE, canAfford: true });
      expect(await pay()).toMatchObject({ success: true, network: SKALE });
    });

    it('shows the preferred network when none has balance, and names it first', async () => {
      setBalances({});
      await prefer(BASE_FIRST);
      await announce(withWallets(SKALE, BASE));

      const shown = await popup();
      expect(shown).toMatchObject({ network: BASE, canAfford: false });
      expect(shown).not.toHaveProperty('networkProblem');
      expect(Object.keys((await approve(shown))['networkBalances'] as object)).toEqual([BASE, SKALE]);
    });

    it('tries the test networks in the preferred order after the approved one, and no other real one', async () => {
      setBalances({ [SKALE_MAINNET]: '1000000' });
      facilitatorTakesEverything();
      answers['/verify'] = () => json({ isValid: false });
      await prefer(BASE_FIRST);
      await announce(withWallets(SKALE, BASE, SKALE_MAINNET, BASE_MAINNET));
      const shown = await popup();
      expect(shown).toMatchObject({ network: SKALE_MAINNET });

      setBalances(RICH);
      expect(await approve(shown)).toMatchObject({ success: false, approvalNeeded: true });

      expect(signedOn()).toEqual([SKALE_MAINNET, BASE, SKALE]);
    });
  });

  describe('with the fallback off', () => {
    it('only uses the preferred family, even with real money and in the retries', async () => {
      setBalances(RICH);
      facilitatorTakesEverything();
      answers['/verify'] = () => json({ isValid: false });
      await prefer(BASE_ONLY);
      await announce(withWallets(SKALE, SKALE_MAINNET, BASE_MAINNET));

      expect(await popup()).toMatchObject({ network: BASE_MAINNET, canAfford: true });
      expect((await pay())['success']).toBe(false);

      expect(signedOn()).toEqual([BASE_MAINNET]);
      expect(queried()).toEqual([BASE_MAINNET]);
    });

    it('tells the popup that the site does not accept the family, without asking anyone', async () => {
      await prefer(BASE_ONLY);
      await announce([offer(SKALE)]);
      expect(badge()).toEqual(['$', AMBER]);

      const shown = await popup();
      expect(shown).toMatchObject({
        detected: true,
        canAfford: false,
        networkPreference: BASE_ONLY,
        networkProblem: 'not_accepted',
      });
      expect(await popup({ statusOnly: true })).toMatchObject({ networkProblem: 'not_accepted' });
      expect(await approve(shown)).toEqual({
        success: false,
        error: "This site doesn't accept Base, your preferred network.",
      });

      expect(fetchMock).not.toHaveBeenCalled();
      expect(queried()).toEqual([]);
      expect(signed()).toEqual([]);
      expect(toPage()).toEqual([]);
    });

    it('does not ask the facilitator for the wallet of a network it will not use', async () => {
      await prefer(BASE_ONLY);
      await announce([offer(SKALE), offer(BASE, WALLET_A)]);

      expect(await popup()).toMatchObject({ network: BASE });
      expect(callsTo('/supported')).toHaveLength(0);
    });

    it('shows the preferred network when the facilitator has no wallet for it', async () => {
      await prefer(BASE_ONLY);
      await announce([offer(SKALE), offer(BASE)]);

      expect(await popup()).toMatchObject({ network: BASE, canAfford: false });
      expect(signed()).toEqual([]);
    });

    it('only names the balance of the preferred family', async () => {
      setBalances({ [SKALE]: '1000000' });
      await prefer(BASE_ONLY);
      await announce(withWallets(SKALE, BASE));
      expect(badge()).toEqual(['$', AMBER]);

      const refused = await pay();
      expect(refused).toMatchObject({ success: false, error: 'Insufficient balance: have $0.00 USDC, need $0.01 USDC' });
      expect(Object.keys(refused['networkBalances'] as object)).toEqual([BASE]);
    });

    it('refuses an approved network of another family', async () => {
      await prefer(BASE_ONLY);
      await announce(withWallets(SKALE, BASE));
      await chrome.storage.session.set({
        'activePage:1': { ...(await chrome.storage.session.get('activePage:1'))['activePage:1'], network: SKALE },
      });

      const url = 'https://example.com/article';
      expect(await approve({ pageId: 'doc-1', url, price: '10000', network: SKALE, networkPreference: BASE_ONLY }))
        .toEqual({ success: false, error: PAGE_CHANGED });
      expect(signed()).toEqual([]);
    });
  });

  describe('changed while the prompt is open', () => {
    it.each([
      ['set', null, BASE_FIRST],
      ['removed', BASE_ONLY, null],
      ['given a fallback', BASE_ONLY, BASE_FIRST],
    ])('refuses the approval when it was %s', async (_case, before, after) => {
      await prefer(before);
      await announce(withWallets(SKALE, BASE));
      const shown = await popup();
      await prefer(after);

      expect(await approve(shown)).toEqual({ success: false, error: PAGE_CHANGED });
      expect(signed()).toEqual([]);

      facilitatorTakesEverything();
      expect((await pay())['success']).toBe(true);
    });

    it('keeps one preference for the whole payment', async () => {
      facilitatorTakesEverything();
      await announce(withWallets(SKALE, BASE));
      const shown = await popup();
      answers['/verify'] = async () => {
        await prefer(BASE_ONLY);
        return json({ isValid: false });
      };

      expect((await approve(shown))['success']).toBe(false);
      expect(signedOn()).toEqual([SKALE, BASE]);
    });
  });

  describe('auto-pay', () => {
    it('pays on the preferred network', async () => {
      facilitatorTakesEverything();
      await prefer(BASE_FIRST);
      await trust();

      expect(await announce(withWallets(SKALE, BASE))).toMatchObject({ autoPaid: true });
      expect(signedOn()).toEqual([BASE]);
    });

    it('leaves real money to the popup when only that is preferred', async () => {
      setBalances(RICH);
      facilitatorTakesEverything();
      await prefer(BASE_ONLY);
      await trust();

      expect(await announce(withWallets(SKALE, BASE_MAINNET))).toEqual({ success: true });

      expect(signed()).toEqual([]);
      expect(await spentToday()).toBe('0');
      expect(toPage()).toEqual([]);
      expect(badge()).toEqual(['$', PURPLE]);

      expect(await popup()).toMatchObject({ detected: true, network: BASE_MAINNET, canAfford: true });
      expect(await pay()).toMatchObject({ success: true, network: BASE_MAINNET });
    });

    it.each([
      ['the site does not accept the family', () => prefer(BASE_ONLY), 'not_accepted'],
      ['the stored preference is invalid', corrupt, 'invalid_preference'],
    ])('does not pay when %s', async (_case, store, networkProblem) => {
      await store();
      await trust();

      expect(await announce(withWallets(SKALE))).toEqual({ success: true });

      expect(signed()).toEqual([]);
      expect(await spentToday()).toBe('0');
      expect(toPage()).toEqual([]);
      expect(badge()).toEqual(['$', AMBER]);
      expect(await popup()).toMatchObject({ detected: true, networkProblem });
    });
  });

  it('blocks payments while the stored preference is invalid', async () => {
    await corrupt();
    await announce([offer(SKALE)]);
    expect(badge()).toEqual(['$', AMBER]);

    const shown = await popup();
    expect(shown).toMatchObject({ canAfford: false, networkPreference: null, networkProblem: 'invalid_preference' });
    expect(await approve(shown)).toEqual({ success: false, error: expect.stringContaining('Settings') });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(queried()).toEqual([]);
  });

  it('does not report a problem on a page that is already paid', async () => {
    await announce(withWallets(SKALE));
    expect((await pay())['success']).toBe(true);
    await prefer(BASE_ONLY);

    const shown = await popup();
    expect(shown).toMatchObject({ payment: 'paid', network: SKALE });
    expect(shown).not.toHaveProperty('networkProblem');
  });

  it('changes nothing without a preference', async () => {
    await announce(withWallets(BASE, SKALE));

    const shown = await popup();
    expect(shown).toMatchObject({ network: SKALE, networkPreference: null });
    expect(shown).not.toHaveProperty('networkProblem');
    const { networkPreference: _omitted, ...older } = shown;
    expect(await approve(older)).toMatchObject({ success: true, network: SKALE });
  });
});
