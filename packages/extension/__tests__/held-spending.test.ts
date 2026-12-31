import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BASE_MAINNET, SKALE, SKALE_MAINNET, WALLET_A,
  announce, answers, fetchMock, flush, json, kind, offer, popup, send, setBalances, setUpPublisherKeyTests, signed, toPage,
} from './helpers/publisher-key-setup.js';
import { getNetwork } from '../src/shared/constants.js';
import type { AutoPayRules } from '../src/shared/auto-pay-types.js';
import { createSignedPayload } from '../src/background/payment-client.js';
import { releaseExpiredHolds } from '../src/background/held-spending.js';
import { deductSpending } from '../src/background/auto-pay-storage.js';
import { _resetRateLimiterForTest } from '../src/background/auto-pay-rules.js';

// A refused payment that was signed for a real network can still be charged, so
// its budget comes back only when the chain shows that it never will be.

const PRICE = 10_000;
const SITE = 'https://example.com';
const START = Date.UTC(2026, 5, 10, 12);
const MINUTE = 60_000;
/** The 5 minutes of an authorization, and the 5 that the check waits after them. */
const OVER = 10 * MINUTE;
const WORD = (value: number) => `0x${String(value).padStart(64, '0')}`;

/** What the RPC of the networks answers. */
const chain = {
  /** Difference between the clock of the chain and the one of the reader. */
  lagMs: 0,
  used: new Set<string>(),
  /** Host of a network that does not answer. */
  down: '',
  answer: undefined as ((method: string) => Response | Promise<Response>) | undefined,
};
const rpcHosts = [SKALE_MAINNET, BASE_MAINNET].map((network) => new URL(getNetwork(network).rpcUrl).host);
const rpcCalls = () => fetchMock.mock.calls
  .filter(([url]) => rpcHosts.includes(new URL(url).host))
  .map(([url, options]) => ({ url, ...JSON.parse(String(options.body)) as { method: string; params: unknown[] } }));

function answerRpc(options: RequestInit): Response | Promise<Response> {
  const { method, params } = JSON.parse(String(options.body)) as { method: string; params: [{ data: string }] };
  if (chain.answer) return chain.answer(method);
  if (method === 'eth_getBlockByNumber') {
    const timestamp = Math.floor((Date.now() - chain.lagMs) / 1000);
    return json({ result: { number: '0x64', timestamp: `0x${timestamp.toString(16)}` } });
  }
  const nonce = `0x${params[0].data.slice(-64)}`;
  return json({ result: WORD(chain.used.has(nonce) ? 1 : 0) });
}

/** Read from the storage, because the message also starts a check. */
const rules = async () => (await chrome.storage.local.get('autoPayRules'))['autoPayRules'] as AutoPayRules;
async function spent(): Promise<{ daily: number; monthly: number; site: number; held: number }> {
  const { dailySpentRaw, monthlySpentRaw, sites, held = [] } = await rules();
  return {
    daily: Number(dailySpentRaw), monthly: Number(monthlySpentRaw),
    site: Number(sites[SITE]?.monthlySpentRaw ?? 0), held: held.length,
  };
}
const counted = (amount: number, held: number) => ({ daily: amount, monthly: amount, site: amount, held });
const nonces = async () => ((await rules()).held ?? []).map(({ authorization }) => authorization.nonce);
const wait = (ms: number) => vi.setSystemTime(Date.now() + ms);

let pages = 0;
/** Opens the page again, as a reload does. */
const visit = (network = SKALE_MAINNET, overrides: Record<string, unknown> = {}) =>
  announce([offer(network, WALLET_A)], { pageId: `reload-${++pages}`, ...overrides });
const refuse = () => { answers['/settle'] = () => json({ success: false, errorReason: 'refused' }); };

/** A network that answers everything but the state of the authorization. */
const stateAnswer = (answer: () => Response) => (method: string) =>
  method === 'eth_call' ? answer() : json({ result: { number: '0x64', timestamp: '0xffffffff' } });

