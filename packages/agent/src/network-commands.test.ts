import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { buildProgram } from './cli.js';
import { setNetworkPreference } from './network-preference.js';
import { registerTools } from './mcp/tools.js';
import { createServer } from './server/index.js';
import { orchestrateFetch } from './server/request-orchestrator.js';
import { usePaidSite, PAGES, SKALE_TEST, BASE_TEST, SKALE_REAL, BASE_REAL } from './__tests__/helpers/paid-site.js';

// `serve` runs for real, observed to close its server
vi.mock('./server/index.js', { spy: true });

const site = usePaidSite();
const INVALID_FILE = '{"order":["solana"],"fallback":true}';
const NAMES_COMMANDS = expect.stringMatching(/paperwall network prefer.*paperwall network reset/);

const AUTOMATIC = {
  ok: true, preferred: [], fallback: true, required: null,
  order: [SKALE_TEST, BASE_TEST, SKALE_REAL, BASE_REAL],
};
const BASE_FIRST = {
  ok: true, preferred: ['base'], fallback: true, required: null,
  order: [BASE_TEST, SKALE_TEST, BASE_REAL, SKALE_REAL],
};
const BASE_ONLY = { ...BASE_FIRST, fallback: false, order: [BASE_TEST, BASE_REAL] };

afterEach(() => {
  for (const result of vi.mocked(createServer).mock.settledResults) {
    if (result.type === 'fulfilled') result.value.httpServer.close();
  }
  process.exitCode = undefined;
  vi.clearAllMocks();
});

const preferenceFile = (): string => path.join(process.env['HOME'] ?? '', '.paperwall', 'network.json');

interface CliRun {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: unknown;
}

async function runCli(...args: string[]): Promise<CliRun> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const logError = vi.spyOn(console, 'error').mockImplementation(() => {});
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as unknown as typeof process.exit);
  const onSignal = vi.spyOn(process, 'on').mockReturnThis();
  try {
    await buildProgram().parseAsync(['node', 'paperwall', ...args]);
    return {
      stdout: log.mock.calls.flat().join('\n'),
      stderr: [...logError.mock.calls.flat(), ...stderr.mock.calls.flat()].join('\n'),
      exitCode: exit.mock.calls[0]?.[0] ?? process.exitCode ?? 0,
    };
  } finally {
    for (const spy of [log, logError, stderr, exit, onSignal]) spy.mockRestore();
  }
}

/** Run `paperwall network ...`. Parsing its whole stdout also checks that it is JSON only. */
async function network(...args: string[]): Promise<{ output: unknown; exitCode: unknown }> {
  const { stdout, exitCode } = await runCli('network', ...args);
  return { output: JSON.parse(stdout), exitCode };
}

describe('paperwall network', () => {
  it('shows the automatic order without a preference, and writes nothing', async () => {
    expect(await network('status')).toEqual({ output: AUTOMATIC, exitCode: 0 });
    expect(fs.existsSync(preferenceFile())).toBe(false);
  });

  it('prefers a family, with or without fallback, and goes back to automatic', async () => {
    expect(await network('prefer', 'base', '--no-fallback')).toEqual({ output: BASE_ONLY, exitCode: 0 });
    expect(await network('status')).toEqual({ output: BASE_ONLY, exitCode: 0 });
    // Without the flag, the fallback is on again
    expect(await network('prefer', 'base')).toEqual({ output: BASE_FIRST, exitCode: 0 });
    expect(await network('status')).toEqual({ output: BASE_FIRST, exitCode: 0 });
    expect(await network('reset')).toEqual({ output: AUTOMATIC, exitCode: 0 });
    expect(await network('reset')).toEqual({ output: AUTOMATIC, exitCode: 0 });
  });

  it.each(['solana', 'Base', '', SKALE_TEST])('rejects the family "%s" and keeps the stored preference', async (family) => {
    setNetworkPreference(['base'], false);
    const { output, exitCode } = await network('prefer', family);
    expect(output).toMatchObject({ ok: false, error: 'invalid_args', message: expect.stringMatching(/skale.*base/) });
    expect(exitCode).toBe(1);
    expect((await network('status')).output).toEqual(BASE_ONLY);
  });

  it('reports an invalid file, which prefer replaces and reset removes', async () => {
    const invalid = { ok: false, error: 'invalid_network_preference', message: NAMES_COMMANDS };
    site.writeNetworkPreference(INVALID_FILE);
    expect(await network('status')).toEqual({ output: invalid, exitCode: 2 });
    expect(await network('prefer', 'base')).toEqual({ output: BASE_FIRST, exitCode: 0 });

    site.writeNetworkPreference(INVALID_FILE);
    expect(await network('reset')).toEqual({ output: AUTOMATIC, exitCode: 0 });
  });

  it.each([
    ['network_prefer_failed', ['prefer', 'base']],
    ['network_reset_failed', ['reset']],
  ])('reports %s when the file cannot be changed, and leaves no other file', async (error, args) => {
    fs.mkdirSync(preferenceFile(), { recursive: true });
    const before = fs.readdirSync(path.dirname(preferenceFile()));
    const { output, exitCode } = await network(...args);
    expect(output).toMatchObject({ ok: false, error });
    expect(exitCode).toBe(1);
    expect(fs.readdirSync(path.dirname(preferenceFile()))).toEqual(before);
  });

  it('shows that a required network leaves the preference without effect', async () => {
    vi.stubEnv('PAPERWALL_NETWORK', SKALE_REAL);
    const required = { ...BASE_FIRST, required: SKALE_REAL, order: [SKALE_REAL] };
    expect(await network('prefer', 'base')).toEqual({ output: required, exitCode: 0 });
    expect(await network('status')).toEqual({ output: required, exitCode: 0 });
    expect(await network('reset')).toEqual({ output: { ...required, preferred: [] }, exitCode: 0 });
  });

  it('warns about an invalid file that a required network leaves without effect', async () => {
    vi.stubEnv('PAPERWALL_NETWORK', SKALE_REAL);
    site.writeNetworkPreference(INVALID_FILE);
    expect(await network('status')).toEqual({
      output: { ...AUTOMATIC, required: SKALE_REAL, order: [SKALE_REAL], warning: NAMES_COMMANDS },
      exitCode: 0,
    });
  });

  it.each([['status'], ['reset'], ['prefer', 'skale']])(
    'refuses %s with an unsupported PAPERWALL_NETWORK, changing nothing',
    async (...args) => {
      setNetworkPreference(['base'], true);
      vi.stubEnv('PAPERWALL_NETWORK', 'eip155:1');
      const { output, exitCode } = await network(...args);
      expect(output).toMatchObject({
        ok: false,
        error: 'unsupported_network',
        message: expect.stringMatching(/PAPERWALL_NETWORK blocks every payment without --network.*eip155:1/),
      });
      expect(exitCode).toBe(2);
      vi.stubEnv('PAPERWALL_NETWORK', undefined);
      expect((await network('status')).output).toEqual(BASE_FIRST);
    },
  );
});

