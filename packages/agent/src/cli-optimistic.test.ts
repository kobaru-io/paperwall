import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// -- Mocks ---

// Keep the real resolveOptimistic(); replace only the network-bound functions
// and report the effective optimistic setting back through the result.
vi.mock('./payment-engine.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./payment-engine.js')>();
  return {
    ...actual,
    fetchWithPayment: vi.fn(async (url: string, options: import('./payment-engine.js').FetchOptions) => ({
      ok: true,
      url,
      statusCode: 200,
      contentType: 'application/json',
      content: JSON.stringify({
        explicit: options.optimistic ?? null,
        effective: actual.resolveOptimistic(options.optimistic),
      }),
    })),
    flushPendingSettlements: vi.fn(async () => undefined),
  };
});

import { buildProgram } from './cli.js';

// -- Internal Helpers ---

async function runFetch(extraArgs: readonly string[]): Promise<{ explicit: boolean | null; effective: boolean }> {
  const logs: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logs.push(String(args[0]));
  });

  const program = buildProgram();
  await program.parseAsync(['node', 'test', 'fetch', 'https://example.com/article', ...extraArgs]);

  expect(logs).toHaveLength(1);
  const output = JSON.parse(logs[0] as string) as { ok: boolean; content: string };
  expect(output.ok).toBe(true);
  return JSON.parse(output.content) as { explicit: boolean | null; effective: boolean };
}

// -- Tests ---

describe('paperwall fetch optimistic settlement precedence', () => {
  const originalOptimistic = process.env['PAPERWALL_OPTIMISTIC'];

  beforeEach(() => {
    delete process.env['PAPERWALL_OPTIMISTIC'];
  });

  afterEach(() => {
    if (originalOptimistic !== undefined) {
      process.env['PAPERWALL_OPTIMISTIC'] = originalOptimistic;
    } else {
      delete process.env['PAPERWALL_OPTIMISTIC'];
    }
    vi.restoreAllMocks();
  });

  it('no flag + no env -> optimistic (default)', async () => {
    expect(await runFetch([])).toEqual({ explicit: null, effective: true });
  });

  it('no flag + env "false" -> not optimistic', async () => {
    process.env['PAPERWALL_OPTIMISTIC'] = 'false';
    expect(await runFetch([])).toEqual({ explicit: null, effective: false });
  });

  it('no flag + env "0" -> not optimistic', async () => {
    process.env['PAPERWALL_OPTIMISTIC'] = '0';
    expect(await runFetch([])).toEqual({ explicit: null, effective: false });
  });

  it('--no-optimistic + env unset -> not optimistic', async () => {
    expect(await runFetch(['--no-optimistic'])).toEqual({ explicit: false, effective: false });
  });

  it('--no-optimistic + env "true" -> not optimistic (flag wins)', async () => {
    process.env['PAPERWALL_OPTIMISTIC'] = 'true';
    expect(await runFetch(['--no-optimistic'])).toEqual({ explicit: false, effective: false });
  });

  it('no flag + env "true" -> optimistic', async () => {
    process.env['PAPERWALL_OPTIMISTIC'] = 'true';
    expect(await runFetch([])).toEqual({ explicit: null, effective: true });
  });

  it('no flag + unrecognised env value -> optimistic (only "false"/"0" disable)', async () => {
    process.env['PAPERWALL_OPTIMISTIC'] = 'off';
    expect(await runFetch([])).toEqual({ explicit: null, effective: true });
  });
});
