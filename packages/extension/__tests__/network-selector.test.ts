import { describe, it, expect } from 'vitest';
import {
  applyPreference,
  orderNetworks,
  otherRealOffers,
  planPayment,
  selectNetwork,
  selectNetworkToOffer,
} from '../src/background/network-selector.js';
import {
  PAGE_CHANGED_MESSAGE,
  type NetworkPreference,
  type StoredNetworkPreference,
} from '../src/shared/network-preference.js';

function balancesFrom(entries: Array<[string, string]>): Map<string, { raw: string }> {
  return new Map(entries.map(([network, raw]) => [network, { raw }]));
}

describe('selectNetwork (extension)', () => {
  it('selects SKALE testnet when all networks viable (highest priority = 0)', () => {
    const accepts = [
      { network: 'eip155:324705682' },
      { network: 'eip155:8453' },
    ];
    const balances = balancesFrom([
      ['eip155:324705682', '2000000'],
      ['eip155:8453', '2000000'],
    ]);

    const result = selectNetwork(accepts, balances, '1000');

    expect(result).not.toBeNull();
    expect(result?.network).toBe('eip155:324705682');
  });

  it('selects Base Sepolia when SKALE testnet has insufficient balance', () => {
    const accepts = [
      { network: 'eip155:324705682' },
      { network: 'eip155:84532' },
    ];
    const balances = balancesFrom([
      ['eip155:324705682', '500'],
      ['eip155:84532', '2000000'],
    ]);

    const result = selectNetwork(accepts, balances, '1000');

    expect(result).not.toBeNull();
    expect(result?.network).toBe('eip155:84532');
  });

  it('returns null when all networks have insufficient balance', () => {
    const accepts = [
      { network: 'eip155:324705682' },
      { network: 'eip155:8453' },
    ];
    const balances = balancesFrom([
      ['eip155:324705682', '0'],
      ['eip155:8453', '0'],
    ]);

    const result = selectNetwork(accepts, balances, '10000');

    expect(result).toBeNull();
  });

  it('skips unknown networks in accepts[]', () => {
    const accepts = [
      { network: 'eip155:99999' },
      { network: 'eip155:8453' },
    ];
    const balances = balancesFrom([
      ['eip155:99999', '9999999'],
      ['eip155:8453', '2000000'],
    ]);

    const result = selectNetwork(accepts, balances, '1000');

    expect(result).not.toBeNull();
    expect(result?.network).toBe('eip155:8453');
  });

  it('resolves missing asset to USDC from registry', () => {
    const accepts = [{ network: 'eip155:8453' }];
    const balances = balancesFrom([['eip155:8453', '2000000']]);

    const result = selectNetwork(accepts, balances, '1000');

    expect(result).not.toBeNull();
    expect(result?.asset).toBe('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913');
  });

  it('never fills a missing payTo with the wallet of another entry', () => {
    const accepts = [
      { network: 'eip155:84532', payTo: '0x2222222222222222222222222222222222222222' },
      { network: 'eip155:8453' },
    ];
    const balances = balancesFrom([['eip155:8453', '2000000']]);

    const result = selectNetwork(accepts, balances, '1000');

    expect(result?.network).toBe('eip155:8453');
    expect(result?.payTo).toBeUndefined();
  });

  it('uses explicit payTo from entry when present', () => {
    const explicitPayTo = '0x2222222222222222222222222222222222222222';
    const accepts = [{ network: 'eip155:8453', payTo: explicitPayTo }];
    const balances = balancesFrom([['eip155:8453', '2000000']]);

    const result = selectNetwork(accepts, balances, '1000');

    expect(result).not.toBeNull();
    expect(result?.payTo).toBe(explicitPayTo);
  });

  it('prioritizes correctly: priority 0 < 1 < 2 < 3', () => {
    const accepts = [
      { network: 'eip155:8453' },
      { network: 'eip155:1187947933' },
      { network: 'eip155:84532' },
      { network: 'eip155:324705682' },
    ];
    const balances = balancesFrom([
      ['eip155:8453', '9999999'],
      ['eip155:1187947933', '9999999'],
      ['eip155:84532', '9999999'],
      ['eip155:324705682', '9999999'],
    ]);

    const result = selectNetwork(accepts, balances, '1000');

    expect(result).not.toBeNull();
    expect(result?.network).toBe('eip155:324705682');
  });

  it('returns correct network when only one is viable', () => {
    const accepts = [
      { network: 'eip155:324705682' },
      { network: 'eip155:1187947933' },
    ];
    const balances = balancesFrom([
      ['eip155:324705682', '100'],
      ['eip155:1187947933', '5000000'],
    ]);

    const result = selectNetwork(accepts, balances, '1000');

    expect(result).not.toBeNull();
    expect(result?.network).toBe('eip155:1187947933');
  });

  it('returns null for empty accepts array', () => {
    const balances = balancesFrom([['eip155:324705682', '9999999']]);

    const result = selectNetwork([], balances, '1000');

    expect(result).toBeNull();
  });

  it('skips entry where publisher-supplied asset doesn\'t match registry', () => {
    const accepts = [
      { network: 'eip155:8453', asset: '0x0000000000000000000000000000000000000BAD' },
      { network: 'eip155:324705682' },
    ];
    const balances = balancesFrom([
      ['eip155:8453', '9999999'],
      ['eip155:324705682', '9999999'],
    ]);

    const result = selectNetwork(accepts, balances, '1000');

    expect(result).not.toBeNull();
    // Should skip eip155:8453 (bad asset) and select eip155:324705682
    expect(result?.network).toBe('eip155:324705682');
  });
});