describe('an invalid preference', () => {
  it('makes fetch exit with 2', async () => {
    site.writeNetworkPreference(INVALID_FILE);
    const { stdout, exitCode } = await runCli('fetch', PAGES['402'], '--max-price', '1');
    expect(JSON.parse(stdout)).toMatchObject({ ok: false, error: 'invalid_network_preference' });
    expect(exitCode).toBe(2);
  });

  it('reaches the MCP client with the commands that fix it', async () => {
    type FetchTool = (args: { url: string }) => Promise<{ content: Array<{ text: string }> }>;
    const tools = new Map<string, FetchTool>();
    const server = { tool: (name: string, ...rest: unknown[]) => tools.set(name, rest.at(-1) as FetchTool) };
    registerTools(server as unknown as McpServer);
    site.writeNetworkPreference(INVALID_FILE);

    const result = await tools.get('fetch_url')?.({ url: PAGES['402'] });
    expect(JSON.parse(result?.content[0]?.text ?? '')).toMatchObject({
      ok: false, error: 'invalid_network_preference', message: NAMES_COMMANDS,
    });
  });

  it('is recorded as declined, without blaming a budget limit', async () => {
    site.writeBudget({ perRequestMax: '1.00', dailyMax: '5.00' });
    site.writeNetworkPreference(INVALID_FILE);
    const result = await orchestrateFetch({ url: PAGES['402'], agentId: null, requestSource: 'a2a-rpc', authTtl: 0 });
    expect(result.receipt).toMatchObject({
      ap2Stage: 'declined',
      decline: {
        reason: 'invalid_network_preference',
        limit: 'invalid_network_preference',
        limitValue: '0.00',
        requestedAmount: null,
      },
    });
  });
});

describe('the network line of serve', () => {
  const serve = async (...args: string[]): Promise<string> => {
    const { stdout, stderr } = await runCli('serve', '--port', '0', '--host', '127.0.0.1', ...args);
    expect(stdout).toBe('');
    return /Network: .*/.exec(stderr)?.[0] ?? '';
  };

  it('is automatic without a preference', async () => {
    expect(await serve()).toBe('Network: automatic');
  });

  it('names the preferred family', async () => {
    setNetworkPreference(['base'], true);
    expect(await serve()).toBe('Network: automatic, base preferred');
  });

  it('says when only the preferred family is used', async () => {
    setNetworkPreference(['base'], false);
    expect(await serve()).toBe('Network: base only');
  });

  it('names the required network, whatever the preference', async () => {
    site.writeNetworkPreference(INVALID_FILE);
    expect(await serve('--network', SKALE_TEST)).toBe(`Network: ${SKALE_TEST}`);
  });

  it('starts with an invalid preference and warns that nothing is paid', async () => {
    site.writeNetworkPreference(INVALID_FILE);
    expect(await serve()).toMatch(/none, payments are refused.*network\.json.*paperwall network reset/);
  });
});
