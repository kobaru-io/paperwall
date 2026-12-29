import { describe, it, expect, vi } from 'vitest';
import { readPaymentNetworks } from './payment-networks.js';
import { setNetworkPreference } from './network-preference.js';
import { usePaidSite, SKALE_TEST, BASE_TEST, SKALE_REAL, BASE_REAL } from './__tests__/helpers/paid-site.js';

const site = usePaidSite();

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
