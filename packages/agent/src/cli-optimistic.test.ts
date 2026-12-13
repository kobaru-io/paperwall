import { describe, it, expect, afterEach, vi } from 'vitest';

// -- Mocks ---

// Replace the network-bound functions; env parsing itself is covered by the
// resolveOptimistic unit tests in payment-engine.test.ts. These tests only
// check the CLI gate: what `optimistic` value the fetch command forwards.
vi.mock('./payment-engine.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./payment-engine.js')>();
  return {
    ...actual,
    fetchWithPayment: vi.fn(async (url: string) => ({
      ok: true,
      url,
      statusCode: 200,
      contentType: 'text/plain',
      content: 'ok',
    })),
    flushPendingSettlements: vi.fn(async () => undefined),
  };
});

import { buildProgram } from './cli.js';
import { fetchWithPayment } from './payment-engine.js';

// -- Internal Helpers ---

/** Run `paperwall fetch` and return the `optimistic` option forwarded to fetchWithPayment. */
async function forwardedOptimistic(extraArgs: readonly string[]): Promise<boolean | undefined> {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);

  const program = buildProgram();
  await program.parseAsync(['node', 'test', 'fetch', 'https://example.com/article', ...extraArgs]);

  expect(fetchWithPayment).toHaveBeenCalledTimes(1);
  return vi.mocked(fetchWithPayment).mock.calls[0]?.[1].optimistic;
}

// -- Tests ---

describe('paperwall fetch optimistic flag forwarding', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it('no flag -> forwards undefined (fetchWithPayment falls back to PAPERWALL_OPTIMISTIC)', async () => {
    vi.stubEnv('PAPERWALL_OPTIMISTIC', 'false');
    expect(await forwardedOptimistic([])).toBeUndefined();
  });

  it('--no-optimistic -> forwards false', async () => {
    vi.stubEnv('PAPERWALL_OPTIMISTIC', undefined);
    expect(await forwardedOptimistic(['--no-optimistic'])).toBe(false);
  });

  it('--no-optimistic + env "true" -> still forwards false (flag wins)', async () => {
    vi.stubEnv('PAPERWALL_OPTIMISTIC', 'true');
    expect(await forwardedOptimistic(['--no-optimistic'])).toBe(false);
  });
});
