import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createStorageMock } from './helpers/storage-mock.js';

// Guards against charging a reader twice for the same page.

const local = createStorageMock();
const session = createStorageMock();
const tabClosed: Array<(tabId: number) => void> = [];
const sendToTab = vi.fn().mockResolvedValue(undefined);

vi.stubGlobal('chrome', {
  storage: { local, session },
  runtime: {
    id: 'test-extension-id',
    getURL: (path: string) => `chrome-extension://test-extension-id/${path}`,
    onMessage: { addListener: vi.fn() },
  },
  tabs: {
    sendMessage: sendToTab,
    onRemoved: { addListener: vi.fn((listener: (tabId: number) => void) => tabClosed.push(listener)) },
  },
  action: { setBadgeText: vi.fn(), setBadgeBackgroundColor: vi.fn() },
});

vi.mock('../src/background/facilitator.js', () => ({
  getSupported: vi.fn(),
  settle: vi.fn(),
  verify: vi.fn(),
}));
vi.mock('../src/background/balance.js', () => ({
  fetchBalance: vi.fn(),
  fetchBalances: vi.fn(),
  clearBalanceCache: vi.fn(),
}));
vi.mock('../src/background/payment-client.js', () => ({
  initializePaymentClient: vi.fn(),
  createSignedPayload: vi.fn(async () => ({})),
}));

import {
  handleMessage,
  recoverPendingPayments,
  registerMessageRouter,
  _resetPageStateForTest,
} from '../src/background/message-router.js';
import { getSupported, settle, verify } from '../src/background/facilitator.js';
import { fetchBalance, fetchBalances } from '../src/background/balance.js';
import { _resetRateLimiterForTest } from '../src/background/auto-pay-rules.js';
import { deductSpending, refundSpending } from '../src/background/auto-pay-storage.js';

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

const pageState = () => send({ type: 'GET_PAGE_STATE', tabId: 1 });
// Approves whatever the popup would show now
async function pay(): Promise<Record<string, unknown>> {
  const { pageId = 'doc-1', url = URL_A, price = '10000', network = SKALE } = await pageState();
  return send({ type: 'SIGN_AND_PAY', tabId: 1, pageId, url, price, network });
}
const settled = { success: true, transaction: '0xabc', network: SKALE, payer: '0x1' };
const sentToTab = (type: string) =>
  sendToTab.mock.calls.map((call) => call[1] as Record<string, unknown>).filter((m) => m['type'] === type);
