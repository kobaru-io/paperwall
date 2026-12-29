import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { reserveBudget } from './budget-reservation.js';
import { fetchWithPayment, flushPendingSettlements } from './payment-engine.js';
import { usePaidSite, PAGES } from './__tests__/helpers/paid-site.js';

const site = usePaidSite();
const reservations = (): string[] => fs.readdirSync(path.join(process.env['HOME'] ?? '', '.paperwall', 'reservations'));

describe('budget with payments in progress', () => {
  it.each([
    ['402', 'false'],
    ['client', 'false'],
    ['client', 'true'],
    ['server', 'false'],
  ] as const)('holds the daily limit for concurrent payments (%s page, optimistic %s)', async (mode, optimistic) => {
    vi.stubEnv('PAPERWALL_OPTIMISTIC', optimistic);
    site.writeBudget({ dailyMax: '0.02' });
    site.onPayment = () => new Promise((resolve) => setTimeout(resolve, 100));

    const results = await Promise.all(Array.from({ length: 5 }, () => fetchWithPayment(PAGES[mode], {})));
    await flushPendingSettlements();

    expect(results.filter((result) => result.ok)).toHaveLength(2);
    expect(site.signed).toHaveLength(2);
    expect(site.history()).toHaveLength(2);
    expect(reservations()).toEqual([]);
  });

  it.each(Object.entries(PAGES))('counts a signed payment that got no answer (%s page)', async (_mode, url) => {
    site.writeBudget({ totalMax: '0.01' });
    site.onPayment = async () => { throw new TypeError('fetch failed'); };

    expect(await fetchWithPayment(url, {})).toMatchObject({ ok: false });
    expect(await fetchWithPayment(url, {})).toMatchObject({ ok: false, error: 'budget_exceeded' });
    expect(site.signed).toHaveLength(1);
    expect(site.history()).toMatchObject([{ amount: '10000', txHash: '', status: 'failed' }]);
  });
});

describe('reserveBudget', () => {
  it('frees the amount when released', async () => {
    site.writeBudget({ totalMax: '0.01' });
    const first = await reserveBudget('10000');
    expect(await reserveBudget('1')).toMatchObject({ allowed: false, check: { reason: 'total' } });
    if (first.allowed) first.release();
    expect(await reserveBudget('10000')).toMatchObject({ allowed: true });
  });

  it('forgets the reservation of a process that died, after 10 minutes', async () => {
    site.writeBudget({ totalMax: '0.01' });
    const now = Date.now();
    await reserveBudget('10000');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 11 * 60 * 1000);
    try {
      expect(await reserveBudget('10000')).toMatchObject({ allowed: true });
      expect(reservations()).toHaveLength(1);
    } finally {
      clock.mockRestore();
    }
  });
});
