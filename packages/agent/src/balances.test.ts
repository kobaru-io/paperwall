import { describe, it, expect, vi } from 'vitest';
import { getNetworkBalances } from './balances.js';
import { getNetwork } from './networks.js';
import { usePaidSite, SKALE_TEST, BASE_REAL } from './__tests__/helpers/paid-site.js';

const site = usePaidSite();

describe('getNetworkBalances', () => {
  it('returns one entry per network, in the given order', async () => {
    site.balances = { [SKALE_TEST]: 12_500_000, [BASE_REAL]: 0 };
    expect(await getNetworkBalances([BASE_REAL, SKALE_TEST])).toEqual([
      { network: BASE_REAL, name: 'Base Mainnet', testnet: false, balance: '0', balanceFormatted: '0.00' },
      { network: SKALE_TEST, name: 'SKALE Testnet', testnet: true, balance: '12500000', balanceFormatted: '12.50' },
    ]);
  });

  it('marks a network that did not answer, without a balance, and logs why', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    site.balances = { [SKALE_TEST]: 1_000_000 };
    const balances = await getNetworkBalances([SKALE_TEST, BASE_REAL]);
    const logged = stderr.mock.calls.flat().join('');
    stderr.mockRestore();

    expect(balances[1]).toEqual({ network: BASE_REAL, name: 'Base Mainnet', testnet: false, error: 'unavailable' });
    expect(logged).toMatch(/Base Mainnet.*fetch failed/);
  });

  it('marks a network that answered without data as unavailable, not as empty', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const result = String(input) === getNetwork(BASE_REAL).rpcUrl ? '0x' : '0x0';
      return Response.json({ jsonrpc: '2.0', id: 1, result });
    });
    const [empty, unknown] = await getNetworkBalances([SKALE_TEST, BASE_REAL]);
    expect(empty).toMatchObject({ balance: '0' });
    expect(unknown).toEqual({ network: BASE_REAL, name: 'Base Mainnet', testnet: false, error: 'unavailable' });
  });

  it('throws a fixed text when no network answered, and logs each reason in the order of the networks', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const first = String(input) === getNetwork(SKALE_TEST).rpcUrl;
      if (first) await new Promise((resolve) => setTimeout(resolve, 20));
      return Response.json({ jsonrpc: '2.0', id: 1, error: { message: first ? 'No wallet' : 'forged\nline\u001b[31m' } });
    });
    const error: unknown = await getNetworkBalances([SKALE_TEST, BASE_REAL]).catch((reason: unknown) => reason);
    const logged = stderr.mock.calls.flat().join('');
    stderr.mockRestore();

    expect(error).toEqual(new Error('No network answered'));
    expect(logged).toBe(
      '[paperwall] Balance unavailable on SKALE Testnet: RPC error: No wallet\n'
      + '[paperwall] Balance unavailable on Base Mainnet: RPC error: forged line [31m\n',
    );
  });

  it('asks every network at the same time', async () => {
    let started = 0;
    let release = (): void => {};
    const allStarted = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      started += 1;
      if (started === 2) release();
      await allStarted;
      return Response.json({ jsonrpc: '2.0', id: 1, result: '0x0' });
    });
    expect(await getNetworkBalances([SKALE_TEST, BASE_REAL])).toHaveLength(2);
  });
});
