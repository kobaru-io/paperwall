import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

// Mock business logic before importing the server
vi.mock('../wallet.js', () => ({
  getAddress: vi.fn(),
  getBalance: vi.fn(),
}));

vi.mock('../history.js', () => ({
  getTodayTotal: vi.fn(),
  getLifetimeTotal: vi.fn(),
  getRecent: vi.fn(),
}));

vi.mock('../storage.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../storage.js')>();
  return {
    ...actual,
    readJsonFile: vi.fn(),
  };
});

// Mock orchestrateFetch to prevent any side effects
vi.mock('../server/request-orchestrator.js', () => ({
  orchestrateFetch: vi.fn(),
}));

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from './index.js';
import { getAddress, getBalance } from '../wallet.js';
import { getTodayTotal, getLifetimeTotal, getRecent } from '../history.js';
import { readJsonFile } from '../storage.js';
import { SKALE_TEST, BASE_TEST, SKALE_REAL, BASE_REAL } from '../__tests__/helpers/paid-site.js';
import type { HistoryEntry } from '../history.js';

/**
 * Serve budget.json through the mocked storage.readJsonFile: parsed content,
 * or an Error to throw (as JSON.parse does for a corrupt file).
 */
function mockBudgetFile(content: unknown): void {
  vi.mocked(readJsonFile).mockImplementation(((filename: string) => {
    if (filename !== 'budget.json') return null;
    if (content instanceof Error) throw content;
    return content;
  }) as typeof readJsonFile);
}

describe('wallet-info resource', () => {
  let tmpDir: string;
  let originalHome: string | undefined;
  let client: Client;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paperwall-res-'));
    originalHome = process.env['HOME'];
    process.env['HOME'] = tmpDir;
    fs.mkdirSync(path.join(tmpDir, '.paperwall'), { mode: 0o700 });

    vi.mocked(getTodayTotal).mockReturnValue('0');
    vi.mocked(getLifetimeTotal).mockReturnValue('0');
    vi.mocked(getRecent).mockReturnValue([]);
    vi.mocked(readJsonFile).mockReturnValue({
      address: '0xWallet',
      networkId: 'eip155:324705682',
      encryptedKey: 'x',
      keySalt: 'x',
      keyIv: 'x',
    });

    const server = createMcpServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test', version: '1.0.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    process.env['HOME'] = originalHome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.restoreAllMocks();
    await client.close();
  });

  it('returns address and network when wallet exists', async () => {
    vi.mocked(getAddress).mockResolvedValue('0x742d35Cc6634C0532925a3b844Bc9e7595f2bD28');

    const result = await client.readResource({ uri: 'paperwall://wallet/info' });
    const parsed = JSON.parse(result.contents[0]!.text as string);
    expect(parsed.address).toBe('0x742d35Cc6634C0532925a3b844Bc9e7595f2bD28');
    expect(parsed.network).toBe('eip155:324705682');
    expect(parsed.networkName).toBe('SKALE Testnet');
  });

  it('returns error when no wallet', async () => {
    vi.mocked(getAddress).mockRejectedValue(new Error('No wallet configured. Run: paperwall wallet create'));

    const result = await client.readResource({ uri: 'paperwall://wallet/info' });
    const parsed = JSON.parse(result.contents[0]!.text as string);
    expect(parsed.error).toBe('no_wallet');
    expect(parsed.message).toContain('No wallet configured');
  });
});

