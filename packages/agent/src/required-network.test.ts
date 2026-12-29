import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ExecutionEventBus, RequestContext } from '@a2a-js/sdk/server';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { fetchWithPayment } from './payment-engine.js';
import { resolveRequiredNetwork } from './networks.js';
import { registerTools } from './mcp/tools.js';
import { PaperwallExecutor } from './server/executor.js';
import { resolveServerConfig } from './server/config.js';
import { usePaidSite, PAGES, SKALE_TEST, BASE_REAL } from './__tests__/helpers/paid-site.js';

type FetchTool = (args: { url: string; maxPrice: string }) => Promise<unknown>;

const site = usePaidSite();
const REAL_ONLY = [{ network: BASE_REAL, amount: '10000' }];
const REAL_FIRST = [...REAL_ONLY, { network: SKALE_TEST, amount: '10000' }];

async function payWithA2A(url: string): Promise<void> {
  const { authTtl, network } = resolveServerConfig({});
  const context = {
    taskId: 't',
    contextId: 'c',
    userMessage: { messageId: 'm', role: 1, parts: [{ content: { $case: 'data', value: { url, maxPrice: '1' } } }] },
  };
  await new PaperwallExecutor({ authTtl, network }).execute(
    context as unknown as RequestContext,
    { publish: () => {}, finished: () => {} } as unknown as ExecutionEventBus,
  );
}

async function payWithMcp(url: string): Promise<void> {
  const tools = new Map<string, FetchTool>();
  const server = { tool: (name: string, ...rest: unknown[]) => tools.set(name, rest.at(-1) as FetchTool) };
  registerTools(server as unknown as McpServer);
  await tools.get('fetch_url')?.({ url, maxPrice: '1' });
}

const payWithFetch = async (url: string): Promise<void> => {
  await fetchWithPayment(url, { maxPrice: '1' });
};

describe.each([
  ['fetch', payWithFetch],
  ['the A2A server', payWithA2A],
  ['the MCP server', payWithMcp],
])('PAPERWALL_NETWORK on a test network, paying with %s', (_name, pay) => {
  it.each(Object.entries(PAGES))('never pays with real money (%s page)', async (_mode, url) => {
    vi.stubEnv('PAPERWALL_NETWORK', SKALE_TEST);
    site.offers = REAL_ONLY;
    await pay(url);
    expect(site.signed).toEqual([]);

    site.offers = REAL_FIRST;
    await pay(url);
    expect(site.signed).toEqual([SKALE_TEST]);
  });
});

describe('required network', () => {
  it.each(Object.entries(PAGES))('refuses a site that does not accept it (%s page)', async (_mode, url) => {
    site.offers = REAL_ONLY;
    const result = await fetchWithPayment(url, { maxPrice: '1', network: SKALE_TEST });
    expect(result).toMatchObject({ ok: false, error: 'unsupported_network', message: expect.stringContaining(BASE_REAL) });
  });

  it('lets the flag win over PAPERWALL_NETWORK', async () => {
    vi.stubEnv('PAPERWALL_NETWORK', SKALE_TEST);
    site.offers = REAL_FIRST;
    await fetchWithPayment(PAGES['402'], { maxPrice: '1', network: BASE_REAL });
    expect(site.signed).toEqual([BASE_REAL]);
  });

  it('uses the network of server.json', async () => {
    const dir = path.join(process.env['HOME'] ?? '', '.paperwall');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'server.json'), JSON.stringify({ network: SKALE_TEST }));
    site.offers = REAL_ONLY;
    await payWithA2A(PAGES['402']);
    expect(site.signed).toEqual([]);
  });

  it('is unset by default and when PAPERWALL_NETWORK is empty', () => {
    expect(resolveRequiredNetwork()).toBeUndefined();
    vi.stubEnv('PAPERWALL_NETWORK', '');
    expect(resolveRequiredNetwork()).toBeUndefined();
    expect(resolveServerConfig({}).network).toBeUndefined();
  });

  it.each(['', 'eip155:1', 'base'])('rejects "%s" as an explicit network', (network) => {
    expect(() => resolveRequiredNetwork(network)).toThrow('unsupported network');
    expect(() => resolveServerConfig({ network })).toThrow('unsupported network');
  });

  it('refuses to pay when PAPERWALL_NETWORK is unknown', async () => {
    vi.stubEnv('PAPERWALL_NETWORK', 'eip155:1');
    const result = await fetchWithPayment(PAGES['402'], { maxPrice: '1' });
    expect(result).toMatchObject({ ok: false, error: 'unsupported_network' });
    expect(site.signed).toEqual([]);
  });
});
