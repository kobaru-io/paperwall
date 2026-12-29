import { beforeEach, describe, it, expect, vi } from 'vitest';
import {
  BASE, BASE_MAINNET, SKALE, SKALE_MAINNET, WALLET_A, WALLET_B,
  announce, answers, callsTo, history, json, kind, offer, popup, send, setBalances, setUpPublisherKeyTests, signed, toPage,
} from './helpers/publisher-key-setup.js';

// What the reader approved, against a preference that changes or cannot be read.

const BASE_FIRST = { order: ['base'], fallback: true };
const BASE_ONLY = { order: ['base'], fallback: false };
const PAGE_CHANGED = 'This page changed. Open Paperwall again to see what you are paying for.';
const NETWORKS = [SKALE, BASE, SKALE_MAINNET, BASE_MAINNET];
const RICH = Object.fromEntries(NETWORKS.map((network) => [network, '1000000']));

const prefer = (preference: unknown) => send({ type: 'SET_NETWORK_PREFERENCE', preference });
const announceOn = (...networks: string[]) => announce(networks.map((network) => offer(network, WALLET_A)));
const approve = (shown: Record<string, unknown>) => send({ ...shown, type: 'SIGN_AND_PAY', tabId: 1 });
const signedOn = () => signed().map((requirements) => requirements.network);

/** Runs `change` while the facilitator of the page is answering `path`. */
function changeDuring(path: '/supported' | '/verify', change: () => Promise<unknown>): void {
  const answer = answers[path];
  answers[path] = async () => change().then(answer);
}

describe('approval under a preferred network', () => {
  setUpPublisherKeyTests();

  it('refuses an approval when only the order of the preference changed', async () => {
    await prefer({ order: ['skale'], fallback: true });
    await announceOn(SKALE, BASE);
    const shown = await popup();
    await prefer(BASE_FIRST);

    expect(await approve(shown)).toEqual({ success: false, error: PAGE_CHANGED });
    expect(signed()).toEqual([]);
  });

  it('signs nothing when the preference cannot be read, and pays once it can', async () => {
    await announceOn(SKALE);
    const shown = await popup();
    const read = vi.mocked(chrome.storage.local.get);
    read.mockImplementationOnce(() => Promise.reject(new Error('Storage failed')));

    expect(await approve(shown)).toEqual({ success: false, error: 'Storage failed' });
    expect(read).toHaveBeenLastCalledWith('networkPreference');
    expect(signed()).toEqual([]);

    expect(await approve(shown)).toMatchObject({ success: true, network: SKALE });
  });

  describe('on a facilitator that takes every network', () => {
    beforeEach(() => {
      answers['/supported'] = () => json({ kinds: NETWORKS.map((network) => kind(network, { payTo: WALLET_B })) });
    });

    it.each([
      ['only', BASE_ONLY],
      ['first', BASE_FIRST],
    ])('never signs real money after a test network was approved, with Base %s', async (_case, preference) => {
      setBalances(RICH);
      answers['/verify'] = () => json({ isValid: false });
      await prefer(preference);
      await announceOn(BASE_MAINNET, BASE);

      expect((await approve(await popup()))['success']).toBe(false);
      expect(signedOn()).toEqual([BASE]);
    });

    describe.each([
      ['rules the network out', () => prefer(BASE_ONLY)],
      ['is invalid', () => chrome.storage.local.set({ networkPreference: 'base' })],
    ])('when a value saved during the payment %s', (_case, change) => {
      it('does not settle what the reader approved', async () => {
        await announceOn(SKALE, BASE);
        const shown = await popup();
        changeDuring('/verify', change);

        expect(await approve(shown)).toEqual({ success: false, error: PAGE_CHANGED });
        expect(signedOn()).toEqual([SKALE]);
        expect(callsTo('/settle')).toHaveLength(0);
        expect(toPage()).toEqual([]);
        expect(await history()).toEqual([]);
        expect((await popup())['payment']).toBeUndefined();
      });

      it('gives the auto-pay budget back without signing', async () => {
        changeDuring('/supported', change);
        await send({ type: 'AUTO_PAY_TRUST_SITE', origin: 'https://example.com', maxAmountRaw: '10000' });

        expect(await announceOn(SKALE, BASE)).toEqual({ success: true });
        expect(callsTo('/supported')).toHaveLength(1);
        expect(signed()).toEqual([]);
        expect(toPage()).toEqual([]);
        expect(await send({ type: 'GET_AUTO_PAY_RULES' })).toMatchObject({ rules: { dailySpentRaw: '0' } });
      });
    });

    it('stops at a network that was ruled out instead of trying the one after it', async () => {
      setBalances({ [SKALE_MAINNET]: '1000000' });
      answers['/verify'] = () => json({ isValid: false });
      await prefer(BASE_FIRST);
      await announceOn(...NETWORKS);
      const shown = await popup();
      setBalances(RICH);
      changeDuring('/verify', () => prefer({ order: ['skale'], fallback: false }));

      expect(await approve(shown)).toEqual({ success: false, error: PAGE_CHANGED });
      expect(signedOn()).toEqual([SKALE_MAINNET]);
    });
  });
});