describe('wallet-balance resource', () => {
  let tmpDir: string;
  let originalHome: string | undefined;
  let client: Client;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paperwall-bal-'));
    originalHome = process.env['HOME'];
    process.env['HOME'] = tmpDir;
    vi.stubEnv('PAPERWALL_NETWORK', undefined);
    fs.mkdirSync(path.join(tmpDir, '.paperwall'), { mode: 0o700 });

    vi.mocked(getTodayTotal).mockReturnValue('0');
    vi.mocked(getLifetimeTotal).mockReturnValue('0');
    vi.mocked(getRecent).mockReturnValue([]);
    vi.mocked(readJsonFile).mockReturnValue(null);
    vi.mocked(getAddress).mockResolvedValue('0xWallet');

    const server = createMcpServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test', version: '1.0.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    process.env['HOME'] = originalHome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.restoreAllMocks();
    await client.close();
  });

  /** Answer with these balances. A network left out fails. */
  function mockBalances(balances: Readonly<Record<string, string>>): void {
    vi.mocked(getBalance).mockImplementation(async (network) => {
      const balanceFormatted = balances[network];
      if (balanceFormatted === undefined) throw new Error('RPC error: connection timeout');
      return { address: '0xWallet', balance: '1', balanceFormatted, asset: 'USDC', network };
    });
  }

  const ALL_FUNDED = { [SKALE_TEST]: '12.50', [BASE_TEST]: '3.00', [SKALE_REAL]: '2.00', [BASE_REAL]: '1.00' };

  async function readBalance(): Promise<Record<string, unknown> & { networks: Array<Record<string, unknown>> }> {
    const result = await client.readResource({ uri: 'paperwall://wallet/balance' });
    return JSON.parse(result.contents[0]!.text as string);
  }

  const listedNetworks = async (): Promise<unknown[]> => (await readBalance()).networks.map(({ network }) => network);

  function writePreference(content: string): void {
    fs.writeFileSync(path.join(tmpDir, '.paperwall', 'network.json'), content);
  }

  it('lists every network, and never shows a failed one as zero', async () => {
    mockBalances({ [SKALE_TEST]: '12.50', [BASE_TEST]: '0.00', [SKALE_REAL]: '2.00' });

    expect(await readBalance()).toEqual({
      address: '0xWallet',
      currency: 'USDC',
      networks: [
        { network: SKALE_TEST, name: 'SKALE Testnet', testnet: true, balance: '12.50' },
        { network: BASE_TEST, name: 'Base Sepolia', testnet: true, balance: '0.00' },
        { network: SKALE_REAL, name: 'SKALE Mainnet', testnet: false, balance: '2.00' },
        { network: BASE_REAL, name: 'Base Mainnet', testnet: false, error: 'unavailable' },
      ],
    });
  });

  it('follows the preference, which can change between two reads', async () => {
    mockBalances(ALL_FUNDED);
    writePreference('{"order":["base"],"fallback":true}');
    expect(await listedNetworks()).toEqual([BASE_TEST, SKALE_TEST, BASE_REAL, SKALE_REAL]);
    writePreference('{"order":["base"],"fallback":false}');
    expect(await listedNetworks()).toEqual([BASE_TEST, BASE_REAL]);
  });

  it('lists only the required network, whatever the preference', async () => {
    mockBalances(ALL_FUNDED);
    writePreference('not JSON');
    vi.stubEnv('PAPERWALL_NETWORK', SKALE_REAL);

    const parsed = await readBalance();
    expect(parsed.networks.map(({ network }) => network)).toEqual([SKALE_REAL]);
    expect(parsed).not.toHaveProperty('warning');
  });

  it.each([
    ['an invalid preference', () => writePreference('not JSON'), /^Every payment is refused now\. .*network\.json.*paperwall network reset/],
    ['an unsupported PAPERWALL_NETWORK', () => vi.stubEnv('PAPERWALL_NETWORK', 'eip155:1'), /^Every payment is refused now\. PAPERWALL_NETWORK/],
  ])('lists every network and warns when %s blocks payments', async (_label, block, warning) => {
    mockBalances(ALL_FUNDED);
    block();

    const parsed = await readBalance();
    expect(parsed.networks.map(({ network }) => network)).toEqual([SKALE_TEST, BASE_TEST, SKALE_REAL, BASE_REAL]);
    expect(parsed['warning']).toMatch(warning);
  });

  it('returns no_wallet error', async () => {
    vi.mocked(getAddress).mockRejectedValue(new Error('No wallet configured. Run: paperwall wallet create'));

    const result = await client.readResource({ uri: 'paperwall://wallet/balance' });
    const parsed = JSON.parse(result.contents[0]!.text as string);
    expect(parsed.error).toBe('no_wallet');
    expect(getBalance).not.toHaveBeenCalled();
  });

  it('returns rpc_error when no network answered, whatever the RPC says', async () => {
    vi.mocked(getBalance).mockRejectedValue(new Error('RPC error: No wallet'));
    const failure = { error: 'rpc_error', message: 'Failed to query balance: No network answered' };
    expect(await readBalance()).toEqual(failure);

    writePreference('not JSON');
    expect(await readBalance()).toEqual({ ...failure, warning: expect.stringMatching(/^Every payment is refused now\./) });
  });

  it('explains the warning in its description', async () => {
    const { resources } = await client.listResources();
    expect(resources.find(({ name }) => name === 'wallet-balance')?.description).toContain('"warning"');
  });
});