const SKALE_TEST = 'eip155:324705682';
const BASE_TEST = 'eip155:84532';
const SKALE_REAL = 'eip155:1187947933';
const BASE_REAL = 'eip155:8453';
const PAGE_ORDER = [BASE_REAL, SKALE_REAL, BASE_TEST, SKALE_TEST];
const BASE_ONLY: NetworkPreference = { order: ['base'], fallback: false };
const BASE_PREFERRED: NetworkPreference = { order: ['base'], fallback: true };

const offers = (...networks: string[]) => networks.map((network) => ({ network }));
const valid = (preference: NetworkPreference): StoredNetworkPreference => ({ status: 'valid', preference });

describe('network preference', () => {
  const AUTOMATIC = [SKALE_TEST, BASE_TEST, SKALE_REAL, BASE_REAL];
  const BASE_FIRST = [BASE_TEST, SKALE_TEST, BASE_REAL, SKALE_REAL];

  const cases: ReadonlyArray<readonly [NetworkPreference | undefined, readonly string[]]> = [
    [undefined, AUTOMATIC],
    [{ order: ['skale'], fallback: true }, AUTOMATIC],
    [BASE_PREFERRED, BASE_FIRST],
    [{ order: ['base', 'skale'], fallback: true }, BASE_FIRST],
    [{ order: ['base', 'skale'], fallback: false }, BASE_FIRST],
    [{ order: ['skale'], fallback: false }, [SKALE_TEST, SKALE_REAL]],
    [BASE_ONLY, [BASE_TEST, BASE_REAL]],
  ];

  it.each(cases)('with %j, orders the networks and selects the first one', (preference, expected) => {
    expect(orderNetworks(preference)).toEqual(expected);
    const rich = balancesFrom(PAGE_ORDER.map((network) => [network, '1000']));
    expect(selectNetwork(offers(...PAGE_ORDER), rich, '1000', preference)?.network).toBe(expected[0]);
  });

  it('selects by preference among the networks with balance', () => {
    const onlySkale = balancesFrom([[SKALE_REAL, '1000'], [BASE_REAL, '999']]);
    const accepts = offers(SKALE_REAL, BASE_REAL);
    expect(selectNetwork(accepts, onlySkale, '1000', BASE_PREFERRED)?.network).toBe(SKALE_REAL);
    expect(selectNetwork(accepts, onlySkale, '1000', BASE_ONLY)).toBeNull();
  });
});

describe('applyPreference', () => {
  it('keeps the order of the page without a preference', () => {
    expect(applyPreference(offers(...PAGE_ORDER), { status: 'absent' })).toEqual({ offers: offers(...PAGE_ORDER) });
  });

  it('orders the offers, and leaves out the ones that are not allowed', () => {
    expect(applyPreference(offers(...PAGE_ORDER), valid(BASE_ONLY))).toEqual({
      offers: offers(BASE_TEST, BASE_REAL),
      preference: BASE_ONLY,
    });
  });

  it('tells why nothing is left', () => {
    expect(applyPreference(offers(SKALE_TEST), valid(BASE_ONLY))).toMatchObject({ offers: [], problem: 'not_accepted' });
    expect(applyPreference(offers(SKALE_TEST), { status: 'invalid', problem: 'it is wrong' })).toEqual({
      offers: [],
      problem: 'invalid_preference',
    });
  });
});

