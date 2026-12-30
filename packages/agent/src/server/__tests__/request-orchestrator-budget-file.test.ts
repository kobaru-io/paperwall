import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { orchestrateFetch } from '../request-orchestrator.js';

// Real budget, storage, payment engine and receipts: only the network is mocked.

const TEST_PRIVATE_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

const CLIENT_META_PAYLOAD = {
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

const PAID_HTML = `<html><head><meta name="x402-payment-required" content="${
  Buffer.from(JSON.stringify(CLIENT_META_PAYLOAD)).toString('base64')
}"></head><body>Premium</body></html>`;

const FREE_HTML = '<html><body><p>Free content</p></body></html>';

function htmlResponse(html: string): Response {
  return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } });
}

describe('orchestrateFetch with an unparseable budget.json', () => {
  let tmpDir: string;
  let originalHome: string | undefined;
  let originalPrivateKey: string | undefined;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paperwall-orch-budget-'));
    originalHome = process.env['HOME'];
    originalPrivateKey = process.env['PAPERWALL_PRIVATE_KEY'];
    process.env['HOME'] = tmpDir;
    process.env['PAPERWALL_PRIVATE_KEY'] = TEST_PRIVATE_KEY;
    fs.mkdirSync(path.join(tmpDir, '.paperwall'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(tmpDir, '.paperwall', 'budget.json'), '{bad');
  });

  afterEach(() => {
    if (originalHome === undefined) delete process.env['HOME'];
    else process.env['HOME'] = originalHome;
    if (originalPrivateKey !== undefined) {
      process.env['PAPERWALL_PRIVATE_KEY'] = originalPrivateKey;
    } else {
      delete process.env['PAPERWALL_PRIVATE_KEY'];
    }
    globalThis.fetch = originalFetch;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('declines a paid page with invalid_budget naming budget.json, before any facilitator call', async () => {
    const fetchSpy = vi.fn().mockResolvedValueOnce(htmlResponse(PAID_HTML));
    globalThis.fetch = fetchSpy;

    const result = await orchestrateFetch({
      url: 'https://example.com/premium',
      maxPrice: '0.05',
      agentId: null,
      requestSource: 'a2a-rpc',
      authTtl: 0,
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected failure');
    expect(result.error).toBe('invalid_budget');
    expect(result.invalidKeys).toEqual(['budget.json']);
    const requested = fetchSpy.mock.calls.map(([input]) => String(input));
    expect(requested.filter((target) => /\/(supported|settle)$/.test(target))).toEqual([]);
    expect(result.receipt.ap2Stage).toBe('declined');
    expect(result.receipt.authorization.requestedAmount).toBe('0.01');
    expect(result.receipt.decline).toEqual(expect.objectContaining({
      reason: 'invalid_budget',
      limit: 'invalid_budget',
      requestedAmount: '0.01',
    }));
  });

  it('still serves free content, recording no stored limits', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(htmlResponse(FREE_HTML));

    const result = await orchestrateFetch({
      url: 'https://example.com/free',
      agentId: null,
      requestSource: 'a2a-rpc',
      authTtl: 0,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(`Expected success, got ${result.error}`);
    expect(result.content).toContain('Free content');
    expect(result.receipt.authorization.perRequestLimit).toBeNull();
    expect(result.receipt.authorization.dailyLimit).toBeNull();
    expect(result.receipt.authorization.totalLimit).toBeNull();
  });
});
