import { describe, it, expect } from 'vitest';
import { fetchWithPayment } from './payment-engine.js';
import { usePaidSite, PAGES, SKALE_TEST, SKALE_REAL, BASE_REAL } from './__tests__/helpers/paid-site.js';

const site = usePaidSite();
const PRICE = '10000';

const BAD_AMOUNTS = ['0x2710', ' 10000', 'abc', '1.5', '', '-1', '9'.repeat(79)].map((amount) => ({ amount }));
const BAD_ASSET = { amount: PRICE, asset: 5 };

describe.each(Object.entries(PAGES))('automatic network (%s page)', (_mode, url) => {
  const pay = (): ReturnType<typeof fetchWithPayment> => fetchWithPayment(url, { maxPrice: '1' });

  it('prefers a test network, then SKALE, whatever the order of the page', async () => {
    site.offers = [BASE_REAL, SKALE_REAL, SKALE_TEST].map((network) => ({ network, amount: PRICE }));
    await pay();
    site.offers = [BASE_REAL, SKALE_REAL].map((network) => ({ network, amount: PRICE }));
    await pay();
    expect(site.signed).toEqual([SKALE_TEST, SKALE_REAL]);
  });

  it('pays where there is balance', async () => {
    site.offers = [SKALE_TEST, SKALE_REAL, BASE_REAL].map((network) => ({ network, amount: PRICE }));
    site.balances = { [SKALE_TEST]: 0, [SKALE_REAL]: 9_999, [BASE_REAL]: 10_000 };
    await pay();
    expect(site.signed).toEqual([BASE_REAL]);
  });

  it('signs nothing without enough balance', async () => {
    site.balances = { [SKALE_TEST]: 9_999 };
    expect(await pay()).toMatchObject({ ok: false, error: 'no_balance' });
    expect(site.signed).toEqual([]);
  });

  it('uses the price of the chosen offer', async () => {
    site.offers = [{ network: SKALE_REAL, amount: '10000' }, { network: BASE_REAL, amount: '30000' }];
    site.balances = { [SKALE_REAL]: 0, [BASE_REAL]: 5_000_000 };
    expect(await pay()).toMatchObject({ ok: true, payment: { network: BASE_REAL, amount: '30000' } });
  });

  it('follows the network order when no balance can be read', async () => {
    site.offers = [BASE_REAL, SKALE_REAL].map((network) => ({ network, amount: PRICE }));
    site.balances = {};
    await pay();
    expect(site.signed).toEqual([SKALE_REAL]);
  });

  it('compares each balance with the price on that network', async () => {
    site.offers = [{ network: SKALE_REAL, amount: '10000' }, { network: BASE_REAL, amount: '30000' }];
    site.balances = { [SKALE_REAL]: 0, [BASE_REAL]: 20_000 };
    expect(await pay()).toMatchObject({ ok: false, error: 'no_balance' });
    expect(site.signed).toEqual([]);
  });

  it('pays the offer it can afford when a network has two prices', async () => {
    site.offers = [{ network: BASE_REAL, amount: '30000' }, { network: BASE_REAL, amount: '10000' }];
    site.balances = { [BASE_REAL]: 20_000 };
    expect(await pay()).toMatchObject({ ok: true, payment: { network: BASE_REAL, amount: '10000' } });
    expect(site.signed).toEqual([BASE_REAL]);
  });

  it('uses a network with enough balance before one whose balance cannot be read', async () => {
    site.offers = [SKALE_REAL, BASE_REAL].map((network) => ({ network, amount: PRICE }));
    site.balances = { [BASE_REAL]: 10_000 };
    await pay();
    expect(site.signed).toEqual([BASE_REAL]);
  });

  it('uses the first network that did not answer when the others cannot pay', async () => {
    site.offers = [BASE_REAL, SKALE_REAL, SKALE_TEST].map((network) => ({ network, amount: PRICE }));
    site.balances = { [SKALE_TEST]: 0 };
    await pay();
    site.balances = { [SKALE_TEST]: 9_999, [SKALE_REAL]: 0 };
    await pay();
    expect(site.signed).toEqual([SKALE_REAL, BASE_REAL]);
  });

  it.each([...BAD_AMOUNTS, BAD_ASSET, {}, { amount: 10_000 }])('skips the invalid offer %j', async (bad) => {
    site.offers = [{ network: SKALE_TEST, ...bad }, { network: BASE_REAL, amount: PRICE }];
    await pay();
    site.offers = [{ network: BASE_REAL, ...bad }, { network: BASE_REAL, amount: PRICE }];
    await fetchWithPayment(url, { maxPrice: '1', network: BASE_REAL });
    expect(site.signed).toEqual([BASE_REAL, BASE_REAL]);
  });

  it.each(BAD_AMOUNTS)('refuses a page with only the invalid offer %j', async (bad) => {
    site.offers = [{ network: SKALE_TEST, ...bad }];
    expect(await pay()).toMatchObject({ ok: false, error: 'no_viable_network' });
    expect(await fetchWithPayment(url, { maxPrice: '1', network: SKALE_TEST })).toMatchObject({
      ok: false,
      error: 'asset_mismatch',
      message: `Publisher has no valid USDC offer on network ${SKALE_TEST}`,
    });
    expect(site.signed).toEqual([]);
  });

  it('refuses a page whose only offer has an invalid asset', async () => {
    site.offers = [{ network: SKALE_TEST, ...BAD_ASSET }];
    expect(await pay()).toMatchObject({ ok: false });
    expect(await fetchWithPayment(url, { maxPrice: '1', network: SKALE_TEST })).toMatchObject({ ok: false });
    expect(site.signed).toEqual([]);
  });
});

it.each([{}, { amount: 10_000 }])('refuses an HTTP 402 with only the invalid offer %j', async (bad) => {
  site.offers = [{ network: SKALE_TEST, ...bad }];
  expect(await fetchWithPayment(PAGES['402'], { maxPrice: '1' })).toMatchObject({ ok: false, error: 'no_viable_network' });
  expect(await fetchWithPayment(PAGES['402'], { maxPrice: '1', network: SKALE_TEST })).toMatchObject({ ok: false, error: 'asset_mismatch' });
  expect(site.signed).toEqual([]);
});
