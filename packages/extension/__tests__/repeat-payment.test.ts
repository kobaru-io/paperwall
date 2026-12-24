import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createStorageMock } from './helpers/storage-mock.js';

// Guards against charging a reader twice for the same page.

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

vi.mock('../src/background/facilitator.js', () => ({
  getSupported: vi.fn(),
  settle: vi.fn(),
  verify: vi.fn(),
}));
vi.mock('../src/background/balance.js', () => ({ fetchBalance: vi.fn(), fetchBalances: vi.fn() }));
vi.mock('../src/background/payment-client.js', () => ({
  initializePaymentClient: vi.fn(),
  createSignedPayload: vi.fn(async () => ({})),
}));

import { handleMessage, _resetPageStateForTest } from '../src/background/message-router.js';
import { getSupported, settle, verify } from '../src/background/facilitator.js';
import { fetchBalance, fetchBalances } from '../src/background/balance.js';
import { _resetRateLimiterForTest } from '../src/background/auto-pay-rules.js';

const SKALE = 'eip155:324705682';
const BASE = 'eip155:84532';
const URL_A = 'https://example.com/article';

function send(message: Record<string, unknown>): Promise<Record<string, unknown>> {
  const fromPage = message['type'] === 'PAGE_HAS_PAPERWALL' || message['type'] === 'PAGE_LEFT';
  const url = fromPage ? ((message['url'] as string) ?? URL_A) : 'chrome-extension://test-extension-id/popup.html';
  return new Promise((resolve) => {
    handleMessage(
      message,
      { tab: { id: 1, url }, url } as chrome.runtime.MessageSender,
      (response) => resolve(response),
    );
  });
}

function announce(overrides: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return send({
    type: 'PAGE_HAS_PAPERWALL',
    pageId: 'doc-1',
    requestId: 'sdk-1',
    origin: 'https://example.com',
    url: URL_A,
    facilitatorUrl: 'https://gateway.kobaru.io',
    price: '10000',
    network: SKALE,
    mode: 'client',
    optimistic: 'true',
    signal: {
      x402Version: 2,
      resource: { url: URL_A },
      accepts: [SKALE, BASE].map((network) => ({
        scheme: 'exact',
        network,
        amount: '10000',
        payTo: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
        asset: network === SKALE
          ? '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD'
          : '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
      })),
    },
    ...overrides,
  });
}

const pay = () => send({ type: 'SIGN_AND_PAY', tabId: 1 });
const pageState = () => send({ type: 'GET_PAGE_STATE', tabId: 1 });
const settled = { success: true, transaction: '0xabc', network: SKALE, payer: '0x1' };
const sentToTab = (type: string) =>
  sendToTab.mock.calls.map((call) => call[1] as Record<string, unknown>).filter((m) => m['type'] === type);
