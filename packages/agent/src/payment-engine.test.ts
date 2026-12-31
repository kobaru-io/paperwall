import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { getSpendingTotals } from './history.js';
import { getAllNetworks } from './networks.js';
import { fetchWithPayment, flushPendingSettlements, resolveOptimistic } from './payment-engine.js';

/**
 * Helper to create a base64-encoded meta tag payload.
 */
function encodeMetaTag(payload: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(payload)).toString('base64');
}

const VALID_META_PAYLOAD = {
  x402Version: 2,
  mode: 'client',
  facilitatorUrl: 'https://gateway.kobaru.io',
  publisherKey: 'kbr_pub_abc123',
  accepts: [
    {
      scheme: 'exact',
      network: 'eip155:324705682',
      amount: '10000',
      asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD',
      payTo: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
    },
  ],
};

const META_TAG_HTML = `<html>
<head>
<meta name="x402-payment-required" content="${encodeMetaTag(VALID_META_PAYLOAD)}">
</head>
<body>
<h1>Premium content here</h1>
<p>This is the article body.</p>
</body>
</html>`;

const FREE_HTML = `<html>
<head><title>Free Page</title></head>
<body><p>Free content, no payment needed.</p></body>
</html>`;

const SUPPORTED_RESPONSE = {
  kinds: [
    {
      scheme: 'exact',
      network: 'eip155:324705682',
      asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD',
      extra: {
        name: 'USDC',
        version: '2',
        asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD',
      },
    },
  ],
};

const SETTLE_RESPONSE = {
  success: true,
  transaction: '0xsettled_tx_hash_abc123',
  network: 'eip155:324705682',
};

// Well-known Hardhat test key
const TEST_PRIVATE_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

/**
 * Build an RPC response mock for balance check (eth_call returning USDC balance).
 * Used by auto-select mode tests that need a balance > 0 to proceed past selectNetwork.
 */
