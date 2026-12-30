import { beforeEach, afterEach, vi } from 'vitest';
import { createStorageMock } from './storage-mock.js';

// Pages that publish a publisher key, with the real facilitator client: only the
// network calls, the balances and the signature are replaced.

const local = createStorageMock();
export const session = createStorageMock();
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

vi.mock('../../src/background/balance.js', () => ({
  fetchBalance: vi.fn(),
  fetchBalances: vi.fn(),
  clearBalanceCache: vi.fn(),
}));
vi.mock('../../src/background/payment-client.js', () => ({
  initializePaymentClient: vi.fn(),
  createSignedPayload: vi.fn(async () => ({})),
}));

import { handleMessage, _resetPageStateForTest } from '../../src/background/message-router.js';
import { clearSupportedCache, type PaymentRequirements } from '../../src/background/facilitator.js';
import { fetchBalances } from '../../src/background/balance.js';
import { createSignedPayload } from '../../src/background/payment-client.js';
import { _resetRateLimiterForTest } from '../../src/background/auto-pay-rules.js';

export const SKALE = 'eip155:324705682';
export const BASE = 'eip155:84532';
export const SKALE_MAINNET = 'eip155:1187947933';
export const BASE_MAINNET = 'eip155:8453';
export const PUBLISHER_KEY = 'kbr_pub_0123456789abcdefghijABCDEFGHIJ01';
export const WALLET_A = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
export const WALLET_B = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
export const REFUSED = 'The payment could not be completed. You were not charged.';
/** The same for a payment that was signed for a real network. */
export const REFUSED_REAL =
  'The payment could not be completed, but it may still go through for up to 10 minutes. Check your balance before paying again.';
const PAGE = 'https://example.com/article';

export const kind = (network: string, extra: Record<string, unknown> = {}, scheme = 'exact') =>
  ({ x402Version: 2, scheme, network, extra: { name: 'USD Coin', version: '2', ...extra } });
export const offer = (network: string, payTo?: unknown) =>
  ({ scheme: 'exact', network, amount: '10000', ...(payTo === undefined ? {} : { payTo }) });
export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

export type Answer = () => Response | Promise<Response>;
const working: Record<'/supported' | '/verify' | '/settle', Answer> = {
  '/supported': () => json({ kinds: [kind(SKALE, { payTo: WALLET_A })] }),
  '/verify': () => json({ isValid: true }),
  '/settle': () => json({ success: true, transaction: '0xabc', network: SKALE, payer: '0x1' }),
};
/** What the facilitator answers. Every test starts with a working one. */
export const answers = { ...working };
export const fetchMock = vi.fn(async (url: string, _options: RequestInit) =>
  answers[new URL(url).pathname as keyof typeof answers]());
export const callsTo = (path: string) => fetchMock.mock.calls.filter(([url]) => url.endsWith(path));

export function send(message: Record<string, unknown>): Promise<Record<string, unknown>> {
  const url = message['type'] === 'PAGE_HAS_PAPERWALL' ? PAGE : 'chrome-extension://test-extension-id/popup.html';
  return new Promise((resolve) => {
    handleMessage(message, { tab: { id: 1, url }, url } as chrome.runtime.MessageSender, (r) => resolve(r));
  });
}

export function announce(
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
    publisherKey: PUBLISHER_KEY,
    signal: { x402Version: 2, resource: { url: PAGE }, accepts },
    ...overrides,
  });
}

export const popup = (extra: Record<string, unknown> = {}) => send({ type: 'GET_PAGE_STATE', tabId: 1, ...extra });

export async function pay(): Promise<Record<string, unknown>> {
  const { pageId, url, price, network } = await popup();
  return send({ type: 'SIGN_AND_PAY', tabId: 1, pageId, url, price, network });
}

export const signed = (): PaymentRequirements[] =>
  vi.mocked(createSignedPayload).mock.calls.map(([, requirements]) => requirements);
export const toPage = () => sendToTab.mock.calls.map((call) => call[1] as Record<string, unknown>);
export const history = async () =>
  (await send({ type: 'GET_HISTORY' }))['records'] as Array<{ to: string; status: string; error?: string }>;
export const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

export function setBalances(raw: Record<string, string>): void {
  vi.mocked(fetchBalances).mockImplementation(async (_address, networks) =>
    new Map(networks.map((network) => [
      network,
      { raw: raw[network] ?? '0', formatted: raw[network] ? '1.00' : '0.00', network, asset: 'USDC', fetchedAt: 0 },
    ])));
}

/** Resets the extension before each test, with an unlocked wallet that can pay. */
export function setUpPublisherKeyTests(): void {
  beforeEach(async () => {
    local._reset();
    session._reset();
    _resetPageStateForTest();
    _resetRateLimiterForTest();
    clearSupportedCache();
    vi.clearAllMocks();
    sendToTab.mockResolvedValue(undefined);
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    Object.assign(answers, working);
    setBalances({ [SKALE]: '1000000', [BASE]: '1000000' });
    await send({ type: 'CREATE_WALLET', password: 'test-pw-123' });
  });

  afterEach(() => {
    vi.mocked(console.error).mockRestore();
    vi.mocked(console.warn).mockRestore();
  });
}