describe('budget of a refused auto-pay', () => {
  setUpPublisherKeyTests();
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START });
    Object.assign(chain, { lagMs: 0, used: new Set(), down: '', answer: undefined });
    const facilitator = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url, options) => {
      const { host } = new URL(url);
      if (host === chain.down) throw new TypeError('Failed to fetch');
      return rpcHosts.includes(host) ? answerRpc(options) : facilitator(url, options);
    });
    restoreFetch = () => fetchMock.mockImplementation(facilitator);
    let nonce = 0;
    vi.mocked(createSignedPayload).mockImplementation(async (_resource, { maxTimeoutSeconds }) => ({
      x402Version: 2,
      payload: {
        authorization: {
          from: WALLET_A,
          nonce: WORD(++nonce),
          validBefore: String(Math.floor(Date.now() / 1000) + maxTimeoutSeconds),
        },
      },
    }) as never);
    answers['/supported'] = () => json({ kinds: [SKALE, SKALE_MAINNET, BASE_MAINNET].map((network) => kind(network)) });
    setBalances({ [SKALE_MAINNET]: '1000000' });
    await send({ type: 'AUTO_PAY_INIT_DEFAULTS', dailyLimitRaw: '2000000', monthlyLimitRaw: '20000000', defaultSiteBudgetRaw: '500000' });
    await send({ type: 'AUTO_PAY_TRUST_SITE', origin: SITE, maxAmountRaw: String(PRICE) });
    refuse();
  });
  afterEach(() => {
    restoreFetch();
    vi.mocked(createSignedPayload).mockImplementation(async () => ({}) as never);
    vi.useRealTimers();
  });
  let restoreFetch = () => {};

  it('never lets a site collect signatures above the limit', async () => {
    await send({ type: 'AUTO_PAY_UPDATE_GLOBALS', dailyLimitRaw: String(3 * PRICE) });
    for (let i = 0; i < 5; i++) await visit();

    expect(signed()).toHaveLength(3);
    expect(await spent()).toEqual(counted(3 * PRICE, 3));
    expect(await popup()).toMatchObject({ autoPayReason: 'Global daily budget exceeded' });
  });

  it.each(['verify', 'settle', 'optimistic settle'])('is held after a refusal at %s', async (step) => {
    if (step === 'verify') answers['/verify'] = () => json({ isValid: false, invalidReason: 'refused' });
    await visit(SKALE_MAINNET, { optimistic: String(step === 'optimistic settle') });
    if (step === 'optimistic settle') {
      await vi.waitFor(() => expect(toPage().at(-1)).toMatchObject({ type: 'PAYMENT_SETTLE_FAILED' }));
      await flush();
    }

    expect(await spent()).toEqual(counted(PRICE, 1));
    expect((await rules()).held).toEqual([{
      origin: SITE,
      amountRaw: String(PRICE),
      deductedAt: START,
      authorization: { network: SKALE_MAINNET, from: WALLET_A, nonce: WORD(1), validBefore: START / 1000 + 300 },
    }]);
  });

  it('comes back once the authorization expired without being used', async () => {
    await visit();
    wait(OVER - 1000);
    await releaseExpiredHolds();
    expect(rpcCalls()).toEqual([]);
    expect(await spent()).toEqual(counted(PRICE, 1));

    wait(1000);
    await releaseExpiredHolds();
    expect(await spent()).toEqual(counted(0, 0));
    expect(rpcCalls().map(({ method }) => method)).toEqual(['eth_getBlockByNumber', 'eth_call']);
    expect(rpcCalls()[1]!.params).toEqual([
      {
        to: getNetwork(SKALE_MAINNET).usdcAddress,
        data: `0xe94a0102${WALLET_A.slice(2).toLowerCase().padStart(64, '0')}${WORD(1).slice(2)}`,
      },
      '0x64',
    ]);
  });

  it('stays spent when the site charged it after the refusal', async () => {
    await visit();
    await visit();
    chain.used.add((await nonces())[0]!);
    wait(OVER);
    await releaseExpiredHolds();

    expect(await spent()).toEqual(counted(PRICE, 0));
  });

  it('waits for the clock of the chain, not the one of the reader', async () => {
    await visit();
    chain.lagMs = 1000;
    wait(OVER);
    await releaseExpiredHolds();
    expect(await spent()).toEqual(counted(PRICE, 1));

    chain.lagMs = 0;
    await releaseExpiredHolds();
    expect(await spent()).toEqual(counted(0, 0));
  });

  it.each<[string, (method: string) => Response | Promise<Response>]>([
    ['cannot be reached', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['answers with an error', () => json({ error: { message: 'busy' } })],
    ['answers null', () => json(null)],
    ['answers with a failed status', stateAnswer(() => json({ result: WORD(0) }, 500))],
    ['answers an empty state', stateAnswer(() => json({ result: '0x' }))],
    ['answers a null state', stateAnswer(() => json({ result: null }))],
  ])('stays held while the network %s', async (_case, answer) => {
    await visit();
    wait(OVER);
    chain.answer = answer;
    await releaseExpiredHolds();
    expect(await spent()).toEqual(counted(PRICE, 1));

    chain.answer = undefined;
    await releaseExpiredHolds();
    expect(await spent()).toEqual(counted(0, 0));
  });

  it('comes back when a page is opened and when the limits are read', async () => {
    await visit();
    wait(OVER);
    // Too expensive for auto-pay, so this visit signs nothing
    await announce([{ ...offer(SKALE_MAINNET, WALLET_A), amount: '20000' }], { pageId: 'doc-2', price: '20000' });
    await vi.waitFor(async () => expect(await spent()).toEqual(counted(0, 0)));

    await visit();
    wait(OVER);
    await send({ type: 'GET_AUTO_PAY_RULES' });
    await vi.waitFor(async () => expect(await spent()).toEqual(counted(0, 0)));
  });

  it('is given back once when two checks run together', async () => {
    await visit();
    await visit();
    chain.used.add((await nonces())[0]!);
    wait(OVER);
    await Promise.all([releaseExpiredHolds(), releaseExpiredHolds()]);

    expect(await spent()).toEqual(counted(PRICE, 0));
  });

  it.each([
    // The month still counts both payments, and gets the first one back
    ['day', START, START + 25 * 60 * MINUTE],
    ['month', Date.UTC(2026, 5, 30, 23, 58), Date.UTC(2026, 6, 2)],
  ])('is not taken from the spending of a later %s', async (_period, before, after) => {
    vi.setSystemTime(before);
    await visit();
    vi.setSystemTime(after);
    answers['/settle'] = () => json({ success: true, transaction: '0xabc' });
    chain.answer = () => json({}, 500);
    await visit();
    chain.answer = undefined;
    await releaseExpiredHolds();

    expect(await spent()).toEqual(counted(PRICE, 0));
  });

  it('is not taken from a later month by a payment that was never signed', async () => {
    vi.setSystemTime(Date.UTC(2026, 5, 30, 23, 59, 50));
    let fail: (() => void) | undefined;
    answers['/supported'] = () => new Promise((resolve) => { fail = () => resolve(json({}, 500)); });
    const late = visit();
    await vi.waitFor(() => expect(fail).toBeDefined());

    vi.setSystemTime(Date.UTC(2026, 6, 1, 0, 0, 5));
    await deductSpending(SITE, String(2 * PRICE));
    fail!();
    await late;

    expect(signed()).toEqual([]);
    // The day is not over, so it counted the late payment and gives it back
    expect(await spent()).toEqual(counted(2 * PRICE, 0));
  });

  it.each<[string, () => Promise<unknown>]>([
    ['the network was ruled out', () => send({ type: 'SET_NETWORK_PREFERENCE', preference: { order: ['base'], fallback: false } })],
    ['the page was left', () => send({ type: 'PAGE_LEFT', pageId: `reload-${pages}` })],
  ])('is held when %s after /verify got the signature', async (_case, change) => {
    answers['/verify'] = async () => {
      expect(await change()).toMatchObject({ success: true });
      return json({ isValid: true });
    };
    await visit();

    expect(signed()).toHaveLength(1);
    expect(await spent()).toEqual(counted(PRICE, 1));
  });

  it('asks each network about its own payments', async () => {
    await visit(SKALE_MAINNET);
    setBalances({ [BASE_MAINNET]: '1000000' });
    await visit(BASE_MAINNET);
    chain.used.add((await nonces())[1]!);
    wait(OVER);
    await releaseExpiredHolds();

    const states = rpcCalls().filter(({ method }) => method === 'eth_call');
    expect(states.map(({ url, params }) => [url, (params[0] as { to: string }).to])).toEqual(
      [SKALE_MAINNET, BASE_MAINNET].map((network) => [getNetwork(network).rpcUrl, getNetwork(network).usdcAddress]));
    expect(await spent()).toEqual(counted(PRICE, 0));
  });

  it('comes back on one network while the other does not answer', async () => {
    await visit(SKALE_MAINNET);
    setBalances({ [BASE_MAINNET]: '1000000' });
    await visit(BASE_MAINNET);
    wait(OVER);
    chain.down = new URL(getNetwork(SKALE_MAINNET).rpcUrl).host;
    await releaseExpiredHolds();

    expect(await spent()).toEqual(counted(PRICE, 1));
    expect((await rules()).held).toMatchObject([{ authorization: { network: SKALE_MAINNET } }]);
  });

  it('comes back at once when nothing was signed or only for a test network', async () => {
    vi.mocked(createSignedPayload).mockRejectedValueOnce(new Error('Signing failed'));
    await visit();
    expect(await spent()).toEqual(counted(0, 0));

    setBalances({ [SKALE]: '1000000' });
    await visit(SKALE);
    expect(signed().at(-1)).toMatchObject({ network: SKALE });
    expect(await spent()).toEqual(counted(0, 0));
  });

  it('stays spent when what was signed cannot be checked', async () => {
    vi.mocked(createSignedPayload).mockResolvedValueOnce({ payload: { permit2Authorization: {} } } as never);
    await visit();

    expect(await spent()).toEqual(counted(PRICE, 0));
  });

  it('holds a limited number of payments and leaves the others spent', async () => {
    await send({ type: 'AUTO_PAY_UPDATE_SITE', origin: SITE, monthlyBudgetRaw: '2000000' });
    for (let i = 0; i < 101; i++) {
      _resetRateLimiterForTest();
      await visit();
    }
    expect(await spent()).toEqual(counted(101 * PRICE, 100));

    wait(OVER);
    await releaseExpiredHolds();
    expect(await spent()).toEqual(counted(PRICE, 0));
  });
});