describe('budget-status resource', () => {
  let tmpDir: string;
  let originalHome: string | undefined;
  let client: Client;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paperwall-bud-'));
    originalHome = process.env['HOME'];
    process.env['HOME'] = tmpDir;
    fs.mkdirSync(path.join(tmpDir, '.paperwall'), { mode: 0o700 });

    vi.mocked(getAddress).mockResolvedValue('0xWallet');
    vi.mocked(getRecent).mockReturnValue([]);
    vi.mocked(readJsonFile).mockReturnValue(null);

    const server = createMcpServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test', version: '1.0.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    process.env['HOME'] = originalHome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.restoreAllMocks();
    await client.close();
  });

  it('returns configured: false when no budget', async () => {
    mockBudgetFile(null);

    const result = await client.readResource({ uri: 'paperwall://budget/status' });
    const parsed = JSON.parse(result.contents[0]!.text as string);
    expect(parsed.configured).toBe(false);
    expect(parsed.message).toContain('No budget configured');
  });

  it('returns budget status with remaining amounts', async () => {
    mockBudgetFile({ perRequestMax: '0.10', dailyMax: '5.00', totalMax: '50.00' });
    vi.mocked(getTodayTotal).mockReturnValue('2300000');
    vi.mocked(getLifetimeTotal).mockReturnValue('15750000');

    const result = await client.readResource({ uri: 'paperwall://budget/status' });
    const parsed = JSON.parse(result.contents[0]!.text as string);
    expect(parsed.configured).toBe(true);
    expect(parsed.limits.perRequest).toBe('0.10');
    expect(parsed.limits.daily).toBe('5.00');
    expect(parsed.spending.today).toBe('2.30');
    expect(parsed.spending.lifetime).toBe('15.75');
    expect(parsed.remaining.daily).toBe('2.70');
    expect(parsed.remaining.total).toBe('34.25');
  });

  it('returns null remaining when limits not configured', async () => {
    mockBudgetFile({ perRequestMax: '0.10' });
    vi.mocked(getTodayTotal).mockReturnValue('0');
    vi.mocked(getLifetimeTotal).mockReturnValue('0');

    const result = await client.readResource({ uri: 'paperwall://budget/status' });
    const parsed = JSON.parse(result.contents[0]!.text as string);
    expect(parsed.remaining.daily).toBeNull();
    expect(parsed.remaining.total).toBeNull();
  });

  it('clamps remaining to 0.00 when spending exceeds limit', async () => {
    mockBudgetFile({ dailyMax: '5.00', totalMax: '50.00' });
    vi.mocked(getTodayTotal).mockReturnValue('5500000'); // spent $5.50 vs $5.00 limit
    vi.mocked(getLifetimeTotal).mockReturnValue('50100000'); // spent $50.10 vs $50.00 limit

    const result = await client.readResource({ uri: 'paperwall://budget/status' });
    const parsed = JSON.parse(result.contents[0]!.text as string);
    expect(parsed.remaining.daily).toBe('0.00');
    expect(parsed.remaining.total).toBe('0.00');
  });

  it.each([
    [{ perRequestMax: '0.10', dailyMax: '0x10' }, ['dailyMax']],
    [{ dailyMax: 0, totalMax: '+1' }, ['dailyMax', 'totalMax']],
    [{ totalMax: '' }, ['totalMax']],
  ])('reports a malformed stored budget %j as invalid_budget instead of throwing', async (budget, keys) => {
    mockBudgetFile(budget);
    vi.mocked(getTodayTotal).mockReturnValue('0');
    vi.mocked(getLifetimeTotal).mockReturnValue('0');

    const result = await client.readResource({ uri: 'paperwall://budget/status' });
    const parsed = JSON.parse(result.contents[0]!.text as string);
    expect(parsed.configured).toBe(true);
    expect(parsed.valid).toBe(false);
    expect(parsed.error).toBe('invalid_budget');
    expect(parsed.invalidKeys).toEqual(keys);
    expect(parsed.remaining).toBeUndefined();
  });

  it.each([
    ['unparseable JSON', new SyntaxError('Expected property name or \'}\' in JSON at position 1')],
    ['0', 0],
    ['false', false],
    ['""', ''],
  ])('reports budget.json containing %s as invalid_budget naming budget.json', async (_label, content) => {
    mockBudgetFile(content);

    const result = await client.readResource({ uri: 'paperwall://budget/status' });
    const parsed = JSON.parse(result.contents[0]!.text as string);
    expect(parsed.configured).toBe(true);
    expect(parsed.valid).toBe(false);
    expect(parsed.error).toBe('invalid_budget');
    expect(parsed.invalidKeys).toEqual(['budget.json']);
    expect(parsed.message).toContain('budget.json');
  });
});

