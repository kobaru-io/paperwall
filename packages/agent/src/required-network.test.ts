import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { buildProgram } from './cli.js';
import { fetchWithPayment } from './payment-engine.js';
import { resolveRequiredNetwork } from './networks.js';
import { startMcpServer } from './mcp/index.js';
import { registerTools } from './mcp/tools.js';
import { createServer } from './server/index.js';
import { resolveServerConfig } from './server/config.js';
import { usePaidSite, PAGES, SKALE_TEST, SKALE_REAL, BASE_REAL } from './__tests__/helpers/paid-site.js';

// `mcp` must not take over stdin; `serve` runs for real, observed to close its server
vi.mock('./mcp/index.js', () => ({ startMcpServer: vi.fn() }));
vi.mock('./server/index.js', { spy: true });

type FetchTool = (args: { url: string; maxPrice: string }) => Promise<unknown>;

const site = usePaidSite();
const realFetch = globalThis.fetch; // usePaidSite replaces it during each test
const REAL_ONLY = [{ network: BASE_REAL, amount: '10000' }];
const REAL_FIRST = [...REAL_ONLY, { network: SKALE_TEST, amount: '10000' }];

afterEach(() => {
  for (const result of vi.mocked(createServer).mock.settledResults) {
    if (result.type === 'fulfilled') result.value.httpServer.close();
  }
  process.exitCode = undefined;
  vi.clearAllMocks();
});

async function sendToA2A(serverUrl: string, url: string): Promise<void> {
  const response = await realFetch(`${serverUrl}/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'message/send',
      params: { message: { kind: 'message', messageId: 'm', role: 'user', parts: [{ kind: 'data', data: { url, maxPrice: '1' } }] } },
    }),
  });
  expect(await response.json()).toMatchObject({ result: { kind: 'task' } });
}

async function payWithA2A(url: string): Promise<void> {
  const { network } = resolveServerConfig({});
  const server = await createServer({ port: 0, host: '127.0.0.1', networks: [], network });
  await sendToA2A(server.url, url);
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

function writeServerConfig(config: Record<string, unknown>): void {
  const dir = path.join(process.env['HOME'] ?? '', '.paperwall');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'server.json'), JSON.stringify(config));
}

/** Run a paperwall command. Returns its stdout and the codes it exited with. */
async function runCli(...args: string[]): Promise<{ stdout: string; exitCodes: unknown[] }> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const logError = vi.spyOn(console, 'error').mockImplementation(() => {});
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as unknown as typeof process.exit);
  const onSignal = vi.spyOn(process, 'on').mockReturnThis();
  try {
    await buildProgram().parseAsync(['node', 'paperwall', ...args]);
    return { stdout: log.mock.calls.flat().join('\n'), exitCodes: exit.mock.calls.flat() };
  } finally {
    for (const spy of [log, logError, stderr, exit, onSignal]) spy.mockRestore();
  }
}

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
    writeServerConfig({ network: SKALE_TEST });
    site.offers = REAL_ONLY;
    await payWithA2A(PAGES['402']);
    expect(site.signed).toEqual([]);
  });

  it('prefers the flag, then PAPERWALL_NETWORK, then server.json', () => {
    writeServerConfig({ network: BASE_REAL });
    expect(resolveServerConfig({}).network).toBe(BASE_REAL);
    vi.stubEnv('PAPERWALL_NETWORK', SKALE_REAL);
    expect(resolveServerConfig({}).network).toBe(SKALE_REAL);
    expect(resolveServerConfig({ network: SKALE_TEST }).network).toBe(SKALE_TEST);
  });

  it.each([8453, '', ' ', null])('rejects %j as the network of server.json', (network) => {
    writeServerConfig({ network });
    expect(() => resolveServerConfig({})).toThrow(/"network" in server\.json/);
  });

  it('is unset when server.json leaves it out', () => {
    writeServerConfig({ port: 4000 });
    expect(resolveServerConfig({}).network).toBeUndefined();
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

describe('--network', () => {
  // PAPERWALL_NETWORK would pay with real money: the flag has to win
  it('fetch pays only on it', async () => {
    vi.stubEnv('PAPERWALL_NETWORK', BASE_REAL);
    site.offers = REAL_FIRST;
    await runCli('fetch', PAGES['402'], '--max-price', '1', '--network', SKALE_TEST);
    expect(site.signed).toEqual([SKALE_TEST]);
  });

  it('serve pays only on it', async () => {
    vi.stubEnv('PAPERWALL_NETWORK', BASE_REAL);
    site.offers = REAL_FIRST;
    await runCli('serve', '--port', '0', '--host', '127.0.0.1', '--network', SKALE_TEST);
    const server = await vi.mocked(createServer).mock.results[0]?.value;
    await sendToA2A(server.url, PAGES['402']);
    expect(site.signed).toEqual([SKALE_TEST]);
  });

  it('mcp pays only on it', async () => {
    vi.stubEnv('PAPERWALL_NETWORK', BASE_REAL);
    site.offers = REAL_FIRST;
    await runCli('mcp', '--network', SKALE_TEST);
    expect(startMcpServer).toHaveBeenCalledOnce();
    await payWithMcp(PAGES['402']);
    expect(site.signed).toEqual([SKALE_TEST]);
  });

  it('fetch refuses an unknown one before any request', async () => {
    const request = vi.spyOn(globalThis, 'fetch');
    const { stdout } = await runCli('fetch', PAGES['402'], '--network', 'eip155:1');
    expect(JSON.parse(stdout)).toMatchObject({ ok: false, error: 'unsupported_network' });
    expect(process.exitCode).toBe(2);
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    ['serve', createServer],
    ['mcp', startMcpServer],
  ])('%s does not start with an unknown one, from the flag or PAPERWALL_NETWORK', async (command, start) => {
    expect((await runCli(command, '--network', 'eip155:1')).exitCodes).toEqual([1]);
    vi.stubEnv('PAPERWALL_NETWORK', 'eip155:1');
    const { stdout, exitCodes } = await runCli(command);
    expect(JSON.parse(stdout)).toMatchObject({ ok: false, message: 'unsupported network: eip155:1' });
    expect(exitCodes).toEqual([1]);
    expect(start).not.toHaveBeenCalled();
  });
});