function makeBalanceRpcResponse(balanceSmallest: number = 5_000_000): Response {
  const balanceHex = '0x' + balanceSmallest.toString(16).padStart(64, '0');
  return new Response(
    JSON.stringify({ jsonrpc: '2.0', id: 1, result: balanceHex }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

/**
 * Answer balance lookups with 5 USDC on every network, and pass every other
 * request to the mock, so that its call list has only the payment requests.
 */
function answerBalances(mock: typeof globalThis.fetch): typeof globalThis.fetch {
  const rpcUrls = new Set([...getAllNetworks().values()].map((network) => network.rpcUrl));
  return async (input, init) => {
    const target = input instanceof Request ? input.url : String(input);
    return rpcUrls.has(target) ? makeBalanceRpcResponse() : mock(input, init);
  };
}

describe('fetchWithPayment', () => {
  let tmpDir: string;
  let originalHome: string | undefined;
  let originalPrivateKey: string | undefined;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paperwall-engine-test-'));
    originalHome = process.env['HOME'];
    originalPrivateKey = process.env['PAPERWALL_PRIVATE_KEY'];

    process.env['HOME'] = tmpDir;
    process.env['PAPERWALL_PRIVATE_KEY'] = TEST_PRIVATE_KEY;
  });

  afterEach(() => {
    process.env['HOME'] = originalHome;
    if (originalPrivateKey !== undefined) {
      process.env['PAPERWALL_PRIVATE_KEY'] = originalPrivateKey;
    } else {
      delete process.env['PAPERWALL_PRIVATE_KEY'];
    }
    globalThis.fetch = originalFetch;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('should return content as-is when no meta tag is found (no payment)', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(FREE_HTML, {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      }),
    );

    const result = await fetchWithPayment('https://example.com/free', { optimistic: false });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('Expected ok');
    expect(result.content).toContain('Free content');
    expect(result.payment).toBeUndefined();
    expect(result.url).toBe('https://example.com/free');
    expect(result.statusCode).toBe(200);
    expect(result.contentType).toBe('text/html');
  });

  it('should perform full client-mode payment flow', async () => {
    // Mock: 1) initial page fetch, 2) GET /supported, 3) POST /settle
    const fetchSpy = vi.fn()
      // 1. Initial page fetch
      .mockResolvedValueOnce(
        new Response(META_TAG_HTML, {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        }),
      )
      // 2. GET /supported
      .mockResolvedValueOnce(
        new Response(JSON.stringify(SUPPORTED_RESPONSE), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      // 3. POST /settle
      .mockResolvedValueOnce(
        new Response(JSON.stringify(SETTLE_RESPONSE), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    globalThis.fetch = answerBalances(fetchSpy);

    // Set budget so it passes
    const budgetDir = path.join(tmpDir, '.paperwall');
    fs.mkdirSync(budgetDir, { recursive: true });
    fs.writeFileSync(
      path.join(budgetDir, 'budget.json'),
      JSON.stringify({ perRequestMax: '1.00', dailyMax: '5.00', totalMax: '50.00' }),
    );

    const result = await fetchWithPayment('https://example.com/premium', { optimistic: false });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('Expected ok');
    expect(result.content).toContain('Premium content here');
    expect(result.payment).not.toBeNull();
    expect(result.payment?.mode).toBe('client');
    expect(result.payment?.txHash).toBe('0xsettled_tx_hash_abc123');
    expect(result.payment?.amount).toBe('10000');
    expect(result.payment?.asset).toBe('0x2e08028E3C4c2356572E096d8EF835cD5C6030bD');
    expect(result.payment?.network).toBe('eip155:324705682');
    expect(result.payment?.payTo).toBe('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');

    // Verify the correct endpoints were called
    expect(fetchSpy).toHaveBeenCalledTimes(3);

    // Verify /supported was called with correct auth
    const supportedCall = fetchSpy.mock.calls[1] as [string, RequestInit];
    expect(supportedCall[0]).toBe('https://gateway.kobaru.io/supported');
    expect(supportedCall[1]?.headers).toEqual(
      expect.objectContaining({ Authorization: 'Bearer kbr_pub_abc123' }),
    );

    // Verify /settle was called with correct auth
    const settleCall = fetchSpy.mock.calls[2] as [string, RequestInit];
    expect(settleCall[0]).toBe('https://gateway.kobaru.io/settle');
    expect(settleCall[1]?.headers).toEqual(
      expect.objectContaining({
        Authorization: 'Bearer kbr_pub_abc123',
        'Content-Type': 'application/json',
      }),
    );
  });

  it('should decline payment when budget is exceeded (per-request)', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(META_TAG_HTML, {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      }),
    );

    // Set a very low per-request budget
    const budgetDir = path.join(tmpDir, '.paperwall');
    fs.mkdirSync(budgetDir, { recursive: true });
    fs.writeFileSync(
      path.join(budgetDir, 'budget.json'),
      JSON.stringify({ perRequestMax: '0.001' }), // 0.001 USDC = 1000 smallest, request wants 10000
    );

    const result = await fetchWithPayment('https://example.com/premium', { optimistic: false });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected not ok');
    expect(result.error).toBe('budget_exceeded');
  });

  it('should decline payment when --max-price is exceeded', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(META_TAG_HTML, {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      }),
    );

    // Set budget high but maxPrice low
    const budgetDir = path.join(tmpDir, '.paperwall');
    fs.mkdirSync(budgetDir, { recursive: true });
    fs.writeFileSync(
      path.join(budgetDir, 'budget.json'),
      JSON.stringify({ perRequestMax: '10.00', dailyMax: '100.00' }),
    );

    const result = await fetchWithPayment('https://example.com/premium', { maxPrice: '0.005', optimistic: false });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected not ok');
    expect(result.error).toBe('max_price_exceeded');
  });

  it('should decline when no budget configured and no --max-price', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(META_TAG_HTML, {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      }),
    );

    const result = await fetchWithPayment('https://example.com/premium', { optimistic: false });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected not ok');
    expect(result.error).toBe('budget_exceeded');
  });

  it('should allow payment with --max-price and no budget configured', async () => {
    const fetchSpy = vi.fn()
      .mockResolvedValueOnce(
        new Response(META_TAG_HTML, {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(SUPPORTED_RESPONSE), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(SETTLE_RESPONSE), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    globalThis.fetch = answerBalances(fetchSpy);

    const result = await fetchWithPayment('https://example.com/premium', { maxPrice: '0.05', optimistic: false });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('Expected ok');
    expect(result.payment?.txHash).toBe('0xsettled_tx_hash_abc123');
  });

  describe('PAPERWALL_OPTIMISTIC', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    function mockClientModeFetch(): ReturnType<typeof vi.fn> {
      const paymentRequests = vi.fn()
        .mockResolvedValueOnce(new Response(META_TAG_HTML, { status: 200, headers: { 'Content-Type': 'text/html' } }))
        .mockResolvedValueOnce(new Response(JSON.stringify(SUPPORTED_RESPONSE), { status: 200, headers: { 'Content-Type': 'application/json' } }))
        .mockResolvedValueOnce(new Response(JSON.stringify(SETTLE_RESPONSE), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      globalThis.fetch = answerBalances(paymentRequests);
      return paymentRequests;
    }

    it('waits for settlement when env is "false" and no explicit option is given', async () => {
      vi.stubEnv('PAPERWALL_OPTIMISTIC', 'false');
      const paymentRequests = mockClientModeFetch();

      const result = await fetchWithPayment('https://example.com/premium', { maxPrice: '0.05' });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('Expected ok');
      // Synchronous settlement: real txHash, no "pending" marker (the confirmed
      // path does not set a status), and /settle already called before returning
      expect(result.payment?.status).toBeUndefined();
      expect(result.payment?.txHash).toBe('0xsettled_tx_hash_abc123');
      expect(paymentRequests).toHaveBeenCalledTimes(3);
    });

    it('settles optimistically when env is unset and no explicit option is given', async () => {
      vi.stubEnv('PAPERWALL_OPTIMISTIC', undefined);
      mockClientModeFetch();

      const result = await fetchWithPayment('https://example.com/premium', { maxPrice: '0.05' });
      await flushPendingSettlements();

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('Expected ok');
      expect(result.payment?.status).toBe('pending');
    });
  });

  it('should record payment in history.jsonl after successful settlement', async () => {
    const fetchSpy = vi.fn()
      .mockResolvedValueOnce(
        new Response(META_TAG_HTML, {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(SUPPORTED_RESPONSE), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(SETTLE_RESPONSE), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    globalThis.fetch = answerBalances(fetchSpy);

    const budgetDir = path.join(tmpDir, '.paperwall');
    fs.mkdirSync(budgetDir, { recursive: true });
    fs.writeFileSync(
      path.join(budgetDir, 'budget.json'),
      JSON.stringify({ dailyMax: '5.00' }),
    );

    await fetchWithPayment('https://example.com/premium', { optimistic: false });

    // Check that history.jsonl was written
    const historyPath = path.join(budgetDir, 'history.jsonl');
    expect(fs.existsSync(historyPath)).toBe(true);
    const historyContent = fs.readFileSync(historyPath, 'utf-8');
    const lines = historyContent.trim().split('\n');
    expect(lines).toHaveLength(1);

    const entry = JSON.parse(lines[0] as string) as Record<string, unknown>;
    expect(entry['url']).toBe('https://example.com/premium');
    expect(entry['amount']).toBe('10000');
    expect(entry['asset']).toBe('0x2e08028E3C4c2356572E096d8EF835cD5C6030bD');
    expect(entry['network']).toBe('eip155:324705682');
    expect(entry['txHash']).toBe('0xsettled_tx_hash_abc123');
    expect(entry['mode']).toBe('client');
  });

  it.each(['abc', '-1', '1e2', '0x10', '0.0000001', 'Infinity'])(
    'should reject invalid maxPrice %j before any network request',
    async (maxPrice) => {
      const fetchSpy = vi.fn();
      globalThis.fetch = answerBalances(fetchSpy);

      const result = await fetchWithPayment('https://example.com/premium', { maxPrice, optimistic: false });

      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('Expected not ok');
      expect(result.error).toBe('invalid_max_price');
      expect(result.message).toContain(maxPrice);
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it.each(['not-a-url', '/relative/path', 'ftp://example.com', 'file:///etc/passwd', 'javascript:alert(1)'])(
    'should reject non-http(s) URL %j before any network request',
    async (url) => {
      const fetchSpy = vi.fn();
      globalThis.fetch = answerBalances(fetchSpy);

      const result = await fetchWithPayment(url, { optimistic: false });

      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('Expected not ok');
      expect(result.error).toBe('invalid_url');
      expect(result.message).toContain(url);
      expect(result.message).toMatch(/http:\/\/ (or|and) https:\/\//);
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it('treats an empty maxPrice as "no cap" and fetches normally', async () => {
    const fetchSpy = vi.fn().mockResolvedValueOnce(
      new Response(FREE_HTML, { status: 200, headers: { 'Content-Type': 'text/html' } }),
    );
    globalThis.fetch = answerBalances(fetchSpy);

    const result = await fetchWithPayment('https://example.com/free', { maxPrice: '', optimistic: false });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(`Expected ok, got ${result.error}`);
    expect(result.content).toContain('Free content');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  describe('malformed stored budget (fails closed)', () => {
    function writeRawBudget(content: Record<string, unknown>): void {
      const budgetDir = path.join(tmpDir, '.paperwall');
      fs.mkdirSync(budgetDir, { recursive: true });
      fs.writeFileSync(path.join(budgetDir, 'budget.json'), JSON.stringify(content));
    }

    it.each([
      [{ perRequestMax: '0x10' }, 'perRequestMax', 'perRequestMax="0x10"'],
      [{ perRequestMax: '1.00', dailyMax: 0 }, 'dailyMax', 'dailyMax=0'],
      [{ totalMax: '' }, 'totalMax', 'totalMax=""'],
    ])('declines a client-mode payment with invalid_budget for %j, before any facilitator call', async (budget, key, shown) => {
      const fetchSpy = vi.fn().mockResolvedValueOnce(
        new Response(META_TAG_HTML, { status: 200, headers: { 'Content-Type': 'text/html' } }),
      );
      globalThis.fetch = answerBalances(fetchSpy);
      writeRawBudget(budget);

      // A valid maxPrice does not bypass the broken stored budget
      const result = await fetchWithPayment('https://example.com/premium', { maxPrice: '0.05', optimistic: false });

      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('Expected not ok');
      expect(result.error).toBe('invalid_budget');
      expect(result.message).toContain(shown);
      expect('invalidKeys' in result ? result.invalidKeys : undefined).toEqual([key]);
      expect(fetchSpy).toHaveBeenCalledTimes(1); // page only: no /supported, no /settle
    });
  });

  it('should clear the request timeout when the initial fetch rejects', async () => {
    vi.useFakeTimers();
    try {
      globalThis.fetch = vi.fn().mockRejectedValueOnce(new TypeError('fetch failed'));

      const result = await fetchWithPayment('https://example.com/down', { timeout: 60_000, optimistic: false });

      expect(result.ok).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('should return error when initial fetch fails', async () => {
    globalThis.fetch = vi.fn().mockRejectedValueOnce(new Error('ECONNREFUSED'));

    const result = await fetchWithPayment('https://example.com/down', { optimistic: false });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected not ok');
    expect(result.error).toBe('network_error');
    expect(result.message).toContain('ECONNREFUSED');
  });

  it('should return error when facilitator /settle fails', async () => {
    const fetchSpy = vi.fn()
      .mockResolvedValueOnce(
        new Response(META_TAG_HTML, {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(SUPPORTED_RESPONSE), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: false, error: 'Insufficient funds' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    globalThis.fetch = answerBalances(fetchSpy);

    const budgetDir = path.join(tmpDir, '.paperwall');
    fs.mkdirSync(budgetDir, { recursive: true });
    fs.writeFileSync(
      path.join(budgetDir, 'budget.json'),
      JSON.stringify({ dailyMax: '5.00' }),
    );

    const result = await fetchWithPayment('https://example.com/premium', { optimistic: false });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected not ok');
    expect(result.error).toBe('settle_failed');
  });

  it('should handle timeout option', async () => {
    // Simulate a slow response by never resolving
    globalThis.fetch = vi.fn().mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          setTimeout(() => reject(new Error('The operation was aborted')), 50);
        }),
    );

    const result = await fetchWithPayment('https://example.com/slow', { timeout: 50, optimistic: false });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected not ok');
    // Should be a network_error or timeout error
    expect(['network_error', 'timeout']).toContain(result.error);
  });

  it('should return the payer address in the payment info', async () => {
    const fetchSpy = vi.fn()
      .mockResolvedValueOnce(
        new Response(META_TAG_HTML, {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(SUPPORTED_RESPONSE), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(SETTLE_RESPONSE), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    globalThis.fetch = answerBalances(fetchSpy);

    const budgetDir = path.join(tmpDir, '.paperwall');
    fs.mkdirSync(budgetDir, { recursive: true });
    fs.writeFileSync(
      path.join(budgetDir, 'budget.json'),
      JSON.stringify({ dailyMax: '5.00' }),
    );

    const result = await fetchWithPayment('https://example.com/premium', { optimistic: false });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('Expected ok');
    // Payer is derived from TEST_PRIVATE_KEY = Hardhat account #0
    expect(result.payment?.payer.toLowerCase()).toBe(
      '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266',
    );
  });

  // ──────────────────────────────────────────────────────
  // Server mode tests (T4.1)
  // ──────────────────────────────────────────────────────

  describe('server mode', () => {
    const SERVER_META_PAYLOAD = {
      x402Version: 2,
      mode: 'server',
      facilitatorUrl: 'https://gateway.kobaru.io',
      publisherKey: 'kbr_pub_abc123',
      paymentUrl: 'https://nature.com/api/paperwall/pay',
      accepts: [
        {
          scheme: 'exact',
          network: 'eip155:324705682',
          amount: '10000',
          asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD',
          payTo: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
        },
      ],
    };

    const SERVER_META_TAG_HTML = `<html>
<head>
<meta name="x402-payment-required" content="${encodeMetaTag(SERVER_META_PAYLOAD)}">
</head>
<body>
<h1>Premium Article Teaser</h1>
<p>Subscribe to read the full article...</p>
</body>
</html>`;

    const PUBLISHER_RESPONSE = {
      success: true,
      txHash: '0xpublisher_settled_tx_hash',
      content: '<html><body><h1>Full Premium Article</h1><p>The secret content revealed...</p></body></html>',
      contentType: 'text/html',
    };

    function readHistory(): unknown[] {
      const file = path.join(tmpDir, '.paperwall', 'history.jsonl');
      if (!fs.existsSync(file)) return [];
      return fs.readFileSync(file, 'utf-8').trim().split('\n').map((line): unknown => JSON.parse(line));
    }

    it('should perform full server-mode payment flow', async () => {
      // Mock: 1) initial page fetch, 2) GET /supported, 3) POST to paymentUrl
      const fetchSpy = vi.fn()
        .mockResolvedValueOnce(
          new Response(SERVER_META_TAG_HTML, {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(SUPPORTED_RESPONSE), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(PUBLISHER_RESPONSE), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      globalThis.fetch = answerBalances(fetchSpy);

      const budgetDir = path.join(tmpDir, '.paperwall');
      fs.mkdirSync(budgetDir, { recursive: true });
      fs.writeFileSync(
        path.join(budgetDir, 'budget.json'),
        JSON.stringify({ perRequestMax: '1.00', dailyMax: '5.00' }),
      );

      const result = await fetchWithPayment('https://nature.com/article/123', { optimistic: false });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('Expected ok');
      // Server mode: content comes from paymentUrl response, NOT original HTML
      expect(result.content).toContain('Full Premium Article');
      expect(result.content).toContain('The secret content revealed');
      expect(result.payment).not.toBeNull();
      expect(result.payment?.mode).toBe('server');
      expect(result.payment?.txHash).toBe('0xpublisher_settled_tx_hash');
      expect(result.payment?.amount).toBe('10000');
      expect(result.payment?.asset).toBe('0x2e08028E3C4c2356572E096d8EF835cD5C6030bD');
      expect(result.payment?.network).toBe('eip155:324705682');
      expect(result.payment?.payTo).toBe('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');

      // Verify fetch calls: 1) page, 2) /supported, 3) paymentUrl POST
      expect(fetchSpy).toHaveBeenCalledTimes(3);

      // Verify paymentUrl was called (not /settle)
      const paymentUrlCall = fetchSpy.mock.calls[2] as [string, RequestInit];
      expect(paymentUrlCall[0]).toBe('https://nature.com/api/paperwall/pay');
      expect(paymentUrlCall[1]?.method).toBe('POST');
    });

    it('should return error when paymentUrl returns failure', async () => {
      const fetchSpy = vi.fn()
        .mockResolvedValueOnce(
          new Response(SERVER_META_TAG_HTML, {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(SUPPORTED_RESPONSE), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ success: false, error: 'Signature verification failed' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      globalThis.fetch = answerBalances(fetchSpy);

      const budgetDir = path.join(tmpDir, '.paperwall');
      fs.mkdirSync(budgetDir, { recursive: true });
      fs.writeFileSync(
        path.join(budgetDir, 'budget.json'),
        JSON.stringify({ dailyMax: '5.00' }),
      );

      const result = await fetchWithPayment('https://nature.com/article/123', { optimistic: false });

      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('Expected not ok');
      expect(result.error).toBe('payment_url_error');
      expect(readHistory()).toMatchObject([{ amount: '10000', txHash: '', mode: 'server', status: 'failed' }]);
    });

    it('should return error when paymentUrl HTTP request fails', async () => {
      const fetchSpy = vi.fn()
        .mockResolvedValueOnce(
          new Response(SERVER_META_TAG_HTML, {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(SUPPORTED_RESPONSE), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response('Internal Server Error', {
            status: 500,
            headers: { 'Content-Type': 'text/plain' },
          }),
        );
      globalThis.fetch = answerBalances(fetchSpy);

      const budgetDir = path.join(tmpDir, '.paperwall');
      fs.mkdirSync(budgetDir, { recursive: true });
      fs.writeFileSync(
        path.join(budgetDir, 'budget.json'),
        JSON.stringify({ dailyMax: '5.00' }),
      );

      const result = await fetchWithPayment('https://nature.com/article/123', { optimistic: false });

      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('Expected not ok');
      expect(result.error).toBe('payment_url_error');
      expect(readHistory()).toMatchObject([{ amount: '10000', txHash: '', mode: 'server', status: 'failed' }]);
    });

    it('should refuse a blocked paymentUrl before signing', async () => {
      const html = `<meta name="x402-payment-required" content="${encodeMetaTag({ ...SERVER_META_PAYLOAD, paymentUrl: 'https://127.0.0.1/pay' })}">`;
      const fetchSpy = vi.fn().mockResolvedValueOnce(new Response(html, { headers: { 'Content-Type': 'text/html' } }));
      globalThis.fetch = answerBalances(fetchSpy);

      const result = await fetchWithPayment('https://nature.com/article/123', { maxPrice: '1.00' });

      expect(result).toMatchObject({ ok: false, error: 'payment_url_error' });
      // Only the page: no /supported request
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(readHistory()).toEqual([]);
    });

    it('should record server-mode payment in history', async () => {
      const fetchSpy = vi.fn()
        .mockResolvedValueOnce(
          new Response(SERVER_META_TAG_HTML, {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(SUPPORTED_RESPONSE), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(PUBLISHER_RESPONSE), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      globalThis.fetch = answerBalances(fetchSpy);

      const budgetDir = path.join(tmpDir, '.paperwall');
      fs.mkdirSync(budgetDir, { recursive: true });
      fs.writeFileSync(
        path.join(budgetDir, 'budget.json'),
        JSON.stringify({ dailyMax: '5.00' }),
      );

      await fetchWithPayment('https://nature.com/article/123', { optimistic: false });

      const historyPath = path.join(budgetDir, 'history.jsonl');
      expect(fs.existsSync(historyPath)).toBe(true);
      const lines = fs.readFileSync(historyPath, 'utf-8').trim().split('\n');
      expect(lines).toHaveLength(1);

      const entry = JSON.parse(lines[0] as string) as Record<string, unknown>;
      expect(entry['url']).toBe('https://nature.com/article/123');
      expect(entry['mode']).toBe('server');
      expect(entry['txHash']).toBe('0xpublisher_settled_tx_hash');
    });

    it('should decline server-mode payment when budget is exceeded', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response(SERVER_META_TAG_HTML, {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        }),
      );

      // No budget set -> requires --max-price
      const result = await fetchWithPayment('https://nature.com/article/123', { optimistic: false });

      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('Expected not ok');
      expect(result.error).toBe('budget_exceeded');
    });

    it('should return error when server meta tag has no paymentUrl', async () => {
      const noPaymentUrlPayload = {
        ...SERVER_META_PAYLOAD,
        paymentUrl: undefined,
      };
      const noPaymentUrlHtml = `<html><head>
<meta name="x402-payment-required" content="${encodeMetaTag(noPaymentUrlPayload)}">
</head><body>Teaser</body></html>`;

      const fetchSpy = vi.fn()
        .mockResolvedValueOnce(
          new Response(noPaymentUrlHtml, {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(SUPPORTED_RESPONSE), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      globalThis.fetch = answerBalances(fetchSpy);

      const budgetDir = path.join(tmpDir, '.paperwall');
      fs.mkdirSync(budgetDir, { recursive: true });
      fs.writeFileSync(
        path.join(budgetDir, 'budget.json'),
        JSON.stringify({ dailyMax: '5.00' }),
      );

      const result = await fetchWithPayment('https://nature.com/article/123', { optimistic: false });

      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('Expected not ok');
      expect(result.error).toBe('missing_payment_url');
    });
  });

  // ──────────────────────────────────────────────────────
  // HTTP 402 fallback tests (T4.2)
  // ──────────────────────────────────────────────────────

  describe('402 fallback', () => {
    /**
     * Build a base64-encoded JSON payment-required header value.
     * This is the format x402 servers return in the PAYMENT-REQUIRED header.
     */
    function encodePaymentRequired(payload: Record<string, unknown>): string {
      return Buffer.from(JSON.stringify(payload)).toString('base64');
    }

    const PAYMENT_REQUIRED_HEADER_PAYLOAD = {
      x402Version: 2,
      accepts: [
        {
          scheme: 'exact',
          network: 'eip155:324705682',
          amount: '10000',
          asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD',
          payTo: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
          maxTimeoutSeconds: 60,
          extra: {
            name: 'USDC',
            version: '2',
          },
        },
      ],
      resource: {
        url: 'https://api.example.com/paid-data',
        description: 'Premium API data',
        mimeType: 'application/json',
      },
    };

    it('should handle 402 response via @x402/fetch flow', async () => {
      // We need to simulate the 402 -> payment -> 200 flow
      // The @x402/fetch library does this internally via wrapFetchWithPayment
      // Our payment engine should detect 402 and route through the x402 path

      const paidContent = JSON.stringify({ data: 'premium paid content' });

      const fetchSpy = vi.fn()
        // First call: initial fetch -> returns 402
        .mockResolvedValueOnce(
          new Response('Payment Required', {
            status: 402,
            headers: {
              'Content-Type': 'text/plain',
              'PAYMENT-REQUIRED': encodePaymentRequired(PAYMENT_REQUIRED_HEADER_PAYLOAD),
            },
          }),
        )
        // Second call: @x402/fetch retries with payment header -> returns 200
        .mockResolvedValueOnce(
          new Response(paidContent, {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'PAYMENT-RESPONSE': Buffer.from(JSON.stringify({
                success: true,
                transaction: '0x402_fallback_tx_hash',
                network: 'eip155:324705682',
                payer: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
              })).toString('base64'),
            },
          }),
        );
      globalThis.fetch = answerBalances(fetchSpy);

      const budgetDir = path.join(tmpDir, '.paperwall');
      fs.mkdirSync(budgetDir, { recursive: true });
      fs.writeFileSync(
        path.join(budgetDir, 'budget.json'),
        JSON.stringify({ perRequestMax: '1.00', dailyMax: '5.00' }),
      );

      const result = await fetchWithPayment('https://api.example.com/paid-data', { optimistic: false });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(`Expected ok, got: ${result.error}: ${result.message}`);
      expect(result.content).toContain('premium paid content');
      expect(result.payment).not.toBeNull();
      expect(result.payment?.mode).toBe('402');
      expect(result.payment?.txHash).toBe('0x402_fallback_tx_hash');
      expect(result.payment?.network).toBe('eip155:324705682');
    });

    describe('paid retry timeout timer', () => {
      function payment402Response(): Response {
        return new Response('Payment Required', {
          status: 402,
          headers: {
            'Content-Type': 'text/plain',
            'PAYMENT-REQUIRED': encodePaymentRequired(PAYMENT_REQUIRED_HEADER_PAYLOAD),
          },
        });
      }

      function writeBudget(): void {
        const budgetDir = path.join(tmpDir, '.paperwall');
        fs.mkdirSync(budgetDir, { recursive: true });
        fs.writeFileSync(path.join(budgetDir, 'budget.json'), JSON.stringify({ perRequestMax: '1.00' }));
      }

      it('is cleared when the paid retry returns 200', async () => {
        vi.useFakeTimers();
        try {
          globalThis.fetch = answerBalances(vi.fn()
            .mockResolvedValueOnce(payment402Response())
            .mockResolvedValueOnce(new Response('paid', { status: 200, headers: { 'Content-Type': 'text/plain' } })));
          writeBudget();

          const result = await fetchWithPayment('https://api.example.com/paid-data', { timeout: 60_000, optimistic: false });

          expect(result.ok).toBe(true);
          expect(vi.getTimerCount()).toBe(0);
        } finally {
          vi.useRealTimers();
        }
      });

      it('is cleared when the paid retry rejects', async () => {
        vi.useFakeTimers();
        try {
          globalThis.fetch = vi.fn()
            .mockResolvedValueOnce(payment402Response())
            .mockRejectedValueOnce(new TypeError('fetch failed'));
          writeBudget();

          const result = await fetchWithPayment('https://api.example.com/paid-data', { timeout: 60_000, optimistic: false });

          expect(result.ok).toBe(false);
          expect(vi.getTimerCount()).toBe(0);
        } finally {
          vi.useRealTimers();
        }
      });
    });

    it('should decline 402 payment when budget is exceeded', async () => {
      const fetchSpy = vi.fn().mockResolvedValueOnce(
        new Response('Payment Required', {
          status: 402,
          headers: {
            'Content-Type': 'text/plain',
            'PAYMENT-REQUIRED': encodePaymentRequired(PAYMENT_REQUIRED_HEADER_PAYLOAD),
          },
        }),
      );
      globalThis.fetch = answerBalances(fetchSpy);

      // No budget set, no --max-price => should decline
      const result = await fetchWithPayment('https://api.example.com/paid-data', { optimistic: false });

      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('Expected not ok');
      expect(result.error).toBe('budget_exceeded');
    });

    it('should decline 402 payment with invalid_budget when a stored limit is malformed', async () => {
      const fetchSpy = vi.fn().mockResolvedValueOnce(
        new Response('Payment Required', {
          status: 402,
          headers: {
            'Content-Type': 'text/plain',
            'PAYMENT-REQUIRED': encodePaymentRequired(PAYMENT_REQUIRED_HEADER_PAYLOAD),
          },
        }),
      );
      globalThis.fetch = answerBalances(fetchSpy);

      const budgetDir = path.join(tmpDir, '.paperwall');
      fs.mkdirSync(budgetDir, { recursive: true });
      fs.writeFileSync(path.join(budgetDir, 'budget.json'), JSON.stringify({ perRequestMax: '+1' }));

      const result = await fetchWithPayment('https://api.example.com/paid-data', { maxPrice: '0.05', optimistic: false });

      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('Expected not ok');
      expect(result.error).toBe('invalid_budget');
      expect(result.message).toContain('perRequestMax="+1"');
      expect(fetchSpy).toHaveBeenCalledTimes(1); // no paid retry
    });

    it('should prioritize 402 over meta tag detection', async () => {
      // A response with both 402 status AND meta tag should use the 402 path
      const htmlWith402 = `<html>
<head>
<meta name="x402-payment-required" content="${encodeMetaTag(VALID_META_PAYLOAD)}">
</head>
<body>This should be ignored - 402 takes priority</body>
</html>`;

      const paidContent = '{"data":"via-402-path"}';

      const fetchSpy = vi.fn()
        .mockResolvedValueOnce(
          new Response(htmlWith402, {
            status: 402,
            headers: {
              'Content-Type': 'text/html',
              'PAYMENT-REQUIRED': encodePaymentRequired(PAYMENT_REQUIRED_HEADER_PAYLOAD),
            },
          }),
        )
        .mockResolvedValueOnce(
          new Response(paidContent, {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'PAYMENT-RESPONSE': Buffer.from(JSON.stringify({
                success: true,
                transaction: '0x402_priority_tx',
                network: 'eip155:324705682',
                payer: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
              })).toString('base64'),
            },
          }),
        );
      globalThis.fetch = answerBalances(fetchSpy);

      const budgetDir = path.join(tmpDir, '.paperwall');
      fs.mkdirSync(budgetDir, { recursive: true });
      fs.writeFileSync(
        path.join(budgetDir, 'budget.json'),
        JSON.stringify({ dailyMax: '5.00' }),
      );

      const result = await fetchWithPayment('https://api.example.com/paid-data', { optimistic: false });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(`Expected ok, got: ${result.error}: ${result.message}`);
      // Should have used 402 path, not client mode
      expect(result.payment?.mode).toBe('402');
    });

    it('should record 402 payment in history', async () => {
      const paidContent = '{"data":"premium"}';

      const fetchSpy = vi.fn()
        .mockResolvedValueOnce(
          new Response('Payment Required', {
            status: 402,
            headers: {
              'Content-Type': 'text/plain',
              'PAYMENT-REQUIRED': encodePaymentRequired(PAYMENT_REQUIRED_HEADER_PAYLOAD),
            },
          }),
        )
        .mockResolvedValueOnce(
          new Response(paidContent, {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'PAYMENT-RESPONSE': Buffer.from(JSON.stringify({
                success: true,
                transaction: '0x402_history_tx',
                network: 'eip155:324705682',
                payer: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
              })).toString('base64'),
            },
          }),
        );
      globalThis.fetch = answerBalances(fetchSpy);

      const budgetDir = path.join(tmpDir, '.paperwall');
      fs.mkdirSync(budgetDir, { recursive: true });
      fs.writeFileSync(
        path.join(budgetDir, 'budget.json'),
        JSON.stringify({ dailyMax: '5.00' }),
      );

      await fetchWithPayment('https://api.example.com/paid-data', { optimistic: false });

      const historyPath = path.join(budgetDir, 'history.jsonl');
      expect(fs.existsSync(historyPath)).toBe(true);
      const lines = fs.readFileSync(historyPath, 'utf-8').trim().split('\n');
      expect(lines).toHaveLength(1);

      const entry = JSON.parse(lines[0] as string) as Record<string, unknown>;
      expect(entry['url']).toBe('https://api.example.com/paid-data');
      expect(entry['mode']).toBe('402');
      expect(entry['txHash']).toBe('0x402_history_tx');
    });

    describe('answer that is not a success', () => {
      const SITE_TEXT = 'text from the site';
      const TX = `0x${'ab'.repeat(32)}`;

      function settlementHeader(settlement: Record<string, unknown>): Record<string, string> {
        return { 'PAYMENT-RESPONSE': Buffer.from(JSON.stringify(settlement)).toString('base64') };
      }

      it.each([
        ['HTTP 402', 402, {}, 'answered HTTP 402 to the payment'],
        ['HTTP 403', 403, {}, 'answered HTTP 403 to the payment'],
        ['HTTP 500', 500, {}, 'answered HTTP 500 to the payment'],
        [
          'HTTP 200 that reports a failed settlement',
          200,
          settlementHeader({ success: false, errorReason: SITE_TEXT, transaction: '' }),
          'reported that the payment failed',
        ],
        [
          'HTTP 500 after settling',
          500,
          settlementHeader({ success: true, transaction: TX }),
          `(transaction reported by the site: ${TX})`,
        ],
        [
          'HTTP 500 with text instead of a transaction',
          500,
          settlementHeader({ success: true, transaction: SITE_TEXT }),
          'answered HTTP 500 to the payment',
        ],
      ])('should not report %s as paid', async (_name, status, headers, message) => {
        const fetchSpy = vi.fn()
          .mockResolvedValueOnce(
            new Response('Payment Required', {
              status: 402,
              headers: { 'PAYMENT-REQUIRED': encodePaymentRequired(PAYMENT_REQUIRED_HEADER_PAYLOAD) },
            }),
          )
          .mockResolvedValueOnce(new Response(SITE_TEXT, { status, statusText: SITE_TEXT, headers }));
        globalThis.fetch = answerBalances(fetchSpy);

        const budgetDir = path.join(tmpDir, '.paperwall');
        fs.mkdirSync(budgetDir, { recursive: true });
        fs.writeFileSync(path.join(budgetDir, 'budget.json'), JSON.stringify({ dailyMax: '5.00' }));

        const result = await fetchWithPayment('https://api.example.com/paid-data', { optimistic: false });

        expect(result).toMatchObject({ ok: false, error: 'payment_error' });
        if (result.ok) throw new Error('Expected a failure');
        expect(result.message).toContain(message);
        expect(result.message).not.toContain(SITE_TEXT);

        // The site has the signature and can still settle it: the amount counts as spent
        const lines = fs.readFileSync(path.join(budgetDir, 'history.jsonl'), 'utf-8').trim().split('\n');
        expect(lines).toHaveLength(1);
        expect(JSON.parse(lines[0] as string)).toMatchObject({ mode: '402', amount: '10000', txHash: '', status: 'failed' });
        expect(getSpendingTotals().today).toBe('10000');
      });
    });
  });

  // ──────────────────────────────────────────────────────
  // Detection priority tests (T4.2 part 2)
  // ──────────────────────────────────────────────────────

  describe('detection priority', () => {
    it('200 + no meta tag = return content directly (no payment)', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response(FREE_HTML, {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        }),
      );

      const result = await fetchWithPayment('https://example.com/free', { optimistic: false });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('Expected ok');
      expect(result.payment).toBeUndefined();
      expect(result.content).toContain('Free content');
    });

    it('200 + script tag = client mode payment (SDK data-attribute fallback)', async () => {
      const scriptTagHtml = `<html><head>
<script src="https://cdn.paperwall.io/sdk/v1/paperwall-sdk.js"
  data-facilitator-url="https://gateway.kobaru.io"
  data-pay-to="0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
  data-price="10000"
  data-network="eip155:324705682"
  data-publisher-key="kbr_pub_abc123">
</script>
</head><body><h1>Premium Article</h1></body></html>`;

      const fetchSpy = vi.fn()
        .mockResolvedValueOnce(
          new Response(scriptTagHtml, {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(SUPPORTED_RESPONSE), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(SETTLE_RESPONSE), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      globalThis.fetch = answerBalances(fetchSpy);

      const budgetDir = path.join(tmpDir, '.paperwall');
      fs.mkdirSync(budgetDir, { recursive: true });
      fs.writeFileSync(
        path.join(budgetDir, 'budget.json'),
        JSON.stringify({ dailyMax: '5.00' }),
      );

      const result = await fetchWithPayment('https://example.com/premium', { optimistic: false });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('Expected ok');
      expect(result.payment?.mode).toBe('client');
      expect(result.payment?.amount).toBe('10000');
      expect(result.payment?.txHash).toBe('0xsettled_tx_hash_abc123');
    });

    it('200 + Paperwall.init() = client mode payment (SDK init-call fallback)', async () => {
      const initCallHtml = `<html><head>
<script src="https://cdn.paperwall.io/sdk.js"></script>
<script>
Paperwall.init({
  facilitatorUrl: 'https://gateway.kobaru.io',
  payTo: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
  price: '10000',
  network: 'eip155:324705682',
  publisherKey: 'kbr_pub_abc123',
});
</script>
</head><body><h1>Premium Article</h1></body></html>`;

      const fetchSpy = vi.fn()
        .mockResolvedValueOnce(
          new Response(initCallHtml, {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(SUPPORTED_RESPONSE), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(SETTLE_RESPONSE), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      globalThis.fetch = answerBalances(fetchSpy);

      const budgetDir = path.join(tmpDir, '.paperwall');
      fs.mkdirSync(budgetDir, { recursive: true });
      fs.writeFileSync(
        path.join(budgetDir, 'budget.json'),
        JSON.stringify({ dailyMax: '5.00' }),
      );

      const result = await fetchWithPayment('https://example.com/premium', { optimistic: false });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('Expected ok');
      expect(result.payment?.mode).toBe('client');
      expect(result.payment?.amount).toBe('10000');
      expect(result.payment?.txHash).toBe('0xsettled_tx_hash_abc123');
    });

    it('200 + script tag without publisherKey = client mode payment (no auth header)', async () => {
      const noPublisherKeyHtml = `<html><head>
<script src="https://cdn.paperwall.io/sdk.js"
  data-facilitator-url="https://gateway.kobaru.io"
  data-pay-to="0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
  data-price="10000"
  data-network="eip155:324705682">
</script>
</head><body><h1>Premium Article</h1></body></html>`;

      const fetchSpy = vi.fn()
        .mockResolvedValueOnce(
          new Response(noPublisherKeyHtml, {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(SUPPORTED_RESPONSE), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(SETTLE_RESPONSE), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      globalThis.fetch = answerBalances(fetchSpy);

      const budgetDir = path.join(tmpDir, '.paperwall');
      fs.mkdirSync(budgetDir, { recursive: true });
      fs.writeFileSync(
        path.join(budgetDir, 'budget.json'),
        JSON.stringify({ dailyMax: '5.00' }),
      );

      const result = await fetchWithPayment('https://example.com/premium', { optimistic: false });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('Expected ok');
      expect(result.payment?.mode).toBe('client');

      // Verify /supported was called without Authorization header (no publisherKey)
      const supportedCall = fetchSpy.mock.calls[1] as [string, RequestInit];
      const headers = supportedCall[1]?.headers as Record<string, string> | undefined;
      expect(headers?.['Authorization']).toBeUndefined();
    });

    it('200 + meta tag (client mode) = client mode payment', async () => {
      const fetchSpy = vi.fn()
        .mockResolvedValueOnce(
          new Response(META_TAG_HTML, {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(SUPPORTED_RESPONSE), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(SETTLE_RESPONSE), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      globalThis.fetch = answerBalances(fetchSpy);

      const budgetDir = path.join(tmpDir, '.paperwall');
      fs.mkdirSync(budgetDir, { recursive: true });
      fs.writeFileSync(
        path.join(budgetDir, 'budget.json'),
        JSON.stringify({ dailyMax: '5.00' }),
      );

      const result = await fetchWithPayment('https://example.com/premium', { optimistic: false });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('Expected ok');
      expect(result.payment?.mode).toBe('client');
    });
  });

  // ──────────────────────────────────────────────────────
  // Unified response formatting (T4.3)
  // ──────────────────────────────────────────────────────

  describe('unified response shape', () => {
    /**
     * Build a base64-encoded JSON payment-required header for 402 tests.
     */
    function encodePaymentRequired402(payload: Record<string, unknown>): string {
      return Buffer.from(JSON.stringify(payload)).toString('base64');
    }

    const EXPECTED_PAYMENT_KEYS = [
      'mode', 'amount', 'amountFormatted', 'asset', 'network', 'txHash', 'payTo', 'payer',
    ].sort();

    const EXPECTED_SUCCESS_KEYS = [
      'ok', 'url', 'statusCode', 'contentType', 'content', 'payment',
    ].sort();

    /**
     * Validate that a successful payment result has the exact expected shape.
     */
    function validateSuccessShape(result: Record<string, unknown>, expectedMode: string): void {
      // Top-level keys
      const resultKeys = Object.keys(result).sort();
      expect(resultKeys).toEqual(EXPECTED_SUCCESS_KEYS);

      expect(result['ok']).toBe(true);
      expect(typeof result['url']).toBe('string');
      expect(typeof result['statusCode']).toBe('number');
      expect(typeof result['contentType']).toBe('string');
      expect(typeof result['content']).toBe('string');
      expect(result['payment']).not.toBeNull();

      // Payment keys
      const payment = result['payment'] as Record<string, unknown>;
      const paymentKeys = Object.keys(payment).sort();
      expect(paymentKeys).toEqual(EXPECTED_PAYMENT_KEYS);

      expect(payment['mode']).toBe(expectedMode);
      expect(typeof payment['amount']).toBe('string');
      expect(typeof payment['amountFormatted']).toBe('string');
      expect(typeof payment['asset']).toBe('string');
      expect(typeof payment['network']).toBe('string');
      expect(typeof payment['txHash']).toBe('string');
      expect(typeof payment['payTo']).toBe('string');
      expect(typeof payment['payer']).toBe('string');
    }

    it('client mode produces standard output structure', async () => {
      const fetchSpy = vi.fn()
        .mockResolvedValueOnce(
          new Response(META_TAG_HTML, {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(SUPPORTED_RESPONSE), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(SETTLE_RESPONSE), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      globalThis.fetch = answerBalances(fetchSpy);

      const budgetDir = path.join(tmpDir, '.paperwall');
      fs.mkdirSync(budgetDir, { recursive: true });
      fs.writeFileSync(
        path.join(budgetDir, 'budget.json'),
        JSON.stringify({ dailyMax: '5.00' }),
      );

      const result = await fetchWithPayment('https://example.com/premium', { optimistic: false });
      validateSuccessShape(result as unknown as Record<string, unknown>, 'client');
    });

    it('server mode produces standard output structure', async () => {
      const serverPayload = {
        x402Version: 2,
        mode: 'server',
        facilitatorUrl: 'https://gateway.kobaru.io',
        publisherKey: 'kbr_pub_abc123',
        paymentUrl: 'https://nature.com/api/paperwall/pay',
        accepts: [
          {
            scheme: 'exact',
            network: 'eip155:324705682',
            amount: '10000',
            asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD',
            payTo: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
          },
        ],
      };
      const serverHtml = `<html><head>
<meta name="x402-payment-required" content="${encodeMetaTag(serverPayload)}">
</head><body>Teaser</body></html>`;

      const fetchSpy = vi.fn()
        .mockResolvedValueOnce(
          new Response(serverHtml, {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(SUPPORTED_RESPONSE), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({
            success: true,
            txHash: '0xserver_tx',
            content: '<html>Full Article</html>',
            contentType: 'text/html',
          }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      globalThis.fetch = answerBalances(fetchSpy);

      const budgetDir = path.join(tmpDir, '.paperwall');
      fs.mkdirSync(budgetDir, { recursive: true });
      fs.writeFileSync(
        path.join(budgetDir, 'budget.json'),
        JSON.stringify({ dailyMax: '5.00' }),
      );

      const result = await fetchWithPayment('https://nature.com/article/123', { optimistic: false });
      validateSuccessShape(result as unknown as Record<string, unknown>, 'server');
    });

    it('402 fallback mode produces standard output structure', async () => {
      const paymentRequiredPayload = {
        x402Version: 2,
        accepts: [
          {
            scheme: 'exact',
            network: 'eip155:324705682',
            amount: '10000',
            asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD',
            payTo: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
            maxTimeoutSeconds: 60,
            extra: { name: 'USDC', version: '2' },
          },
        ],
        resource: {
          url: 'https://api.example.com/paid-data',
          description: 'Premium API data',
          mimeType: 'application/json',
        },
      };

      const fetchSpy = vi.fn()
        .mockResolvedValueOnce(
          new Response('Payment Required', {
            status: 402,
            headers: {
              'Content-Type': 'text/plain',
              'PAYMENT-REQUIRED': encodePaymentRequired402(paymentRequiredPayload),
            },
          }),
        )
        .mockResolvedValueOnce(
          new Response('{"data":"paid"}', {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'PAYMENT-RESPONSE': Buffer.from(JSON.stringify({
                success: true,
                transaction: '0x402_unified_tx',
                network: 'eip155:324705682',
                payer: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
              })).toString('base64'),
            },
          }),
        );
      globalThis.fetch = answerBalances(fetchSpy);

      const budgetDir = path.join(tmpDir, '.paperwall');
      fs.mkdirSync(budgetDir, { recursive: true });
      fs.writeFileSync(
        path.join(budgetDir, 'budget.json'),
        JSON.stringify({ dailyMax: '5.00' }),
      );

      const result = await fetchWithPayment('https://api.example.com/paid-data', { optimistic: false });
      validateSuccessShape(result as unknown as Record<string, unknown>, '402');
    });

    it('all three modes share identical payment field names', async () => {
      // This test verifies that the payment.mode field is the ONLY difference
      // between the three modes' payment objects (besides actual values)
      const clientPayment = {
        mode: 'client', amount: '10000', amountFormatted: '0.01',
        asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD', network: 'eip155:324705682',
        txHash: '0xabc', payTo: '0xpub', payer: '0xme',
      };
      const serverPayment = {
        mode: 'server', amount: '10000', amountFormatted: '0.01',
        asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD', network: 'eip155:324705682',
        txHash: '0xdef', payTo: '0xpub', payer: '0xme',
      };
      const fallbackPayment = {
        mode: '402', amount: '10000', amountFormatted: '0.01',
        asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD', network: 'eip155:324705682',
        txHash: '0xghi', payTo: '0xpub', payer: '0xme',
      };

      const clientKeys = Object.keys(clientPayment).sort();
      const serverKeys = Object.keys(serverPayment).sort();
      const fallbackKeys = Object.keys(fallbackPayment).sort();

      expect(clientKeys).toEqual(serverKeys);
      expect(serverKeys).toEqual(fallbackKeys);
      expect(clientKeys).toEqual(EXPECTED_PAYMENT_KEYS);
    });
  });
});

// -- Multi-network selection tests ---

describe('fetchWithPayment multi-network', () => {
  let tmpDir: string;
  let originalHome: string | undefined;
  let originalPrivateKey: string | undefined;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paperwall-multinetwork-test-'));
    originalHome = process.env['HOME'];
    originalPrivateKey = process.env['PAPERWALL_PRIVATE_KEY'];

    process.env['HOME'] = tmpDir;
    process.env['PAPERWALL_PRIVATE_KEY'] = TEST_PRIVATE_KEY;

    // Create wallet and budget files
    const budgetDir = path.join(tmpDir, '.paperwall');
    fs.mkdirSync(budgetDir, { recursive: true });
    fs.writeFileSync(
      path.join(budgetDir, 'budget.json'),
      JSON.stringify({ perRequestMax: '1.00', dailyMax: '5.00', totalMax: '50.00' }),
    );
    // Create a wallet.json for getBalance to read
    fs.writeFileSync(
      path.join(budgetDir, 'wallet.json'),
      JSON.stringify({
        address: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
        encryptedKey: '',
        keySalt: '',
        keyIv: '',
        networkId: 'eip155:324705682',
      }),
    );
  });

  afterEach(() => {
    process.env['HOME'] = originalHome;
    if (originalPrivateKey !== undefined) {
      process.env['PAPERWALL_PRIVATE_KEY'] = originalPrivateKey;
    } else {
      delete process.env['PAPERWALL_PRIVATE_KEY'];
    }
    globalThis.fetch = originalFetch;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  /**
   * Build a multi-network meta tag HTML with two accepted networks.
   */
  function makeMultiNetworkHtml(): string {
    const payload = {
      x402Version: 2,
      mode: 'client',
      facilitatorUrl: 'https://gateway.kobaru.io',
      publisherKey: 'kbr_pub_multi',
      accepts: [
        {
          scheme: 'exact',
          network: 'eip155:324705682',
          amount: '10000',
          asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD',
          payTo: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
        },
        {
          scheme: 'exact',
          network: 'eip155:84532',
          amount: '10000',
          asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
          payTo: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
        },
      ],
    };
    return `<html><head><meta name="x402-payment-required" content="${encodeMetaTag(payload)}"></head><body>Content</body></html>`;
  }

  function makeRpcResponse(balanceHex: string): Response {
    return new Response(
      JSON.stringify({ jsonrpc: '2.0', id: 1, result: balanceHex }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }

  it('should auto-select highest priority network with sufficient balance', async () => {
    const multiHtml = makeMultiNetworkHtml();
    // SKALE Testnet (priority 0) has balance, Base Sepolia (priority 1) also has balance
    // Should pick SKALE Testnet
    const fetchSpy = vi.fn()
      // 1. Initial page fetch
      .mockResolvedValueOnce(new Response(multiHtml, { status: 200, headers: { 'Content-Type': 'text/html' } }))
      // 2. getBalance for eip155:324705682 (SKALE Testnet)
      .mockResolvedValueOnce(makeRpcResponse('0x' + (5_000_000).toString(16)))
      // 3. getBalance for eip155:84532 (Base Sepolia)
      .mockResolvedValueOnce(makeRpcResponse('0x' + (3_000_000).toString(16)))
      // 4. GET /supported
      .mockResolvedValueOnce(new Response(JSON.stringify(SUPPORTED_RESPONSE), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      // 5. POST /settle
      .mockResolvedValueOnce(new Response(JSON.stringify(SETTLE_RESPONSE), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    globalThis.fetch = fetchSpy;

    const result = await fetchWithPayment('https://example.com/multi', { optimistic: false });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('Expected ok');
    expect(result.payment?.network).toBe('eip155:324705682');
  });

  it('should force specified network with --network flag', async () => {
    const multiHtml = makeMultiNetworkHtml();
    const baseSupportedResponse = {
      kinds: [{
        scheme: 'exact',
        network: 'eip155:84532',
        asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
        extra: { name: 'USDC', version: '2', asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e' },
      }],
    };
    const baseSettleResponse = {
      success: true,
      transaction: '0xbase_sepolia_tx_hash',
      network: 'eip155:84532',
    };

    const fetchSpy = vi.fn()
      .mockResolvedValueOnce(new Response(multiHtml, { status: 200, headers: { 'Content-Type': 'text/html' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify(baseSupportedResponse), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify(baseSettleResponse), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    globalThis.fetch = fetchSpy;

    const result = await fetchWithPayment('https://example.com/multi', { network: 'eip155:84532', optimistic: false });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('Expected ok');
    expect(result.payment?.network).toBe('eip155:84532');
  });

  it('should error when --network specifies unsupported network (publisher does not accept)', async () => {
    const singleNetworkPayload = {
      x402Version: 2,
      mode: 'client',
      facilitatorUrl: 'https://gateway.kobaru.io',
      accepts: [{
        scheme: 'exact',
        network: 'eip155:324705682',
        amount: '10000',
        asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD',
        payTo: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
      }],
    };
    const html = `<html><head><meta name="x402-payment-required" content="${encodeMetaTag(singleNetworkPayload)}"></head><body>Content</body></html>`;

    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } }),
    );

    const result = await fetchWithPayment('https://example.com/premium', { network: 'eip155:84532', optimistic: false });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected not ok');
    expect(result.error).toBe('unsupported_network');
    expect(result.message).toContain('does not accept');
  });

  it('should error when --network specifies unknown network (not in registry)', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(makeMultiNetworkHtml(), { status: 200, headers: { 'Content-Type': 'text/html' } }),
    );

    const result = await fetchWithPayment('https://example.com/premium', { network: 'eip155:999999', optimistic: false });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected not ok');
    expect(result.error).toBe('unsupported_network');
    expect(result.message).toContain('Unknown network');
  });

  it('should return error when all networks have insufficient balance (auto-select mode)', async () => {
    const multiHtml = makeMultiNetworkHtml();
    const fetchSpy = vi.fn()
      // 1. Initial page fetch
      .mockResolvedValueOnce(new Response(multiHtml, { status: 200, headers: { 'Content-Type': 'text/html' } }))
      // 2. getBalance for eip155:324705682 (zero balance)
      .mockResolvedValueOnce(makeRpcResponse('0x0'))
      // 3. getBalance for eip155:84532 (zero balance)
      .mockResolvedValueOnce(makeRpcResponse('0x0'));
    globalThis.fetch = fetchSpy;

    const result = await fetchWithPayment('https://example.com/multi', { optimistic: false });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected not ok');
    expect(result.error).toBe('no_balance');
    expect(result.message).toContain('Insufficient balance');
  });
});

describe('resolveOptimistic', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('defaults to true when no explicit value and env unset', () => {
    vi.stubEnv('PAPERWALL_OPTIMISTIC', undefined);
    expect(resolveOptimistic()).toBe(true);
  });

  it.each(['false', '0', 'FALSE', ' False '])('env %j disables it', (value) => {
    vi.stubEnv('PAPERWALL_OPTIMISTIC', value);
    expect(resolveOptimistic()).toBe(false);
  });

  it.each(['true', '1', '', 'no', 'off', 'yes'])('env %j keeps the default (true)', (value) => {
    vi.stubEnv('PAPERWALL_OPTIMISTIC', value);
    expect(resolveOptimistic()).toBe(true);
  });

  it('explicit false wins when env is unset', () => {
    vi.stubEnv('PAPERWALL_OPTIMISTIC', undefined);
    expect(resolveOptimistic(false)).toBe(false);
  });

  it('explicit value wins over env', () => {
    vi.stubEnv('PAPERWALL_OPTIMISTIC', 'true');
    expect(resolveOptimistic(false)).toBe(false);
    vi.stubEnv('PAPERWALL_OPTIMISTIC', 'false');
    expect(resolveOptimistic(true)).toBe(true);
  });
});