const timeout = () => new DOMException('The operation was aborted.', 'AbortError');

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('repeat payments', () => {
  beforeEach(async () => {
    local._reset();
    session._reset();
    _resetPageStateForTest();
    _resetRateLimiterForTest();
    vi.clearAllMocks();
    const balance = { raw: '1000000', formatted: '1.00', network: SKALE, asset: 'USDC', fetchedAt: 0 };
    vi.mocked(fetchBalance).mockResolvedValue(balance);
    vi.mocked(fetchBalances).mockImplementation(async (_address, networks) =>
      new Map(networks.map((network) => [network, { ...balance, network }])));
    vi.mocked(getSupported).mockResolvedValue({
      kinds: [SKALE, BASE].map((network) => ({ x402Version: 2, scheme: 'exact', network, extra: {} })),
    } as unknown as Awaited<ReturnType<typeof getSupported>>);
    vi.mocked(verify).mockResolvedValue({ isValid: true } as Awaited<ReturnType<typeof verify>>);
    vi.mocked(settle).mockReset().mockResolvedValue(settled as Awaited<ReturnType<typeof settle>>);
    await send({ type: 'CREATE_WALLET', password: 'test-pw-123' });
  });

  it.each(['true', 'false'])('refuses a second payment for the same page (optimistic=%s)', async (optimistic) => {
    await announce({ optimistic });
    expect((await pay()).success).toBe(true);
    await flush();

    expect(await pay()).toEqual({ success: false, error: 'This page is already paid' });
    expect((await pageState())['paid']).toBe(true);
    expect(settle).toHaveBeenCalledTimes(1);
  });

  it('asks for payment again on a new load of the page', async () => {
    await announce();
    await pay();
    await flush();

    await announce({ pageId: 'doc-2' });

    expect((await pageState())['paid']).toBe(false);
  });

  it('does not auto-pay again when the SDK of a paid page re-mounts', async () => {
    await send({ type: 'AUTO_PAY_TRUST_SITE', origin: 'https://example.com', maxAmountRaw: '10000' });
    expect(await announce()).toMatchObject({ autoPaid: true });
    await flush();
    const spent = (await send({ type: 'GET_AUTO_PAY_RULES' }))['rules'];

    expect(await announce({ requestId: 'sdk-2' })).toMatchObject({ alreadyPaid: true });

    expect(settle).toHaveBeenCalledTimes(1);
    expect((await send({ type: 'GET_AUTO_PAY_RULES' }))['rules']).toEqual(spent);
    expect(sentToTab('PAYMENT_CONFIRMED').at(-1)).toMatchObject({
      requestId: 'sdk-2',
      receipt: { txHash: '0xabc' },
    });
  });

  it('does not charge a page the content script reports as paid', async () => {
    await send({ type: 'AUTO_PAY_TRUST_SITE', origin: 'https://example.com', maxAmountRaw: '10000' });

    expect(await announce({ paid: true })).toMatchObject({ alreadyPaid: true });

    expect(settle).not.toHaveBeenCalled();
  });

  it('answers with the request ID of the SDK', async () => {
    await announce();
    await pay();
    await flush();

    expect(sentToTab('PAYMENT_OPTIMISTIC').map((m) => m['requestId'])).toEqual(['sdk-1']);
    expect(sentToTab('PAYMENT_CONFIRMED').map((m) => m['requestId'])).toEqual(['sdk-1']);
  });

  it('allows another try after a rejected settlement', async () => {
    vi.mocked(settle).mockRejectedValueOnce(new Error('Settlement rejected'));
    await announce();
    await pay();
    await flush();

    expect((await pageState())['paid']).toBe(false);
    expect((await pay()).success).toBe(true);
  });

  it('keeps an optimistic payment as paid when the settlement times out', async () => {
    vi.mocked(settle).mockRejectedValueOnce(timeout());
    await announce();
    await pay();
    await flush();

    expect(await pay()).toMatchObject({ success: false, error: 'This page is already paid' });
  });

  it('does not try another network after a settlement timeout', async () => {
    vi.mocked(settle).mockRejectedValueOnce(timeout());
    await announce({ optimistic: 'false' });

    const response = await pay();

    expect(response['success']).toBe(false);
    expect(response['error']).toContain('did not answer in time');
    expect(settle).toHaveBeenCalledTimes(1);
  });

  it('does not try another network when a settled payment cannot be saved', async () => {
    await announce({ optimistic: 'false' });
    vi.mocked(settle).mockImplementationOnce(async () => {
      local.set.mockRejectedValueOnce(new Error('Disk full'));
      return settled as Awaited<ReturnType<typeof settle>>;
    });

    expect((await pay()).success).toBe(true);
    expect(settle).toHaveBeenCalledTimes(1);
    expect((await pageState())['paid']).toBe(true);
  });

  it('stops reporting the page after the reader leaves it', async () => {
    await announce();
    await send({ type: 'PAGE_LEFT', pageId: 'doc-1' });

    expect(await pageState()).toEqual({ success: true, detected: false });
    expect((await pay())['error']).toBe('No Paperwall page detected for this tab');
  });
});
