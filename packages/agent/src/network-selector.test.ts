import { describe, it, expect } from 'vitest';
import { orderNetworks, rankOffers, selectNetwork } from './network-selector.js';
import type { AcceptEntry } from './network-selector.js';
import type { NetworkPreference } from './network-preference.js';

const PAY_TO = '0x1111111111111111111111111111111111111111';

function balancesFrom(entries: Array<[string, string]>): Map<string, { raw: string }> {
  return new Map(entries.map(([network, raw]) => [network, { raw }]));
}

describe('selectNetwork (agent)', () => {
  it('selects SKALE testnet when all networks viable (highest priority = 0)', () => {
    const accepts = [
      { network: 'eip155:324705682', amount: '1000', payTo: PAY_TO },
      { network: 'eip155:8453', amount: '1000', payTo: PAY_TO },
    ];
    const balances = balancesFrom([
      ['eip155:324705682', '2000000'],
      ['eip155:8453', '2000000'],
    ]);

    const result = selectNetwork(accepts, balances);

    expect(result).not.toBeNull();
    expect(result?.network).toBe('eip155:324705682');
  });

  it('selects Base Sepolia when SKALE testnet has insufficient balance', () => {
    const accepts = [
      { network: 'eip155:324705682', amount: '1000', payTo: PAY_TO },
      { network: 'eip155:84532', amount: '1000', payTo: PAY_TO },
    ];
    const balances = balancesFrom([
      ['eip155:324705682', '500'],
      ['eip155:84532', '2000000'],
    ]);

    const result = selectNetwork(accepts, balances);

    expect(result).not.toBeNull();
    expect(result?.network).toBe('eip155:84532');
  });

  it('returns null when all networks have insufficient balance', () => {
    const accepts = [
      { network: 'eip155:324705682', amount: '10000', payTo: PAY_TO },
      { network: 'eip155:8453', amount: '10000', payTo: PAY_TO },
    ];
    const balances = balancesFrom([
      ['eip155:324705682', '0'],
      ['eip155:8453', '0'],
    ]);

    const result = selectNetwork(accepts, balances);

    expect(result).toBeNull();
  });

  it('skips unknown networks in accepts[]', () => {
    const accepts = [
      { network: 'eip155:99999', amount: '1000', payTo: PAY_TO },
      { network: 'eip155:8453', amount: '1000', payTo: PAY_TO },
    ];
    const balances = balancesFrom([
      ['eip155:99999', '9999999'],
      ['eip155:8453', '2000000'],
    ]);

    const result = selectNetwork(accepts, balances);

    expect(result).not.toBeNull();
    expect(result?.network).toBe('eip155:8453');
  });

  it('resolves missing asset to USDC from registry', () => {
    const accepts = [{ network: 'eip155:8453', amount: '1000', payTo: PAY_TO }];
    const balances = balancesFrom([['eip155:8453', '2000000']]);

    const result = selectNetwork(accepts, balances);

    expect(result).not.toBeNull();
    expect(result?.asset).toBe('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913');
  });

  it('uses the payTo of the selected entry', () => {
    const explicitPayTo = '0x2222222222222222222222222222222222222222';
    const accepts = [{ network: 'eip155:8453', amount: '1000', payTo: explicitPayTo }];
    const balances = balancesFrom([['eip155:8453', '2000000']]);

    const result = selectNetwork(accepts, balances);

    expect(result).not.toBeNull();
    expect(result?.payTo).toBe(explicitPayTo);
  });

  it('prioritizes correctly: priority 0 < 1 < 2 < 3', () => {
    const accepts = [
      { network: 'eip155:8453', amount: '1000', payTo: PAY_TO },
      { network: 'eip155:1187947933', amount: '1000', payTo: PAY_TO },
      { network: 'eip155:84532', amount: '1000', payTo: PAY_TO },
      { network: 'eip155:324705682', amount: '1000', payTo: PAY_TO },
    ];
    const balances = balancesFrom([
      ['eip155:8453', '9999999'],
      ['eip155:1187947933', '9999999'],
      ['eip155:84532', '9999999'],
      ['eip155:324705682', '9999999'],
    ]);

    const result = selectNetwork(accepts, balances);

    expect(result).not.toBeNull();
    expect(result?.network).toBe('eip155:324705682');
  });

  it('returns correct network when only one is viable', () => {
    const accepts = [
      { network: 'eip155:324705682', amount: '1000', payTo: PAY_TO },
      { network: 'eip155:1187947933', amount: '1000', payTo: PAY_TO },
    ];
    const balances = balancesFrom([
      ['eip155:324705682', '100'],
      ['eip155:1187947933', '5000000'],
    ]);

    const result = selectNetwork(accepts, balances);

    expect(result).not.toBeNull();
    expect(result?.network).toBe('eip155:1187947933');
  });

  it('returns null for empty accepts array', () => {
    const balances = balancesFrom([['eip155:324705682', '9999999']]);

    const result = selectNetwork([], balances);

    expect(result).toBeNull();
  });

  it('skips entry where publisher-supplied asset doesn\'t match registry', () => {
    const accepts = [
      { network: 'eip155:8453', amount: '1000', asset: '0x0000000000000000000000000000000000000BAD', payTo: PAY_TO },
      { network: 'eip155:324705682', amount: '1000', payTo: PAY_TO },
    ];
    const balances = balancesFrom([
      ['eip155:8453', '9999999'],
      ['eip155:324705682', '9999999'],
    ]);

    const result = selectNetwork(accepts, balances);

    expect(result).not.toBeNull();
    // Should skip eip155:8453 (bad asset) and select eip155:324705682
    expect(result?.network).toBe('eip155:324705682');
  });
});

