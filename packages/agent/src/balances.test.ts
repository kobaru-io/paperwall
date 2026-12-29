import { describe, it, expect, vi } from 'vitest';
import { getNetworkBalances, readPaymentNetworks } from './balances.js';
import { getNetwork } from './networks.js';
import { setNetworkPreference } from './network-preference.js';
import { usePaidSite, SKALE_TEST, BASE_TEST, SKALE_REAL, BASE_REAL } from './__tests__/helpers/paid-site.js';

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

  it('fails when no network answered, with the reason of each one', async () => {
    site.balances = {};
    await expect(getNetworkBalances([SKALE_TEST, BASE_REAL]))
      .rejects.toThrow(/SKALE Testnet: fetch failed; Base Mainnet: fetch failed/);
  });
});

describe('readPaymentNetworks', () => {
  const AUTOMATIC_ORDER = [SKALE_TEST, BASE_TEST, SKALE_REAL, BASE_REAL];

  it('lists only the networks that payments may use', () => {
    expect(readPaymentNetworks().order).toEqual(AUTOMATIC_ORDER);
    setNetworkPreference(['base'], false);
    expect(readPaymentNetworks().order).toEqual([BASE_TEST, BASE_REAL]);
    vi.stubEnv('PAPERWALL_NETWORK', SKALE_REAL);
    expect(readPaymentNetworks()).toMatchObject({ order: [SKALE_REAL], required: SKALE_REAL });
  });

  it('lists every network and says why payments are refused', () => {
    site.writeNetworkPreference('{');
    expect(readPaymentNetworks()).toMatchObject({
      order: AUTOMATIC_ORDER,
      refusal: { error: 'invalid_network_preference', message: expect.stringContaining('network.json') },
    });
    vi.stubEnv('PAPERWALL_NETWORK', 'eip155:1');
    expect(readPaymentNetworks()).toMatchObject({
      order: AUTOMATIC_ORDER,
      refusal: { error: 'unsupported_network', message: expect.stringContaining('eip155:1') },
    });
  });

  it('does not refuse payments on a required network because of an invalid preference', () => {
    site.writeNetworkPreference('{');
    vi.stubEnv('PAPERWALL_NETWORK', BASE_REAL);
    const networks = readPaymentNetworks();
    expect(networks.refusal).toBeUndefined();
    expect(networks.warning).toContain('network.json');
  });
});
