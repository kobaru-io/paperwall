import { describe, it, expect, vi } from 'vitest';
import { fetchWithPayment } from './payment-engine.js';
import { setNetworkPreference, clearNetworkPreference } from './network-preference.js';
import type { NetworkFamily } from './networks.js';
import { usePaidSite, PAGES, FREE_PAGE, SKALE_TEST, BASE_TEST, SKALE_REAL, BASE_REAL } from './__tests__/helpers/paid-site.js';

const site = usePaidSite();
const PRICE = '10000';
const INVALID_FILES = ['', 'null', '{"order":["solana"],"fallback":true}', '{"order":["base"]}'];

const offer = (...networks: readonly string[]): void => {
  site.offers = networks.map((network) => ({ network, amount: PRICE }));
};

/** Expected text of a refusal caused by the preference: its name and the commands that change it. */
const namesPreference = (family: string): unknown =>
  expect.stringMatching(new RegExp(`${family}.*paperwall network prefer <skale\\|base>.*paperwall network reset`));

describe.each(Object.entries(PAGES))('preferred network (%s page)', (_mode, url) => {
  const pay = (network?: string): ReturnType<typeof fetchWithPayment> =>
    fetchWithPayment(url, { maxPrice: '1', ...(network === undefined ? {} : { network }) });

  it.each<[NetworkFamily | undefined, string[]]>([
    [undefined, [SKALE_TEST, BASE_TEST, SKALE_REAL, BASE_REAL]],
    ['skale', [SKALE_TEST, BASE_TEST, SKALE_REAL, BASE_REAL]],
    ['base', [BASE_TEST, SKALE_TEST, BASE_REAL, SKALE_REAL]],
  ])('with the preference %s, empties the networks in order', async (family, order) => {
    if (family) setNetworkPreference([family], true);
    offer(BASE_REAL, SKALE_REAL, BASE_TEST, SKALE_TEST);
    for (const network of order) {
      await pay();
      site.balances[network] = 0;
    }
    expect(site.signed).toEqual(order);
    expect(await pay()).toMatchObject({
      ok: false, error: 'no_balance', message: 'Insufficient balance on all advertised networks',
    });
  });

  it('falls back when the site does not accept the preferred family', async () => {
    setNetworkPreference(['base'], true);
    offer(SKALE_REAL);
    await pay();
    expect(site.signed).toEqual([SKALE_REAL]);
  });

  it('follows a preference that changes between two payments', async () => {
    offer(SKALE_REAL, BASE_REAL);
    setNetworkPreference(['base'], true);
    await pay();
    setNetworkPreference(['skale'], true);
    await pay();
    setNetworkPreference(['base'], false);
    await pay();
    clearNetworkPreference();
    await pay();
    expect(site.signed).toEqual([BASE_REAL, SKALE_REAL, BASE_REAL, SKALE_REAL]);
  });

  describe('without fallback', () => {
    it('signs nothing when the site offers only the other family', async () => {
      setNetworkPreference(['base'], false);
      offer(SKALE_TEST, SKALE_REAL);
      expect(await pay()).toMatchObject({
        ok: false,
        error: 'unsupported_network',
        message: namesPreference(`base.*Offered: ${SKALE_TEST}, ${SKALE_REAL}\\.`),
      });
      expect(site.signed).toEqual([]);
    });

    it('signs nothing when only the other family has balance', async () => {
      setNetworkPreference(['skale'], false);
      offer(SKALE_TEST, SKALE_REAL, BASE_TEST);
      site.balances = { [SKALE_TEST]: 0, [SKALE_REAL]: 9_999, [BASE_TEST]: 5_000_000 };
      expect(await pay()).toMatchObject({ ok: false, error: 'no_balance', message: namesPreference('skale') });
      expect(site.signed).toEqual([]);
    });

    it('pays on the first network of the family when no balance can be read', async () => {
      setNetworkPreference(['base'], false);
      offer(SKALE_TEST, BASE_REAL, BASE_TEST);
      site.balances = { [SKALE_TEST]: 5_000_000 };
      await pay();
      expect(site.signed).toEqual([BASE_TEST]);
    });

    it('pays on the network of the family that did not answer when the other is empty', async () => {
      setNetworkPreference(['base'], false);
      offer(SKALE_TEST, BASE_TEST, BASE_REAL);
      site.balances = { [SKALE_TEST]: 5_000_000, [BASE_TEST]: 0 };
      await pay();
      expect(site.signed).toEqual([BASE_REAL]);
    });

    it('pays with real USDC when the test network is of the other family', async () => {
      setNetworkPreference(['base'], false);
      offer(SKALE_TEST, BASE_REAL);
      await pay();
      expect(site.signed).toEqual([BASE_REAL]);
    });
  });

  it('uses the first network that did not answer, in the preferred order', async () => {
    setNetworkPreference(['base'], true);
    offer(SKALE_TEST, SKALE_REAL, BASE_REAL);
    site.balances = { [SKALE_TEST]: 0 };
    await pay();
    expect(site.signed).toEqual([BASE_REAL]);
  });

  it.each([undefined, '{"order":["base"],"fallback":false}', ...INVALID_FILES])(
    'refuses a page without a valid offer in the same way with the file %j',
    async (content) => {
      if (content !== undefined) site.writeNetworkPreference(content);
      site.offers = [{ network: SKALE_TEST, amount: 'abc' }];
      expect(await pay()).toMatchObject({ ok: false, error: 'no_viable_network' });
      expect(site.signed).toEqual([]);
    },
  );

  it.each(['{"order":["base"],"fallback":false}', ...INVALID_FILES])(
    'ignores the file %j when a network is required',
    async (content) => {
      site.writeNetworkPreference(content);
      offer(SKALE_REAL, BASE_REAL);
      await pay(SKALE_REAL);
      vi.stubEnv('PAPERWALL_NETWORK', SKALE_REAL);
      await pay();
      expect(site.signed).toEqual([SKALE_REAL, SKALE_REAL]);
    },
  );

  it.each(INVALID_FILES)('signs nothing with the invalid file %j', async (content) => {
    site.writeNetworkPreference(content);
    offer(SKALE_REAL, BASE_REAL);
    expect(await pay()).toMatchObject({
      ok: false,
      error: 'invalid_network_preference',
      message: expect.stringMatching(/paperwall network prefer <skale\|base>.*paperwall network reset/),
    });
    expect(site.signed).toEqual([]);
    expect(site.history()).toEqual([]);
  });
});

it.each(INVALID_FILES)('loads a free page with the invalid file %j', async (content) => {
  site.writeNetworkPreference(content);
  expect(await fetchWithPayment(FREE_PAGE, {})).toMatchObject({ ok: true, content: 'free' });
});