describe('rankOffers', () => {
  const rank = (terms: Record<string, unknown>): string[] =>
    rankOffers([{ network: 'eip155:8453', payTo: PAY_TO, ...terms } as unknown as AcceptEntry]).map((offer) => offer.amount);

  it.each(['0', '10000', '9'.repeat(78)])('keeps an offer with the amount %j', (amount) => {
    expect(rank({ amount })).toEqual([amount]);
  });

  it.each([undefined, null, 10_000, '', '0x2710', ' 10000', '10000\n', '-1', '+1', '1.5', '1e4', 'abc', '9'.repeat(79)])(
    'drops an offer with the amount %j',
    (amount) => {
      expect(rank({ amount })).toEqual([]);
    },
  );

  it.each([null, 5, {}])('drops an offer with the asset %j', (asset) => {
    expect(rank({ amount: '10000', asset })).toEqual([]);
  });
});

describe('network preference', () => {
  const SKALE_TEST = 'eip155:324705682';
  const BASE_TEST = 'eip155:84532';
  const SKALE_REAL = 'eip155:1187947933';
  const BASE_REAL = 'eip155:8453';
  const AUTOMATIC = [SKALE_TEST, BASE_TEST, SKALE_REAL, BASE_REAL];
  const BASE_FIRST = [BASE_TEST, SKALE_TEST, BASE_REAL, SKALE_REAL];

  const cases: ReadonlyArray<readonly [NetworkPreference | undefined, readonly string[]]> = [
    [undefined, AUTOMATIC],
    [{ order: ['skale'], fallback: true }, AUTOMATIC],
    [{ order: ['base'], fallback: true }, BASE_FIRST],
    [{ order: ['base', 'skale'], fallback: true }, BASE_FIRST],
    [{ order: ['base', 'skale'], fallback: false }, BASE_FIRST],
    [{ order: ['skale'], fallback: false }, [SKALE_TEST, SKALE_REAL]],
    [{ order: ['base'], fallback: false }, [BASE_TEST, BASE_REAL]],
  ];

  it.each(cases)('with %j, networks and offers follow the same order', (preference, expected) => {
    const accepts = [BASE_REAL, SKALE_REAL, BASE_TEST, SKALE_TEST].map((network) => ({ network, amount: '1000', payTo: PAY_TO }));
    expect(orderNetworks(preference)).toEqual(expected);
    expect(rankOffers(accepts, preference).map((offer) => offer.network)).toEqual(expected);
  });

  it('keeps the order of the page between two offers on one network', () => {
    const accepts = ['3000', '1000'].map((amount) => ({ network: BASE_REAL, amount, payTo: PAY_TO }));
    expect(rankOffers(accepts, { order: ['base'], fallback: true }).map((offer) => offer.amount)).toEqual(['3000', '1000']);
  });

  it('selects by preference among the networks with balance', () => {
    const accepts = [SKALE_REAL, BASE_REAL].map((network) => ({ network, amount: '1000', payTo: PAY_TO }));
    const onlySkale = balancesFrom([[SKALE_REAL, '1000'], [BASE_REAL, '999']]);
    const both = balancesFrom([[SKALE_REAL, '1000'], [BASE_REAL, '1000']]);
    expect(selectNetwork(accepts, both, { order: ['base'], fallback: true })?.network).toBe(BASE_REAL);
    expect(selectNetwork(accepts, onlySkale, { order: ['base'], fallback: true })?.network).toBe(SKALE_REAL);
    expect(selectNetwork(accepts, onlySkale, { order: ['base'], fallback: false })).toBeNull();
  });
});
