import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createStorageMock } from './helpers/storage-mock.js';

// Pages that publish a site key, with the real facilitator client: only the
// network calls, the balances and the signature are replaced.

const local = createStorageMock();
const session = createStorageMock();
const sendToTab = vi.fn().mockResolvedValue(undefined);

vi.stubGlobal('chrome', {
  storage: { local, session },
  runtime: {
    id: 'test-extension-id',
    getURL: (path: string) => `chrome-extension://test-extension-id/${path}`,
    onMessage: { addListener: vi.fn() },
  },
  tabs: { sendMessage: sendToTab, onRemoved: { addListener: vi.fn() } },
  action: { setBadgeText: vi.fn(), setBadgeBackgroundColor: vi.fn() },
});

vi.mock('../src/background/balance.js', () => ({ fetchBalance: vi.fn(), fetchBalances: vi.fn() }));
vi.mock('../src/background/payment-client.js', () => ({
  initializePaymentClient: vi.fn(),
  createSignedPayload: vi.fn(async () => ({})),
}));

import { handleMessage, _resetPageStateForTest } from '../src/background/message-router.js';
import { clearSupportedCache, type PaymentRequirements } from '../src/background/facilitator.js';
import { fetchBalances } from '../src/background/balance.js';
import { createSignedPayload } from '../src/background/payment-client.js';
import { _resetRateLimiterForTest } from '../src/background/auto-pay-rules.js';

const SKALE = 'eip155:324705682';
const BASE = 'eip155:84532';
const SITE_KEY = 'kbr_pub_0123456789abcdefghijABCDEFGHIJ01';
const WALLET_A = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const WALLET_B = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const REFUSED = 'The payment could not be completed. You were not charged.';
const PAGE = 'https://example.com/article';

const kind = (network: string, extra: Record<string, unknown> = {}, scheme = 'exact') =>
  ({ x402Version: 2, scheme, network, extra: { name: 'USD Coin', version: '2', ...extra } });
const offer = (network: string, payTo?: unknown) =>
  ({ scheme: 'exact', network, amount: '10000', ...(payTo === undefined ? {} : { payTo }) });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

type Answer = () => Response | Promise<Response>;
let answers: Record<'/supported' | '/verify' | '/settle', Answer>;
const fetchMock = vi.fn(async (url: string, _options: RequestInit) =>
  answers[new URL(url).pathname as keyof typeof answers]());
const callsTo = (path: string) => fetchMock.mock.calls.filter(([url]) => url.endsWith(path));

function send(message: Record<string, unknown>): Promise<Record<string, unknown>> {
  const url = message['type'] === 'PAGE_HAS_PAPERWALL' ? PAGE : 'chrome-extension://test-extension-id/popup.html';
  return new Promise((resolve) => {
    handleMessage(message, { tab: { id: 1, url }, url } as chrome.runtime.MessageSender, (r) => resolve(r));
  });
}

function announce(
  accepts: Array<Record<string, unknown>>,
  overrides: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  return send({
    type: 'PAGE_HAS_PAPERWALL',
    pageId: 'doc-1',
    origin: 'https://example.com',
    url: PAGE,
    facilitatorUrl: 'https://gateway.kobaru.io',
    price: '10000',
    network: accepts[0]!['network'],
    mode: 'client',
    optimistic: 'false',
    siteKey: SITE_KEY,
    signal: { x402Version: 2, resource: { url: PAGE }, accepts },
    ...overrides,
  });
}

async function pay(): Promise<Record<string, unknown>> {
  const { pageId, url, price, network } = await send({ type: 'GET_PAGE_STATE', tabId: 1 });
  return send({ type: 'SIGN_AND_PAY', tabId: 1, pageId, url, price, network });
}

const signed = (): PaymentRequirements[] =>
  vi.mocked(createSignedPayload).mock.calls.map(([, requirements]) => requirements);
const toPage = () => sendToTab.mock.calls.map((call) => call[1] as Record<string, unknown>);
const history = async () =>
  (await send({ type: 'GET_HISTORY' }))['records'] as Array<{ to: string; status: string; error?: string }>;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function setBalances(raw: Record<string, string>): void {
  vi.mocked(fetchBalances).mockImplementation(async (_address, networks) =>
    new Map(networks.map((network) => [
      network,
      { raw: raw[network] ?? '0', formatted: raw[network] ? '1.00' : '0.00', network, asset: 'USDC', fetchedAt: 0 },
    ])));
}

