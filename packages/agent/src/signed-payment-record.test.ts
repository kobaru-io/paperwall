import { describe, it, expect } from 'vitest';
import { fetchWithPayment } from './payment-engine.js';
import { usePaidSite, PAGES, PAYER, SKALE_TEST, BASE_REAL } from './__tests__/helpers/paid-site.js';

const site = usePaidSite();

describe('record of an HTTP 402 payment', () => {
  it('has the network and payer that were signed, not the ones the site reports', async () => {
    site.offers = [{ network: BASE_REAL, amount: '10000' }];
    site.claimed = { network: SKALE_TEST, payer: '0x0000000000000000000000000000000000000001' };

    const result = await fetchWithPayment(PAGES['402'], { maxPrice: '1' });

    expect(result).toMatchObject({ ok: true, payment: { network: BASE_REAL, payer: PAYER, txHash: '0xtx' } });
    expect(site.history()).toMatchObject([{ network: BASE_REAL }]);
  });
});
