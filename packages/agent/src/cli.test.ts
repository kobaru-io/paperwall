import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { buildProgram } from './cli.js';
import { bigintReplacer, outputJson } from './output.js';
import { appendPayment } from './history.js';
import { getAllNetworks } from './networks.js';
import { setNetworkPreference } from './network-preference.js';

/** Well-known Hardhat test key. */
const TEST_PRIVATE_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

describe('CLI', () => {
  let originalHome: string | undefined;
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paperwall-cli-test-'));
    originalHome = process.env['HOME'];
    process.env['HOME'] = tmpDir;
  });

  afterEach(() => {
    process.env['HOME'] = originalHome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  /** Capture stdout JSON lines and exit codes (outputError calls process.exit). */
  function captureExit(): { logs: string[]; exitCodes: Array<number | undefined> } {
    const logs: string[] = [];
    const exitCodes: Array<number | undefined> = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(String(args[0]));
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      exitCodes.push(code);
    }) as typeof process.exit);
    return { logs, exitCodes };
  }

  /** Write budget.json verbatim, as an older version (or a hand edit) could have. */
  function writeRawBudget(content: unknown): void {
    fs.mkdirSync(path.join(tmpDir, '.paperwall'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, '.paperwall', 'budget.json'), JSON.stringify(content));
  }

  describe('wallet create', () => {
    it('should create a wallet and output JSON with address', async () => {
      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
        logs.push(String(args[0]));
      });

      const program = buildProgram();
      await program.parseAsync(['node', 'test', 'wallet', 'create']);

      expect(logs.length).toBeGreaterThanOrEqual(1);
      const output = JSON.parse(logs[0] as string) as { ok: boolean; address: string; network: string; storagePath: string };
      expect(output.ok).toBe(true);
      expect(output.address).toMatch(/^0x[0-9a-fA-F]{40}$/);
      expect(output.network).toBe('eip155:324705682');
      expect(output.storagePath).toContain('wallet.json');
    });

    it('should accept custom network', async () => {
      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
        logs.push(String(args[0]));
      });

      const program = buildProgram();
      await program.parseAsync([
        'node', 'test', 'wallet', 'create',
        '--network', 'eip155:1187947933',
      ]);

      const output = JSON.parse(logs[0] as string) as { network: string };
      expect(output.network).toBe('eip155:1187947933');
    });
  });

  describe('wallet import', () => {
    it('should import a private key and output JSON with address', async () => {
      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
        logs.push(String(args[0]));
      });

      const program = buildProgram();
      await program.parseAsync([
        'node', 'test', 'wallet', 'import',
        '--key', '0x' + 'a'.repeat(64),
      ]);

      expect(logs.length).toBeGreaterThanOrEqual(1);
      const output = JSON.parse(logs[0] as string) as { ok: boolean; address: string; network: string; storagePath: string };
      expect(output.ok).toBe(true);
      expect(output.address).toMatch(/^0x[0-9a-fA-F]{40}$/);
      expect(output.network).toBe('eip155:324705682');
      expect(output.storagePath).toContain('wallet.json');
    });

    it('should accept custom network on import', async () => {
      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
        logs.push(String(args[0]));
      });

      const program = buildProgram();
      await program.parseAsync([
        'node', 'test', 'wallet', 'import',
        '--key', '0x' + 'b'.repeat(64),
        '--network', 'eip155:1187947933',
      ]);

      const output = JSON.parse(logs[0] as string) as { network: string };
      expect(output.network).toBe('eip155:1187947933');
    });

    it('should error on invalid key', async () => {
      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
        logs.push(String(args[0]));
      });
      vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
      vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

      const program = buildProgram();
      await program.parseAsync([
        'node', 'test', 'wallet', 'import',
        '--key', '0xbadkey',
      ]);

      const output = JSON.parse(logs[0] as string) as { ok: boolean; error: string };
      expect(output.ok).toBe(false);
      expect(output.error).toBe('wallet_import_failed');
    });
  });

  describe('wallet address', () => {
    it('should output wallet address as JSON', async () => {
      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
        logs.push(String(args[0]));
      });

      // First create a wallet
      const program1 = buildProgram();
      await program1.parseAsync(['node', 'test', 'wallet', 'create']);

      logs.length = 0;

      // Then get address
      const program2 = buildProgram();
      await program2.parseAsync(['node', 'test', 'wallet', 'address']);

      const output = JSON.parse(logs[0] as string) as { ok: boolean; address: string };
      expect(output.ok).toBe(true);
      expect(output.address).toMatch(/^0x/);
    });
  });

  describe('wallet balance', () => {
    it('should output human-friendly balance for specific network', async () => {
      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
        logs.push(String(args[0]));
      });

      const program1 = buildProgram();
      await program1.parseAsync(['node', 'test', 'wallet', 'create']);
      logs.length = 0;

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x4c4b40' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      const program2 = buildProgram();
      await program2.parseAsync(['node', 'test', 'wallet', 'balance', '--network', 'eip155:324705682']);

      expect(logs.some(l => l.includes('Balance:') && l.includes('5.00 USDC'))).toBe(true);
      expect(logs.some(l => l.includes('Network:') && l.includes('SKALE Testnet'))).toBe(true);
    });

    it('should output JSON with --json flag for specific network', async () => {
      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
        logs.push(String(args[0]));
      });

      const program1 = buildProgram();
      await program1.parseAsync(['node', 'test', 'wallet', 'create']);
      logs.length = 0;

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x4c4b40' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

      const program2 = buildProgram();
      await program2.parseAsync(['node', 'test', 'wallet', 'balance', '--json', '--network', 'eip155:324705682']);

      const output = JSON.parse(logs[0] as string) as {
        ok: boolean;
        balanceFormatted: string;
        asset: string;
        network: string;
      };
      expect(output.ok).toBe(true);
      expect(output.balanceFormatted).toBe('5.00');
      expect(output.asset).toBe('USDC');
      expect(output.network).toBe('SKALE Testnet (eip155:324705682)');
    });

    it('should show all 4 networks when no --network specified', async () => {
      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
        logs.push(String(args[0]));
      });

      const program1 = buildProgram();
      await program1.parseAsync(['node', 'test', 'wallet', 'create']);
      logs.length = 0;

      // Mock 4 RPC calls (one per network)
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      fetchSpy
        .mockResolvedValueOnce(new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x' + (1_500_000).toString(16) }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x0' }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x' + (250_000).toString(16) }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x0' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

      const program2 = buildProgram();
      await program2.parseAsync(['node', 'test', 'wallet', 'balance']);

      const allOutput = logs.join('\n');
      expect(allOutput).toContain('SKALE Testnet');
      expect(allOutput).toContain('Base Sepolia');
      expect(allOutput).toContain('SKALE Mainnet');
      expect(allOutput).toContain('Base Mainnet');
    });

    it('should show [TEST] for testnet networks', async () => {
      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
        logs.push(String(args[0]));
      });

      const program1 = buildProgram();
      await program1.parseAsync(['node', 'test', 'wallet', 'create']);
      logs.length = 0;

      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      fetchSpy
        .mockResolvedValueOnce(new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x0' }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x0' }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x0' }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x0' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

      const program2 = buildProgram();
      await program2.parseAsync(['node', 'test', 'wallet', 'balance']);

      const allOutput = logs.join('\n');
      // Testnet lines should have [TEST]
      const skaleTestLine = logs.find(l => l.includes('SKALE Testnet'));
      const baseSepoliaLine = logs.find(l => l.includes('Base Sepolia'));
      const skaleMainLine = logs.find(l => l.includes('SKALE Mainnet'));
      const baseMainLine = logs.find(l => l.includes('Base Mainnet'));

      expect(skaleTestLine).toContain('[TEST]');
      expect(baseSepoliaLine).toContain('[TEST]');
      expect(skaleMainLine).not.toContain('[TEST]');
      expect(baseMainLine).not.toContain('[TEST]');
    });
  });

  describe('wallet balance with networks that do not answer', () => {
    /** Answer the lookups in the order of the registry: atomic units, or the text of an RPC error. */
    async function runBalance(answers: ReadonlyArray<number | string>, ...args: string[]) {
      vi.stubEnv('PAPERWALL_PRIVATE_KEY', TEST_PRIVATE_KEY);
      const networks = [...getAllNetworks().values()];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const answer = answers[networks.findIndex(({ rpcUrl }) => rpcUrl === String(input))];
        if (typeof answer !== 'number') return Response.json({ jsonrpc: '2.0', id: 1, error: { message: answer } });
        return Response.json({ jsonrpc: '2.0', id: 1, result: `0x${answer.toString(16)}` });
      });
      const { logs, exitCodes } = captureExit();
      await buildProgram().parseAsync(['node', 'test', 'wallet', 'balance', ...args]);
      return { logs, exitCodes };
    }

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('shows them as unavailable and says that the total is incomplete', async () => {
      const { logs, exitCodes } = await runBalance([1_500_000, 'down', 250_000, 'down']);
      expect(logs.find((line) => line.includes('Base Sepolia'))).toMatch(/Base Sepolia +unavailable +\[TEST\]$/);
      expect(logs.find((line) => line.includes('Base Mainnet'))).toMatch(/Base Mainnet +unavailable$/);
      expect(logs.find((line) => line.includes('Total'))).toMatch(/Total +\$1\.75 +\(incomplete: 2 networks unavailable\)$/);
      expect(exitCodes).toEqual([]);
    });

    it('counts a single network that did not answer', async () => {
      const { logs } = await runBalance([1_500_000, 0, 250_000, 'down']);
      expect(logs.find((line) => line.includes('Total'))).toMatch(/\(incomplete: 1 network unavailable\)$/);
    });

    it('does not call a total incomplete when every network answered', async () => {
      const { logs } = await runBalance([1_500_000, 0, 250_000, 0]);
      expect(logs.find((line) => line.includes('Total'))).toMatch(/Total +\$1\.75$/);
    });

    it('has an error instead of a balance in JSON', async () => {
      const { logs, exitCodes } = await runBalance([1_500_000, 0, 0, 'down'], '--json');
      const { ok, networks } = JSON.parse(logs.join('\n')) as { ok: boolean; networks: unknown[] };
      expect(ok).toBe(true);
      expect(networks).toHaveLength(4);
      expect(networks[0]).toEqual({
        networkId: 'eip155:324705682', name: 'SKALE Testnet', balanceFormatted: '1.50', balance: '1500000', testnet: true,
      });
      expect(networks[3]).toEqual({
        networkId: 'eip155:8453', name: 'Base Mainnet', testnet: false, error: 'unavailable',
      });
      expect(exitCodes).toEqual([]);
    });

    it('lists every network, even the ones that payments may not use', async () => {
      setNetworkPreference(['base'], false);
      const { logs } = await runBalance([0, 0, 0, 0], '--json');
      const { networks } = JSON.parse(logs.join('\n')) as { networks: Array<{ networkId: string }> };
      expect(networks.map(({ networkId }) => networkId)).toEqual([...getAllNetworks().keys()]);
    });

    it.each([
      [[], 'No network answered'],
      [['--json'], 'No network answered'],
      [['--network', 'eip155:8453'], 'RPC error: No wallet'],
    ])('does not blame the wallet for the answer of an RPC, with the options %j', async (args, message) => {
      const { logs, exitCodes } = await runBalance(Array(4).fill('No wallet'), ...args);
      expect(JSON.parse(logs.join('\n'))).toEqual({ ok: false, error: 'balance_error', message });
      expect(exitCodes).toEqual([1]);
    });

    it('asks no network without a wallet', async () => {
      vi.stubEnv('PAPERWALL_PRIVATE_KEY', undefined);
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const { logs, exitCodes } = captureExit();
      await buildProgram().parseAsync(['node', 'test', 'wallet', 'balance']);
      expect(JSON.parse(logs.join('\n'))).toEqual({
        ok: false, error: 'no_wallet', message: 'No wallet configured. Run: paperwall wallet create',
      });
      expect(exitCodes).toEqual([3]);
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('budget set', () => {
    it('should output JSON with budget config matching API spec', async () => {
      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
        logs.push(String(args[0]));
      });

      const program = buildProgram();
      await program.parseAsync([
        'node', 'test', 'budget', 'set',
        '--daily', '5.00',
        '--total', '50.00',
      ]);

      expect(logs.length).toBeGreaterThanOrEqual(1);
      const output = JSON.parse(logs[0] as string) as {
        ok: boolean;
        budget: { dailyMax: string; totalMax: string };
      };
      expect(output.ok).toBe(true);
      expect(output.budget.dailyMax).toBe('5.00');
      expect(output.budget.totalMax).toBe('50.00');
    });

    it('should set per-request limit', async () => {
      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
        logs.push(String(args[0]));
      });

      const program = buildProgram();
      await program.parseAsync([
        'node', 'test', 'budget', 'set',
        '--per-request', '1.00',
      ]);

      const output = JSON.parse(logs[0] as string) as {
        ok: boolean;
        budget: { perRequestMax: string };
      };
      expect(output.ok).toBe(true);
      expect(output.budget.perRequestMax).toBe('1.00');
    });

    it('should merge with existing budget on subsequent calls', async () => {
      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
        logs.push(String(args[0]));
      });

      const program1 = buildProgram();
      await program1.parseAsync([
        'node', 'test', 'budget', 'set',
        '--per-request', '1.00',
      ]);

      logs.length = 0;

      const program2 = buildProgram();
      await program2.parseAsync([
        'node', 'test', 'budget', 'set',
        '--daily', '5.00',
        '--total', '50.00',
      ]);

      const output = JSON.parse(logs[0] as string) as {
        ok: boolean;
        budget: { perRequestMax: string; dailyMax: string; totalMax: string };
      };
      expect(output.ok).toBe(true);
      expect(output.budget.perRequestMax).toBe('1.00');
      expect(output.budget.dailyMax).toBe('5.00');
      expect(output.budget.totalMax).toBe('50.00');
    });
  });

  describe('budget set validation', () => {
    const budgetFile = (): string => path.join(tmpDir, '.paperwall', 'budget.json');

    it.each([
      ['--per-request', 'abc'],
      ['--daily', '-1'],
      ['--total', '1e2'],
      ['--per-request', '1E2'],
      ['--daily', '0.0000001'],
      ['--per-request', ''],
      ['--total', 'Infinity'],
      ['--daily', ' 1 '],
      ['--per-request', '0x10'],
    ])('rejects %s %j with a JSON error, exit 1 and no write', async (flag, value) => {
      const { logs, exitCodes } = captureExit();

      const program = buildProgram();
      await program.parseAsync(['node', 'test', 'budget', 'set', flag, value]);

      expect(logs).toHaveLength(1);
      const output = JSON.parse(logs[0] as string) as { ok: boolean; error: string; message: string };
      expect(output.ok).toBe(false);
      expect(output.error).toBe('invalid_args');
      expect(output.message).toContain(`Invalid ${flag} amount`);
      expect(exitCodes).toEqual([1]);
      expect(fs.existsSync(budgetFile())).toBe(false);
    });

    it('rejects the whole command when one of several limits is invalid', async () => {
      fs.mkdirSync(path.join(tmpDir, '.paperwall'), { recursive: true });
      fs.writeFileSync(budgetFile(), JSON.stringify({ dailyMax: '5.00' }));
      const { logs, exitCodes } = captureExit();

      const program = buildProgram();
      await program.parseAsync(['node', 'test', 'budget', 'set', '--per-request', '0.10', '--total', '-5']);

      expect(logs).toHaveLength(1);
      const output = JSON.parse(logs[0] as string) as { ok: boolean; message: string };
      expect(output.ok).toBe(false);
      expect(output.message).toContain('--total');
      expect(exitCodes).toEqual([1]);
      expect(JSON.parse(fs.readFileSync(budgetFile(), 'utf-8'))).toEqual({ dailyMax: '5.00' });
    });

    it('accepts 0 (blocks all paid requests) and 6-decimal amounts', async () => {
      const { logs, exitCodes } = captureExit();

      const program = buildProgram();
      await program.parseAsync(['node', 'test', 'budget', 'set', '--per-request', '0', '--daily', '0.000001']);

      const output = JSON.parse(logs[0] as string) as { ok: boolean; budget: Record<string, string> };
      expect(output.ok).toBe(true);
      expect(output.budget).toEqual({ perRequestMax: '0', dailyMax: '0.000001' });
      expect(exitCodes).toEqual([]);
    });

    it('rejects an update that would keep a malformed stored limit (invalid_budget, exit 2, no write)', async () => {
      writeRawBudget({ perRequestMax: '0.10', dailyMax: '0x10' });
      const { logs, exitCodes } = captureExit();

      const program = buildProgram();
      await program.parseAsync(['node', 'test', 'budget', 'set', '--per-request', '0.20']);

      expect(logs).toHaveLength(1);
      const output = JSON.parse(logs[0] as string) as { ok: boolean; error: string; message: string; invalidKeys: string[] };
      expect(output.error).toBe('invalid_budget');
      expect(output.message).toContain('dailyMax="0x10"');
      expect(output.message).toContain('--daily');
      expect(output.invalidKeys).toEqual(['dailyMax']);
      expect(exitCodes).toEqual([2]);
      expect(JSON.parse(fs.readFileSync(budgetFile(), 'utf-8'))).toEqual({ perRequestMax: '0.10', dailyMax: '0x10' });
    });

    it('rejects an update over an unparseable budget.json (invalid_budget, exit 2, file untouched)', async () => {
      fs.mkdirSync(path.join(tmpDir, '.paperwall'), { recursive: true });
      fs.writeFileSync(budgetFile(), '{bad');
      const { logs, exitCodes } = captureExit();

      const program = buildProgram();
      await program.parseAsync(['node', 'test', 'budget', 'set', '--per-request', '0.10', '--daily', '5', '--total', '50']);

      expect(logs).toHaveLength(1);
      const output = JSON.parse(logs[0] as string) as { ok: boolean; error: string; message: string; invalidKeys: string[] };
      expect(output.error).toBe('invalid_budget');
      expect(output.message).toContain('budget.json');
      expect(output.invalidKeys).toEqual(['budget.json']);
      expect(exitCodes).toEqual([2]);
      expect(fs.readFileSync(budgetFile(), 'utf-8')).toBe('{bad');
    });

    it('replaces a malformed stored limit when the update includes it', async () => {
      writeRawBudget({ perRequestMax: '0.10', dailyMax: '0x10' });
      const { logs, exitCodes } = captureExit();

      const program = buildProgram();
      await program.parseAsync(['node', 'test', 'budget', 'set', '--daily', '5']);

      const output = JSON.parse(logs[0] as string) as { ok: boolean; budget: Record<string, string> };
      expect(output.ok).toBe(true);
      expect(output.budget).toEqual({ perRequestMax: '0.10', dailyMax: '5' });
      expect(exitCodes).toEqual([]);
    });

    it('still requires at least one limit', async () => {
      const { logs, exitCodes } = captureExit();

      const program = buildProgram();
      await program.parseAsync(['node', 'test', 'budget', 'set']);

      const output = JSON.parse(logs[0] as string) as { ok: boolean; error: string };
      expect(output.error).toBe('invalid_args');
      expect(exitCodes).toEqual([1]);
      expect(fs.existsSync(budgetFile())).toBe(false);
    });
  });

  describe('budget status', () => {
    afterEach(() => {
      process.exitCode = undefined;
    });

    it.each([
      [{ perRequestMax: '1.00', dailyMax: '0x10' }, ['dailyMax']],
      [{ perRequestMax: '+1', totalMax: 0 }, ['perRequestMax', 'totalMax']],
      [{ dailyMax: '5.5.5' }, ['dailyMax']],
      [{ totalMax: '' }, ['totalMax']],
    ])('reports a malformed stored budget %j as invalid_budget (exit 2) instead of crashing', async (budget, keys) => {
      writeRawBudget(budget);
      const { logs, exitCodes } = captureExit();

      const program = buildProgram();
      await program.parseAsync(['node', 'test', 'budget', 'status']);

      expect(logs).toHaveLength(1);
      const output = JSON.parse(logs[0] as string) as {
        ok: boolean; error: string; message: string; invalidKeys: string[]; budget: unknown;
      };
      expect(output.ok).toBe(false);
      expect(output.error).toBe('invalid_budget');
      expect(output.invalidKeys).toEqual(keys);
      for (const key of keys) expect(output.message).toContain(`${key}=`);
      expect(output.budget).toEqual(budget);
      expect(exitCodes).toEqual([]);
      expect(process.exitCode).toBe(2);
    });

    it.each([
      ['{bad'],
      ['0'],
      ['false'],
      ['""'],
    ])('reports budget.json containing %s as invalid_budget naming budget.json (exit 2)', async (content) => {
      fs.mkdirSync(path.join(tmpDir, '.paperwall'), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, '.paperwall', 'budget.json'), content);
      const { logs, exitCodes } = captureExit();

      const program = buildProgram();
      await program.parseAsync(['node', 'test', 'budget', 'status']);

      expect(logs).toHaveLength(1);
      const output = JSON.parse(logs[0] as string) as { ok: boolean; error: string; message: string; invalidKeys: string[] };
      expect(output.ok).toBe(false);
      expect(output.error).toBe('invalid_budget');
      expect(output.invalidKeys).toEqual(['budget.json']);
      expect(output.message).toContain('budget.json');
      expect(exitCodes).toEqual([]);
      expect(process.exitCode).toBe(2);
    });

    it('should output status JSON matching API spec format', async () => {
      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
        logs.push(String(args[0]));
      });

      // Set budget
      const program1 = buildProgram();
      await program1.parseAsync([
        'node', 'test', 'budget', 'set',
        '--per-request', '1.00',
        '--daily', '5.00',
        '--total', '50.00',
      ]);

      // Add a payment for today
      appendPayment({
        ts: new Date().toISOString(),
        url: 'https://example.com/article',
        amount: '450000', // 0.45 USDC
        asset: 'USDC',
        network: 'eip155:324705682',
        txHash: '0xabc',
        mode: 'client',
      });

      // Add an older payment (counts for lifetime only)
      const yesterday = new Date();
      yesterday.setUTCDate(yesterday.getUTCDate() - 1);
      appendPayment({
        ts: yesterday.toISOString(),
        url: 'https://example.com/old',
        amount: '11850000', // 11.85 USDC
        asset: 'USDC',
        network: 'eip155:324705682',
        txHash: '0xdef',
        mode: 'client',
      });

      logs.length = 0;

      const program2 = buildProgram();
      await program2.parseAsync(['node', 'test', 'budget', 'status']);

      const output = JSON.parse(logs[0] as string) as {
        ok: boolean;
        budget: { perRequestMax: string; dailyMax: string; totalMax: string };
        spent: { today: string; total: string; transactionCount: number };
        remaining: { daily: string; total: string };
      };

      expect(output.ok).toBe(true);
      expect(output.budget.perRequestMax).toBe('1.00');
      expect(output.budget.dailyMax).toBe('5.00');
      expect(output.budget.totalMax).toBe('50.00');
      expect(output.spent.today).toBe('0.45');
      expect(output.spent.total).toBe('12.30');
      expect(output.spent.transactionCount).toBe(2);
      expect(output.remaining.daily).toBe('4.55');
      expect(output.remaining.total).toBe('37.70');
    });

    it('should handle no budget configured', async () => {
      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
        logs.push(String(args[0]));
      });

      const program = buildProgram();
      await program.parseAsync(['node', 'test', 'budget', 'status']);

      const output = JSON.parse(logs[0] as string) as {
        ok: boolean;
        error: string;
      };
      expect(output.ok).toBe(false);
      expect(output.error).toBe('no_budget');
    });
  });

  describe('fetch --timeout validation', () => {
    // Above 2^31 - 1 ms, setTimeout fires immediately (Node clamps it to 1 ms)
    it.each(['abc', '0', '-1', '1.5', '', '1e3', ' 100', '0x10', '2147483648', '99999999999999999999'])(
      'rejects --timeout %j with invalid_args, exit 1 and no request',
      async (value) => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network disabled in tests'));
        const { logs, exitCodes } = captureExit();

        const program = buildProgram();
        await program.parseAsync(['node', 'test', 'fetch', 'https://example.com/article', '--timeout', value]);

        expect(logs).toHaveLength(1);
        const output = JSON.parse(logs[0] as string) as { ok: boolean; error: string; message: string };
        expect(output.ok).toBe(false);
        expect(output.error).toBe('invalid_args');
        expect(output.message).toContain('Invalid --timeout');
        expect(exitCodes).toEqual([1]);
        expect(fetchSpy).not.toHaveBeenCalled();
      },
    );

    it('accepts the largest setTimeout delay (2147483647 ms)', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response('<html><body>free</body></html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
      );
      const { logs, exitCodes } = captureExit();

      const program = buildProgram();
      await program.parseAsync(['node', 'test', 'fetch', 'https://example.com/article', '--timeout', '2147483647']);

      const output = JSON.parse(logs[0] as string) as { ok: boolean };
      expect(output.ok).toBe(true);
      expect(exitCodes).toEqual([]);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('history', () => {
    it('should output history entries matching API spec format', async () => {
      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
        logs.push(String(args[0]));
      });

      // Add some payments
      appendPayment({
        ts: '2026-02-11T10:00:00.000Z',
        url: 'https://example.com/article1',
        amount: '10000',
        asset: 'USDC',
        network: 'eip155:324705682',
        txHash: '0xaaa',
        mode: 'client',
      });
      appendPayment({
        ts: '2026-02-11T11:00:00.000Z',
        url: 'https://example.com/article2',
        amount: '20000',
        asset: 'USDC',
        network: 'eip155:324705682',
        txHash: '0xbbb',
        mode: 'server',
      });

      const program = buildProgram();
      await program.parseAsync(['node', 'test', 'history']);

      const output = JSON.parse(logs[0] as string) as {
        ok: boolean;
        payments: Array<{
          timestamp: string;
          url: string;
          amount: string;
          amountFormatted: string;
          asset: string;
          network: string;
          txHash: string;
          mode: string;
        }>;
        total: number;
      };

      expect(output.ok).toBe(true);
      expect(output.payments).toHaveLength(2);
      expect(output.total).toBe(2);

      // Check first payment matches API spec format
      const first = output.payments[0];
      expect(first?.timestamp).toBe('2026-02-11T10:00:00.000Z');
      expect(first?.url).toBe('https://example.com/article1');
      expect(first?.amount).toBe('10000');
      expect(first?.amountFormatted).toBe('0.01');
      expect(first?.asset).toBe('USDC');
      expect(first?.network).toBe('eip155:324705682');
      expect(first?.txHash).toBe('0xaaa');
      expect(first?.mode).toBe('client');
    });

    it('should show the status and the error of an entry', async () => {
      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
        logs.push(String(args[0]));
      });
      const entry = {
        ts: '2026-02-11T10:00:00.000Z',
        url: 'https://example.com/article1',
        amount: '10000',
        asset: 'USDC',
        network: 'eip155:324705682',
        mode: 'client',
      } as const;
      appendPayment({ ...entry, txHash: '', status: 'failed', error: 'fetch failed' });
      appendPayment({ ...entry, txHash: '0xaaa' });

      await buildProgram().parseAsync(['node', 'test', 'history']);

      const { payments } = JSON.parse(logs[0] as string) as { payments: Array<Record<string, unknown>> };
      expect(payments[0]).toMatchObject({ status: 'failed', error: 'fetch failed' });
      expect(payments[1]).not.toHaveProperty('status');
      expect(payments[1]).not.toHaveProperty('error');
    });

    it('should respect --last flag', async () => {
      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
        logs.push(String(args[0]));
      });

      for (let i = 0; i < 5; i++) {
        appendPayment({
          ts: `2026-02-11T1${i}:00:00.000Z`,
          url: `https://example.com/article${i}`,
          amount: String((i + 1) * 10000),
          asset: 'USDC',
          network: 'eip155:324705682',
          txHash: `0x${i}`,
          mode: 'client',
        });
      }

      const program = buildProgram();
      await program.parseAsync(['node', 'test', 'history', '--last', '2']);

      const output = JSON.parse(logs[0] as string) as {
        ok: boolean;
        payments: Array<{ amount: string }>;
        total: number;
      };

      expect(output.ok).toBe(true);
      expect(output.payments).toHaveLength(2);
      expect(output.total).toBe(5);
      // Should be last 2 entries
      expect(output.payments[0]?.amount).toBe('40000');
      expect(output.payments[1]?.amount).toBe('50000');
    });

    it.each(['abc', '-5', '1.5', '', '1e2', ' 2'])('rejects --last %j with a JSON error and exit 1', async (value) => {
      const { logs, exitCodes } = captureExit();

      const program = buildProgram();
      await program.parseAsync(['node', 'test', 'history', '--last', value]);

      expect(logs).toHaveLength(1);
      const output = JSON.parse(logs[0] as string) as { ok: boolean; error: string };
      expect(output.ok).toBe(false);
      expect(output.error).toBe('invalid_args');
      expect(exitCodes).toEqual([1]);
    });

    it('--last 0 returns an empty list', async () => {
      appendPayment({
        ts: '2026-02-11T10:00:00.000Z',
        url: 'https://example.com/article1',
        amount: '10000',
        asset: 'USDC',
        network: 'eip155:324705682',
        txHash: '0xaaa',
        mode: 'client',
      });
      const { logs, exitCodes } = captureExit();

      const program = buildProgram();
      await program.parseAsync(['node', 'test', 'history', '--last', '0']);

      const output = JSON.parse(logs[0] as string) as { ok: boolean; payments: unknown[]; total: number };
      expect(output.ok).toBe(true);
      expect(output.payments).toEqual([]);
      expect(output.total).toBe(1);
      expect(exitCodes).toEqual([]);
    });

    it('should output empty array when no history', async () => {
      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
        logs.push(String(args[0]));
      });

      const program = buildProgram();
      await program.parseAsync(['node', 'test', 'history']);

      const output = JSON.parse(logs[0] as string) as {
        ok: boolean;
        payments: unknown[];
        total: number;
      };

      expect(output.ok).toBe(true);
      expect(output.payments).toEqual([]);
      expect(output.total).toBe(0);
    });
  });
});

describe('output helpers', () => {
  describe('bigintReplacer', () => {
    it('should convert BigInt to string in JSON', () => {
      const data = { value: 5000000n, name: 'test' };
      const json = JSON.stringify(data, bigintReplacer);
      const parsed = JSON.parse(json) as { value: string; name: string };
      expect(parsed.value).toBe('5000000');
      expect(parsed.name).toBe('test');
    });

    it('should handle nested BigInts', () => {
      const data = { outer: { inner: 123n } };
      const json = JSON.stringify(data, bigintReplacer);
      const parsed = JSON.parse(json) as { outer: { inner: string } };
      expect(parsed.outer.inner).toBe('123');
    });
  });
});
