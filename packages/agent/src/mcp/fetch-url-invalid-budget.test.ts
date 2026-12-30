import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from './index.js';

// Real orchestrator, payment engine and budget: only the network is mocked.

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

describe('fetch_url with an unparseable budget.json', () => {
  let tmpDir: string;
  let originalHome: string | undefined;
  let originalPrivateKey: string | undefined;
  let client: Client;
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paperwall-mcp-budget-'));
    originalHome = process.env['HOME'];
    originalPrivateKey = process.env['PAPERWALL_PRIVATE_KEY'];
    process.env['HOME'] = tmpDir;
    process.env['PAPERWALL_PRIVATE_KEY'] = TEST_PRIVATE_KEY;
    fs.mkdirSync(path.join(tmpDir, '.paperwall'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(tmpDir, '.paperwall', 'budget.json'), '{bad');

    const server = createMcpServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test', version: '1.0.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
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

  it('returns invalid_budget with invalidKeys, not a retryable network_error', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(PAID_HTML, { status: 200, headers: { 'Content-Type': 'text/html' } }),
    );

    const result = await client.callTool({
      name: 'fetch_url',
      arguments: { url: 'https://example.com/premium', maxPrice: '0.05' },
    });

    expect(result.isError).toBe(true);
    const parsed = JSON.parse((result.content as Array<{ text: string }>)[0]!.text) as {
      ok: boolean; error: string; message: string; invalidKeys?: string[];
    };
    expect(parsed.ok).toBe(false);
    expect(parsed.error).toBe('invalid_budget');
    expect(parsed.invalidKeys).toEqual(['budget.json']);
    expect(parsed.message).toContain('budget.json');
  });
});