describe('site key', () => {
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    local._reset();
    session._reset();
    _resetPageStateForTest();
    _resetRateLimiterForTest();
    clearSupportedCache();
    vi.clearAllMocks();
    sendToTab.mockResolvedValue(undefined);
    vi.stubGlobal('fetch', fetchMock);
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    answers = {
      '/supported': () => json({ kinds: [kind(SKALE, { payTo: WALLET_A })] }),
      '/verify': () => json({ isValid: true }),
      '/settle': () => json({ success: true, transaction: '0xabc', network: SKALE, payer: '0x1' }),
    };
    setBalances({ [SKALE]: '1000000', [BASE]: '1000000' });
    await send({ type: 'CREATE_WALLET', password: 'test-pw-123' });
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  describe('detection', () => {
    it('refuses a missing wallet without a site key', async () => {
      for (const siteKey of [undefined, '', 42]) {
        expect(await announce([offer(SKALE)], { siteKey })).toEqual({ success: false, error: 'Invalid payment address' });
      }
    });

    it.each(['', 'not-an-address', null, 42])('refuses the invalid wallet %j even with a site key', async (payTo) => {
      expect(await announce([offer(SKALE), offer(BASE, payTo)])).toEqual({
        success: false,
        error: 'Invalid payment address',
      });
    });

    it('checks the balance of a page without a wallet, and does not contact the facilitator', async () => {
      setBalances({ [BASE]: '1000000' });
      expect(await announce([offer(SKALE), offer(BASE)])).toEqual({ success: true });

      expect(await send({ type: 'GET_PAGE_STATE', tabId: 1 })).toMatchObject({ canAfford: true, network: BASE });
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it('pays the wallet of the site key when the page has none', async () => {
    answers['/supported'] = () => json({ kinds: [kind(SKALE, { payTo: WALLET_A.toLowerCase() })] });
    await announce([offer(SKALE)]);

    expect(await pay()).toMatchObject({ success: true, receipt: { to: WALLET_A } });

    expect(signed()).toEqual([
      expect.objectContaining({ network: SKALE, payTo: WALLET_A, extra: { name: 'USD Coin', version: '2' } }),
    ]);
    expect(callsTo('/supported')).toHaveLength(1);
    for (const [, options] of fetchMock.mock.calls) {
      expect(options.headers).toMatchObject({ Authorization: `Bearer ${SITE_KEY}` });
    }
    expect((await history())[0]).toMatchObject({ to: WALLET_A, status: 'confirmed' });
  });

  it('pays automatically on a trusted site', async () => {
    await send({ type: 'AUTO_PAY_TRUST_SITE', origin: 'https://example.com', maxAmountRaw: '10000' });

    expect(await announce([offer(SKALE)])).toMatchObject({ autoPaid: true });

    expect(signed().map((r) => r.payTo)).toEqual([WALLET_A]);
  });

  it('gives the budget back when an automatic payment is refused', async () => {
    answers['/supported'] = () => json({ error: 'unauthorized' }, 401);
    await send({ type: 'AUTO_PAY_TRUST_SITE', origin: 'https://example.com', maxAmountRaw: '10000' });

    await announce([offer(SKALE)]);

    const rules = (await send({ type: 'GET_AUTO_PAY_RULES' }))['rules'];
    expect(rules).toMatchObject({ dailySpentRaw: '0' });
    expect(toPage()).toEqual([expect.objectContaining({ type: 'PAYMENT_COMPLETE', success: false, error: REFUSED })]);
  });

  it('keeps the wallet of a page that has both', async () => {
    answers['/supported'] = () => json({ kinds: [kind(SKALE, { payTo: WALLET_B })] });
    await announce([offer(SKALE, WALLET_A)]);

    await pay();

    expect(signed()).toEqual([expect.objectContaining({ payTo: WALLET_A, extra: { name: 'USD Coin', version: '2' } })]);
  });

  it('ignores a wallet that the page puts in extra', async () => {
    answers['/supported'] = () => json({ kinds: [kind(SKALE)] });
    await announce([{ ...offer(SKALE), extra: { payTo: WALLET_B } }]);

    expect(await pay()).toEqual({ success: false, error: REFUSED });
    expect(signed()).toEqual([]);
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

      expect(await pay()).toMatchObject({ success: false, error: 'Insufficient balance: have 0.00, need 0.01' });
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
      expect(callsTo('/supported')).toHaveLength(1);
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
    expect(callsTo('/supported').map(([, options]) => options.cache)).toEqual(['no-store', 'no-store']);
  });

  it('still caches /supported for pages without a site key', async () => {
    for (const pageId of ['doc-1', 'doc-2']) {
      await announce([offer(SKALE, WALLET_A)], { pageId, siteKey: undefined });
      expect((await pay()).success).toBe(true);
    }

    expect(callsTo('/supported')).toHaveLength(1);
  });

  describe('refusals', () => {
    const refusals = (['/supported', '/verify', '/settle'] as const).flatMap((path) =>
      [401, 403, 429, 503].map((status) => [path, status] as const));

    it.each(refusals)('hides the reason when %s answers %i', async (path, status) => {
      answers[path] = () => json({ error: 'internal_reason', errorReason: 'internal_reason' }, status);
      await announce([offer(SKALE)]);

      expect(await pay()).toEqual({ success: false, error: REFUSED });
      await flush();

      expect(toPage()).toEqual([expect.objectContaining({ type: 'PAYMENT_COMPLETE', success: false, error: REFUSED })]);
      const logged = JSON.stringify(consoleError.mock.calls);
      expect(logged).toMatch(/internal_reason|Unauthorized|rate limit/);
      const { privateKey } = await session.get('privateKey') as { privateKey: string };
      expect(logged).not.toContain(privateKey);
    });

    it('hides the reason of a failed verification', async () => {
      answers['/verify'] = () => json({ isValid: false, invalidReason: 'site_key_recipient_mismatch' });
      await announce([offer(SKALE)]);

      expect(await pay()).toEqual({ success: false, error: REFUSED });
      await flush();

      expect(toPage()).toEqual([expect.objectContaining({ type: 'PAYMENT_COMPLETE', error: REFUSED })]);
      expect(JSON.stringify(consoleError.mock.calls)).toContain('site_key_recipient_mismatch');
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
      error: 'Insufficient balance: have 0.00, need 0.01',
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
});