describe('planPayment', () => {
  const plan = (
    accepts: string[],
    stored: StoredNetworkPreference,
    approved: { network: string; networkPreference?: unknown },
    autoPay = false,
    realPaymentSigned = false,
  ) => planPayment(offers(...accepts), stored, { autoPay, approved, realPaymentSigned });
  const networks = (result: ReturnType<typeof plan>) => result.offers.map((offer) => offer.network);

  const AUTOMATIC: StoredNetworkPreference = { status: 'absent' };

  it.each([
    ['a real network', SKALE_REAL, [SKALE_REAL]],
    ['a test network', BASE_TEST, [BASE_TEST, SKALE_TEST]],
  ])('after an approval that showed %s, allows only %s', (_case, network, expected) => {
    expect(networks(plan(PAGE_ORDER, AUTOMATIC, { network }))).toEqual(expected);
    expect(networks(plan(PAGE_ORDER, valid(BASE_PREFERRED), { network, networkPreference: BASE_PREFERRED }))).toEqual(expected);
  });

  it('refuses an approved network that the page does not accept any more', () => {
    for (const network of [SKALE_REAL, SKALE_TEST]) {
      expect(plan([BASE_REAL, BASE_TEST], AUTOMATIC, { network })).toEqual({ offers: [], refusal: PAGE_CHANGED_MESSAGE });
    }
  });

  it('refuses an approval given under another preference', () => {
    const page = [SKALE_TEST, BASE_TEST];
    const refusal = PAGE_CHANGED_MESSAGE;
    expect(plan(page, valid(BASE_PREFERRED), { network: SKALE_TEST })).toMatchObject({ refusal });
    expect(plan(page, valid(BASE_PREFERRED), { network: SKALE_TEST, networkPreference: null })).toMatchObject({ refusal });
    expect(plan(page, valid(BASE_PREFERRED), { network: BASE_TEST, networkPreference: BASE_ONLY })).toMatchObject({ refusal });
    expect(plan(page, valid(BASE_PREFERRED), { network: BASE_TEST, networkPreference: 'base' })).toMatchObject({ refusal });
    expect(plan(page, { status: 'absent' }, { network: BASE_TEST, networkPreference: BASE_ONLY })).toMatchObject({ refusal });
    expect(plan(page, valid(BASE_ONLY), { network: BASE_TEST, networkPreference: { ...BASE_ONLY } }).refusal).toBeUndefined();
  });

  it('refuses an approved network outside the allowed families', () => {
    expect(plan([SKALE_TEST, BASE_REAL], valid(BASE_ONLY), { network: SKALE_TEST, networkPreference: BASE_ONLY }))
      .toMatchObject({ refusal: PAGE_CHANGED_MESSAGE });
  });

  it('leaves real money to the reader on a page that takes both, whatever the preference', () => {
    const page = [SKALE_TEST, BASE_REAL];
    expect(plan(page, valid(BASE_ONLY), { network: SKALE_TEST }, true).refusal).toBeDefined();
    expect(networks(plan(page, valid(BASE_PREFERRED), { network: SKALE_TEST }, true))).toEqual([SKALE_TEST]);
    expect(networks(plan([SKALE_REAL, BASE_REAL], valid(BASE_ONLY), { network: SKALE_REAL }, true))).toEqual([BASE_REAL]);
  });

  it('stops auto-pay for real networks only', () => {
    const approved = { network: SKALE_REAL };
    expect(plan([SKALE_REAL, BASE_REAL], AUTOMATIC, approved, true, true).refusal).toBeDefined();
    expect(networks(plan(PAGE_ORDER, AUTOMATIC, approved, true, true))).toEqual([BASE_TEST, SKALE_TEST]);
    expect(networks(plan(PAGE_ORDER, AUTOMATIC, approved, false, true))).toEqual([SKALE_REAL]);
  });
});

describe('selectNetworkToOffer', () => {
  const REAL_ONLY = balancesFrom([[SKALE_REAL, '1000'], [BASE_REAL, '1000']]);
  const offered = (accepts: string[], balances: Map<string, { raw: string }>, refused: string[]) =>
    selectNetworkToOffer(offers(...accepts), balances, '1000', undefined, refused)?.network;

  it('leaves out a refused network while another real one can be paid', () => {
    expect(offered(PAGE_ORDER, REAL_ONLY, [])).toBe(SKALE_REAL);
    expect(offered(PAGE_ORDER, REAL_ONLY, [SKALE_REAL])).toBe(BASE_REAL);
  });

  it('offers it again when no other real one can be paid', () => {
    expect(offered(PAGE_ORDER, balancesFrom([[SKALE_REAL, '1000']]), [SKALE_REAL])).toBe(SKALE_REAL);
    expect(offered([SKALE_REAL, SKALE_TEST], REAL_ONLY, [SKALE_REAL])).toBe(SKALE_REAL);
    expect(offered(PAGE_ORDER, REAL_ONLY, [SKALE_REAL, BASE_REAL])).toBe(SKALE_REAL);
  });

  it('still puts test networks first', () => {
    const rich = balancesFrom(PAGE_ORDER.map((network) => [network, '1000']));
    expect(offered(PAGE_ORDER, rich, [SKALE_REAL])).toBe(SKALE_TEST);
  });

  it('does not count test networks as other real ones', () => {
    expect(otherRealOffers(offers(...PAGE_ORDER), [SKALE_REAL])).toEqual(offers(BASE_REAL));
    expect(otherRealOffers(offers(SKALE_TEST, SKALE_REAL), [SKALE_REAL])).toEqual([]);
  });
});