// Same name as the error settle() throws when the answer is not clear
const unclear = () => Object.assign(new Error('The payment may still go through'), { name: 'SettlementUnknownError' });
const trust = () => send({ type: 'AUTO_PAY_TRUST_SITE', origin: 'https://example.com', maxAmountRaw: '10000' });
const rules = async () => (await send({ type: 'GET_AUTO_PAY_RULES' }))['rules'] as { dailySpentRaw: string };
const history = async () => (await send({ type: 'GET_HISTORY' }))['records'] as Array<{ status: string }>;
const URL_B = 'https://example.com/other';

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
    sendToTab.mockReset().mockResolvedValue(undefined);
    const balance = { raw: '1000000', formatted: '1.00', network: SKALE, asset: 'USDC', fetchedAt: 0 };
    vi.mocked(fetchBalance).mockResolvedValue(balance);
    vi.mocked(fetchBalances).mockImplementation(async (_address, networks) =>
      new Map(networks.map((network) => [network, { ...balance, network }])));
    vi.mocked(getSupported).mockResolvedValue({
      kinds: [SKALE, BASE, 'eip155:8453'].map((network) => ({ x402Version: 2, scheme: 'exact', network, extra: {} })),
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
    expect((await pageState())['payment']).toBe('paid');
    expect(settle).toHaveBeenCalledTimes(1);
  });

  it('does not keep a page open when the reader leaves while it is being announced', async () => {
    await trust();

    await Promise.all([announce(), send({ type: 'PAGE_LEFT', pageId: 'doc-1', url: URL_A })]);
    await flush();

    expect((await pageState())['detected']).toBe(false);
    expect(settle).not.toHaveBeenCalled();
  });

  it('asks for payment again on a new load of the page', async () => {
    await announce();
    await pay();
    await flush();

    await announce({ pageId: 'doc-2' });

    expect((await pageState())['payment']).toBeUndefined();
  });

  it('does not auto-pay again when the SDK of a paid page re-mounts', async () => {
    await trust();
    expect(await announce()).toMatchObject({ autoPaid: true });
    await flush();
    const spent = await rules();

    expect(await announce({ requestId: 'sdk-2' })).toMatchObject({ alreadyPaid: true });

    expect(settle).toHaveBeenCalledTimes(1);
    expect(await rules()).toEqual(spent);
    expect(sentToTab('PAYMENT_CONFIRMED').at(-1)).toMatchObject({
      requestId: 'sdk-2',
      receipt: { txHash: '0xabc' },
    });
  });

  it('remembers every page paid in a single-page app', async () => {
    await trust();
    await announce();
    await flush();
    await announce({ url: URL_B, requestId: 'sdk-2' });
    await flush();

    expect(await announce({ requestId: 'sdk-3' })).toMatchObject({ alreadyPaid: true });

    expect(settle).toHaveBeenCalledTimes(2);
    expect(sentToTab('PAYMENT_CONFIRMED').at(-1)).toMatchObject({ requestId: 'sdk-3', url: URL_A });
  });

  it('tells a page that comes back about a result it missed', async () => {
    await announce();
    await pay();
    await announce({ pageId: 'doc-2', url: URL_B, requestId: 'sdk-b' });
    await flush();

    await announce();

    expect(sentToTab('PAYMENT_CONFIRMED').at(-1)).toMatchObject({ pageId: 'doc-1', requestId: 'sdk-1' });
    expect((await pageState())['payment']).toBe('paid');
  });

  it('unlocks an SDK that re-mounts while the payment is settling', async () => {
    let finish: (value: typeof settled) => void = () => {};
    vi.mocked(settle).mockReturnValueOnce(new Promise((resolve) => { finish = resolve as typeof finish; }) as ReturnType<typeof settle>);
    await announce();
    await pay();

    await announce({ requestId: 'sdk-2' });
    expect(sentToTab('PAYMENT_OPTIMISTIC').at(-1)).toMatchObject({ requestId: 'sdk-2' });
    expect((await pay())['error']).toMatch(/already/);

    finish(settled);
    await flush();
    expect(sentToTab('PAYMENT_CONFIRMED').map((m) => m['requestId'])).toEqual(['sdk-2']);
  });

  it.each([
    ['true', ['PAYMENT_OPTIMISTIC', 'PAYMENT_CONFIRMED']],
    ['false', ['PAYMENT_COMPLETE']],
  ])('labels every result with the page and SDK it belongs to (optimistic=%s)', async (optimistic, types) => {
    await announce({ optimistic });
    await pay();
    await flush();

    const messages = sendToTab.mock.calls.map((call) => call[1] as Record<string, unknown>);
    expect(messages.map((m) => m['type'])).toEqual(types);
    for (const message of messages) {
      expect(message).toMatchObject({ pageId: 'doc-1', url: URL_A, requestId: 'sdk-1' });
    }
  });

  it('labels a failed settlement too', async () => {
    vi.mocked(settle).mockRejectedValueOnce(new Error('Settlement rejected'));
    await announce();
    await pay();
    await flush();

    expect(sentToTab('PAYMENT_SETTLE_FAILED')).toEqual([
      { type: 'PAYMENT_SETTLE_FAILED', success: false, error: 'The payment could not be completed. You were not charged.', pageId: 'doc-1', url: URL_A, requestId: 'sdk-1' },
    ]);
  });

  describe('when the facilitator refuses', () => {
    it.each(['true', 'false'])('allows another try (optimistic=%s)', async (optimistic) => {
      vi.mocked(settle).mockRejectedValueOnce(new Error('Settlement rejected'));
      await announce({ optimistic, signal: { x402Version: 2, resource: { url: URL_A }, accepts: [
        { scheme: 'exact', network: SKALE, amount: '10000', payTo: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' },
      ] } });
      await pay();
      await flush();

      expect((await pageState())['payment']).toBeUndefined();
      expect((await pay()).success).toBe(true);
    });

    it('does not give budget back for a payment the reader approved', async () => {
      await trust();
      await announce();
      await flush();
      vi.mocked(settle).mockRejectedValueOnce(new Error('Settlement rejected'));
      const accepts = [{ scheme: 'exact', network: SKALE, amount: '20000', payTo: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' }];
      await announce({ url: URL_B, price: '20000', signal: { x402Version: 2, resource: { url: URL_B }, accepts } });
      await pay();
      await flush();

      expect(settle).toHaveBeenCalledTimes(2);
      expect((await rules()).dailySpentRaw).toBe('10000');
    });

    it('counts only the payment that is running when a second page announces itself', async () => {
      vi.mocked(settle).mockReturnValueOnce(new Promise(() => {}));
      await trust();
      await announce();
      expect(await announce({ url: URL_B })).toMatchObject({ autoPaid: false });

      expect((await rules()).dailySpentRaw).toBe('10000');
    });

    it('does not lose a deduction made during a refund', async () => {
      await trust();
      await announce();
      await flush();

      await Promise.all([refundSpending('https://example.com', '10000', Date.now()), deductSpending('https://example.com', '30000')]);

      expect((await rules()).dailySpentRaw).toBe('30000');
    });

    it('gives the auto-pay budget back', async () => {
      vi.mocked(settle).mockRejectedValue(new Error('Settlement rejected'));
      await trust();
      await announce();
      await flush();

      expect((await rules()).dailySpentRaw).toBe('0');
      expect((await history()).map((r) => r.status)).toEqual(['failed']);
    });
  });

  describe('when the outcome is unknown', () => {
    it.each(['true', 'false'])('warns, and only pays again when the reader asks (optimistic=%s)', async (optimistic) => {
      vi.mocked(settle).mockRejectedValueOnce(unclear());
      await trust();
      await announce({ optimistic });
      await flush();
      expect((await rules()).dailySpentRaw).toBe('10000');

      await announce({ optimistic, requestId: 'sdk-2' });
      await flush();

      expect(settle).toHaveBeenCalledTimes(1);
      expect(await pageState()).toMatchObject({ detected: true, payment: 'unknown' });
      expect((await history()).map((r) => r.status)).toEqual(['pending']);
      expect((await pay()).success).toBe(true);
    });

    it('does not try another network', async () => {
      vi.mocked(settle).mockRejectedValueOnce(unclear());
      await announce({ optimistic: 'false' });

      expect(await pay()).toMatchObject({ success: false, outcomeUnknown: true });
      expect(settle).toHaveBeenCalledTimes(1);
    });

    it.each(['true', 'false'])('keeps the warning when a manual retry is refused (optimistic=%s)', async (optimistic) => {
      vi.mocked(settle).mockRejectedValueOnce(unclear()).mockRejectedValue(new Error('Rate limited'));
      await trust();
      await announce({ optimistic });
      await flush();
      await pay();
      await flush();
      const calls = vi.mocked(settle).mock.calls.length;

      await announce({ optimistic, requestId: 'sdk-2' });

      expect(await pageState()).toMatchObject({ payment: 'unknown' });
      expect(settle).toHaveBeenCalledTimes(calls);
    });

    it('keeps the warning when a manual retry cannot be saved', async () => {
      vi.mocked(settle).mockRejectedValueOnce(unclear());
      await announce();
      await pay();
      await flush();
      local.set.mockRejectedValueOnce(new Error('Disk full'));

      expect((await pay()).success).toBe(false);
      expect(await pageState()).toMatchObject({ payment: 'unknown' });
    });

    it('settles while a frozen page does not answer', async () => {
      await announce();
      sendToTab.mockReturnValue(new Promise(() => {}));

      expect((await pay()).success).toBe(true);
      await flush();
      expect((await pageState())['payment']).toBe('paid');
    });

    it('covers payments interrupted by a service worker restart', async () => {
      vi.mocked(settle).mockReturnValueOnce(new Promise(() => {}));
      await trust();
      await announce();
      _resetPageStateForTest();

      await recoverPendingPayments();
      await announce({ requestId: 'sdk-2' });

      expect(settle).toHaveBeenCalledTimes(1);
      expect(await pageState()).toMatchObject({ detected: true, payment: 'unknown' });
      expect(sentToTab('PAYMENT_SETTLE_FAILED')).toHaveLength(1);
      expect((await history()).map((r) => r.status)).toEqual(['pending']);
    });

    it('answers while a frozen page does not', async () => {
      vi.mocked(settle).mockReturnValueOnce(new Promise(() => {}));
      await announce();
      await pay();
      _resetPageStateForTest();
      sendToTab.mockReturnValue(new Promise(() => {}));
      registerMessageRouter();

      expect(await send({ type: 'GET_WALLET_STATE' })).toMatchObject({ exists: true });
    });
  });

  describe('when storage fails', () => {
    it.each(['true', 'false'])('never charges a settled payment again (optimistic=%s)', async (optimistic) => {
      await announce({ optimistic });
      vi.mocked(settle).mockImplementationOnce(async () => {
        local.set.mockRejectedValueOnce(new Error('Disk full'));
        session.set.mockRejectedValueOnce(new Error('Disk full'));
        return settled as Awaited<ReturnType<typeof settle>>;
      });

      expect((await pay()).success).toBe(true);
      await flush();

      expect((await pay())['error']).toBe('This page is already paid');
      expect(settle).toHaveBeenCalledTimes(1);
    });

    it('gives the budget and the tab back when the wallet cannot be read', async () => {
      await trust();
      local.get.mockImplementationOnce(local.get.getMockImplementation()!);
      const read = local.get.getMockImplementation()!;
      let failed = false;
      local.get.mockImplementation(async (keys) => {
        if (keys === 'wallet' && !failed) {
          failed = true;
          throw new Error('Disk error');
        }
        return read(keys);
      });
      await announce();
      local.get.mockImplementation(read);

      expect((await rules()).dailySpentRaw).toBe('0');
      expect((await pay()).success).toBe(true);
    });

    it('leaves the page payable when nothing was sent', async () => {
      await announce();
      local.set.mockRejectedValueOnce(new Error('Disk full'));

      expect(await pay()).toMatchObject({ success: false, error: 'Disk full' });
      expect(settle).not.toHaveBeenCalled();
      expect((await pay()).success).toBe(true);
    });
  });

  describe('price', () => {
    const MAINNET = 'eip155:8453';
    const offer = (network: string, amount: string) => ({
      scheme: 'exact', network, amount, payTo: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
    });
    const signal = (...accepts: unknown[]) => ({ x402Version: 2, resource: { url: URL_A }, accepts });
    const fund = (...funded: string[]) => vi.mocked(fetchBalances).mockImplementation(async (_address, networks) =>
      new Map(networks.map((network) => [network, {
        raw: funded.includes(network) ? '1000000' : '0', formatted: '', network, asset: 'USDC', fetchedAt: 0,
      }])));
    const charged = () => vi.mocked(settle).mock.calls.map((call) => call[3].network);

    it('never pays an offer that asks for more than the announced price', async () => {
      fund(SKALE);
      await announce({ network: BASE, signal: signal(offer(BASE, '10000'), offer(SKALE, '5000000')) });
      expect(await pageState()).toMatchObject({ detected: true });

      expect((await pay()).success).toBe(false);
      expect(settle).not.toHaveBeenCalled();
    });

    it('refuses a signal where no offer has the announced price', async () => {
      expect(await announce({ signal: signal(offer(SKALE, '5000000')) })).toMatchObject({ success: false });
      expect(await pageState()).toEqual({ success: true, detected: false });
    });

    it.each([
      ['price', { price: '20000', signal: signal(offer(SKALE, '20000')) }],
      ['address', { url: URL_B }],
      ['network', { network: 'eip155:8453', signal: signal(offer('eip155:8453', '10000')) }],
    ])('refuses an approval when the %s changed after the popup opened', async (_name, change) => {
      await announce();
      const approved = { pageId: 'doc-1', url: URL_A, price: '10000', network: SKALE };
      await announce(change);

      const response = await send({ type: 'SIGN_AND_PAY', tabId: 1, ...approved });

      expect(response['error']).toContain('This page changed');
      expect(settle).not.toHaveBeenCalled();
    });

    describe('approved on a testnet, also offered on mainnet', () => {
      const both = { signal: signal(offer(SKALE, '10000'), offer(MAINNET, '10000')) };

      it('never falls back to real money', async () => {
        fund(SKALE, MAINNET);
        vi.mocked(verify).mockResolvedValue({ isValid: false } as Awaited<ReturnType<typeof verify>>);
        await announce({ ...both, optimistic: 'false' });

        expect((await pay()).success).toBe(false);
        expect(vi.mocked(verify).mock.calls.map((call) => call[3].network)).toEqual([SKALE]);
        expect(charged()).toEqual([]);
      });

      it('leaves real money to the popup when auto-pay runs', async () => {
        fund(MAINNET);
        await trust();
        await announce({ network: MAINNET, signal: signal(offer(MAINNET, '10000'), offer(SKALE, '10000')) });
        await flush();

        expect(charged()).toEqual([]);
        expect((await rules()).dailySpentRaw).toBe('0');
        expect(await pageState()).toMatchObject({ network: MAINNET, canAfford: true });
      });

      it('auto-pays a page that only takes mainnet', async () => {
        fund(MAINNET);
        await trust();
        await announce({ network: MAINNET, signal: signal(offer(MAINNET, '10000')) });
        await flush();

        expect(charged()).toEqual([MAINNET]);
      });

      it('shows mainnet first when only mainnet can pay', async () => {
        fund(MAINNET);
        const key = session._getStore()['privateKey'];
        await session.remove('privateKey');
        await announce({ ...both, optimistic: 'false' });
        await session.set({ privateKey: key });

        expect(await send({ type: 'SIGN_AND_PAY', tabId: 1, pageId: 'doc-1', url: URL_A, price: '10000', network: SKALE }))
          .toMatchObject({ success: false });
        expect(charged()).toEqual([]);

        expect(await pageState()).toMatchObject({ network: MAINNET, canAfford: true });
        expect(await pay()).toMatchObject({ success: true });
        expect(charged()).toEqual([MAINNET]);
      });
    });

    describe('the network the popup showed', () => {
      const approve = (network: string) =>
        send({ type: 'SIGN_AND_PAY', tabId: 1, pageId: 'doc-1', url: URL_A, price: '10000', network });

      it.each(['true', 'false'])('is charged after another one gets a balance (optimistic: %s)', async (optimistic) => {
        fund(BASE);
        await announce({ optimistic });
        expect(await pageState()).toMatchObject({ network: BASE });
        fund(SKALE, BASE);

        // The facilitator answers with SKALE, but the extension signed for Base
        const response = await approve(BASE);
        await flush();

        expect(response).toMatchObject({ success: true, network: BASE });
        expect(charged()).toEqual([BASE]);
        const [toPage] = sentToTab(optimistic === 'true' ? 'PAYMENT_CONFIRMED' : 'PAYMENT_COMPLETE');
        expect(toPage).toMatchObject({ receipt: { network: BASE } });
        if (optimistic === 'false') expect(response).toMatchObject({ receipt: { network: BASE } });
      });

      it.each(['true', 'false'])('gives way when its balance is gone (optimistic: %s)', async (optimistic) => {
        fund(BASE);
        await announce({ optimistic });
        expect(await pageState()).toMatchObject({ network: BASE });
        fund(SKALE);

        expect(await approve(BASE)).toMatchObject({ success: true, network: SKALE });
        await flush();
        expect(charged()).toEqual([SKALE]);
      });

      it('is the only one signed for when it is a real one and is refused', async () => {
        fund(MAINNET);
        await announce({ signal: signal(offer(BASE, '10000'), offer(MAINNET, '10000'), offer(SKALE, '10000')) });
        expect(await pageState()).toMatchObject({ network: MAINNET });
        fund(SKALE, BASE, MAINNET);
        vi.mocked(verify).mockResolvedValue({ isValid: false } as Awaited<ReturnType<typeof verify>>);

        expect((await approve(MAINNET)).success).toBe(false);
        expect(vi.mocked(verify).mock.calls.map((call) => call[3].network)).toEqual([MAINNET]);
      });

      it('does not change the order of auto-pay, which shows nothing', async () => {
        fund(SKALE, BASE);
        await trust();
        await announce({ network: BASE, signal: signal(offer(BASE, '10000'), offer(SKALE, '10000')) });
        await flush();

        expect(charged()).toEqual([SKALE]);
      });
    });

    it('uses the USDC offer when the network is also offered with another token', async () => {
      const other = { ...offer(SKALE, '10000'), asset: '0x0000000000000000000000000000000000000001' };
      await announce({ signal: signal(other, offer(SKALE, '10000')) });

      expect((await pay()).success).toBe(true);
    });

    it('auto-pays the price that was checked, not one announced meanwhile', async () => {
      await trust();

      await Promise.all([
        announce({ signal: signal(offer(SKALE, '10000')) }),
        announce({ price: '500000', signal: signal(offer(SKALE, '500000')) }),
      ]);
      await flush();

      const amounts = vi.mocked(settle).mock.calls.map((call) => call[3].amount);
      expect(amounts).not.toContain('500000');
      expect((await rules()).dailySpentRaw).toBe(String(10000 * amounts.length));
    });

    it.each(['0', '-10000', '1.5', ''])('refuses a price of %j', async (price) => {
      expect(await announce({ price, signal: signal(offer(SKALE, price)) })).toMatchObject({ success: false });
      expect(await pageState()).toEqual({ success: true, detected: false });
    });

    it('signs once per network, for a limited time', async () => {
      vi.mocked(verify).mockResolvedValue({ isValid: false } as Awaited<ReturnType<typeof verify>>);
      const greedy = { ...offer(SKALE, '10000'), maxTimeoutSeconds: 1e9 };
      await announce({ signal: signal(greedy, greedy, greedy) });

      await pay();

      expect(verify).toHaveBeenCalledTimes(1);
      expect(vi.mocked(verify).mock.calls[0]?.[3].maxTimeoutSeconds).toBe(600);
    });

    it('does not let two tabs spend the same budget', async () => {
      await trust();
      const inTab = (id: number) => new Promise((resolve) => {
        const message = {
          type: 'PAGE_HAS_PAPERWALL', pageId: `doc-${id}`, origin: 'https://example.com', url: URL_A,
          facilitatorUrl: 'https://gateway.kobaru.io', price: '10000', network: SKALE, signal: signal(offer(SKALE, '10000')),
        };
        handleMessage(message, { tab: { id, url: URL_A }, url: URL_A } as chrome.runtime.MessageSender, resolve);
      });

      await Promise.all([inTab(1), inTab(2)]);

      expect((await rules()).dailySpentRaw).toBe('20000');
    });
  });

  it('does not store a signal that could fill the session storage', async () => {
    const response = await announce({ publisherKey: 'x'.repeat(40_000) });

    expect(response['error']).toBe('Payment signal is too large');
    expect(await pageState()).toEqual({ success: true, detected: false });
  });

  it('does not charge a page the reader left before the payment was sent', async () => {
    await announce();
    vi.mocked(verify).mockImplementationOnce(async () => {
      await send({ type: 'PAGE_LEFT', pageId: 'doc-1' });
      return { isValid: true } as Awaited<ReturnType<typeof verify>>;
    });

    expect((await pay()).success).toBe(false);
    expect(settle).not.toHaveBeenCalled();
  });

  it('stops reporting the page after the reader leaves it', async () => {
    await announce();
    await send({ type: 'PAGE_LEFT', pageId: 'doc-1' });

    expect(await pageState()).toEqual({ success: true, detected: false });
    expect((await pay())['error']).toBe('No Paperwall page detected for this tab');
  });

  it('stops reporting a page of a blocked site', async () => {
    await announce();
    await send({ type: 'AUTO_PAY_ADD_DENYLIST', origin: 'https://example.com' });

    expect(await announce()).toMatchObject({ blocked: true });
    expect(await pageState()).toEqual({ success: true, detected: false });
  });

  it('forgets a closed tab', async () => {
    registerMessageRouter();
    await announce();
    await pay();
    await flush();

    tabClosed.forEach((listener) => listener(1));
    await flush();

    expect(Object.keys(session._getStore()).filter((key) => key.includes('1'))).toEqual([]);
  });

  describe('rules that change while the page is open', () => {
    const SITE = 'https://example.com';
    const useUpBudget = () => send({ type: 'AUTO_PAY_UPDATE_SITE', origin: SITE, monthlyBudgetRaw: '5000' });

    it('explains a reached limit until the reader raises it', async () => {
      await trust();
      await useUpBudget();
      await announce();
      expect((await pageState())['autoPayReason']).toContain('budget');

      await send({ type: 'AUTO_PAY_UPDATE_SITE', origin: SITE, monthlyBudgetRaw: '5000000' });

      expect((await pageState())['autoPayReason']).toBeUndefined();
    });

    it('explains a reached limit when the wallet was locked on detection', async () => {
      await trust();
      await useUpBudget();
      const { privateKey } = await session.get('privateKey') as { privateKey: string };
      await session.remove('privateKey');
      await announce();
      await session.set({ privateKey });

      expect((await pageState())['autoPayReason']).toContain('budget');
    });

    it('stops asking on an open page once its site is blocked', async () => {
      await announce();
      expect((await pageState())['detected']).toBe(true);

      await send({ type: 'AUTO_PAY_ADD_DENYLIST', origin: SITE });

      expect(await pageState()).toEqual({ success: true, detected: false });
      expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 1, text: '' });
      expect((await pay()).success).toBe(false);
    });
  });
});