describe('payment-history resource', () => {
  let tmpDir: string;
  let originalHome: string | undefined;
  let client: Client;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paperwall-hist-'));
    originalHome = process.env['HOME'];
    process.env['HOME'] = tmpDir;
    fs.mkdirSync(path.join(tmpDir, '.paperwall'), { mode: 0o700 });

    vi.mocked(getAddress).mockResolvedValue('0xWallet');
    vi.mocked(getTodayTotal).mockReturnValue('0');
    vi.mocked(getLifetimeTotal).mockReturnValue('0');
    vi.mocked(readJsonFile).mockReturnValue(null);

    const server = createMcpServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test', version: '1.0.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    process.env['HOME'] = originalHome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.restoreAllMocks();
    await client.close();
  });

  it('returns empty history', async () => {
    vi.mocked(getRecent).mockReturnValue([]);

    const result = await client.readResource({ uri: 'paperwall://history/recent' });
    const parsed = JSON.parse(result.contents[0]!.text as string);
    expect(parsed.count).toBe(0);
    expect(parsed.entries).toEqual([]);
  });

  it('returns history entries with amountFormatted', async () => {
    const entries: HistoryEntry[] = [
      { ts: '2026-02-19T10:00:00Z', url: 'https://example.com', amount: '50000', asset: 'USDC', network: 'eip155:324705682', txHash: '0xabc', mode: 'client' },
      { ts: '2026-02-19T09:00:00Z', url: 'https://other.com', amount: '100000', asset: 'USDC', network: 'eip155:324705682', txHash: '0xdef', mode: '402' },
    ];
    vi.mocked(getRecent).mockReturnValue(entries);

    const result = await client.readResource({ uri: 'paperwall://history/recent' });
    const parsed = JSON.parse(result.contents[0]!.text as string);
    expect(parsed.count).toBe(2);
    expect(parsed.entries[0].amountFormatted).toBe('0.05');
    expect(parsed.entries[1].amountFormatted).toBe('0.10');
    expect(parsed.entries[0].mode).toBe('client');
  });
  it('shows the status and the error of an entry', async () => {
    vi.mocked(getRecent).mockReturnValue([
      { ts: '2026-02-19T10:00:00Z', url: 'https://example.com', amount: '50000', asset: 'USDC', network: 'eip155:324705682', txHash: '', mode: 'client', status: 'failed', error: 'fetch failed' },
      { ts: '2026-02-19T09:00:00Z', url: 'https://other.com', amount: '100000', asset: 'USDC', network: 'eip155:324705682', txHash: '0xdef', mode: '402' },
    ]);

    const result = await client.readResource({ uri: 'paperwall://history/recent' });
    const { entries } = JSON.parse(result.contents[0]!.text as string);
    expect(entries[0]).toMatchObject({ status: 'failed', error: 'fetch failed' });
    expect(entries[1]).not.toHaveProperty('status');
    expect(entries[1]).not.toHaveProperty('error');
  });
});
