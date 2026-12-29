import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { reserveBudget } from './budget-reservation.js';
import { acquireLock } from './storage.js';
import { fetchWithPayment, flushPendingSettlements } from './payment-engine.js';
import { usePaidSite, PAGES } from './__tests__/helpers/paid-site.js';

const site = usePaidSite();
const configFile = (name: string): string => path.join(process.env['HOME'] ?? '', '.paperwall', name);
const reservations = (): string[] => fs.readdirSync(configFile('reservations'));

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
    expect(reservations()).toEqual([]);
  });

  it.each(Object.entries(PAGES))('signs nothing when the budget cannot be checked (%s page)', async (_mode, url) => {
    site.writeBudget({ dailyMax: '1' });
    fs.writeFileSync(configFile('history.jsonl'), 'not json\n');

    expect(await fetchWithPayment(url, {})).toMatchObject({
      ok: false,
      error: 'payment_error',
      message: expect.stringContaining('nothing was signed'),
      url,
    });
    expect(site.signed).toEqual([]);
    expect(reservations()).toEqual([]);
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
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 9 * 60 * 1000);
    try {
      expect(await reserveBudget('10000')).toMatchObject({ allowed: false, check: { reason: 'total' } });
      clock.mockReturnValue(now + 11 * 60 * 1000);
      expect(await reserveBudget('10000')).toMatchObject({ allowed: true });
      expect(reservations()).toHaveLength(1);
    } finally {
      clock.mockRestore();
    }
  });
  it.each(['0x2710', ' 10000', '0010000'])('counts an amount written as "%s"', async (amount) => {
    site.writeBudget({ totalMax: '0.01' });
    expect(await reserveBudget(amount)).toMatchObject({ allowed: true });
    expect(await reserveBudget('1')).toMatchObject({ allowed: false, check: { reason: 'total', spent: '10000' } });
  });

  // Root can write to a read-only file
  it.skipIf(process.getuid?.() === 0)('refuses when the history cannot be written', async () => {
    site.writeBudget({ perRequestMax: '1' });
    fs.writeFileSync(configFile('history.jsonl'), '', { mode: 0o400 });
    await expect(reserveBudget('10000')).rejects.toThrow('history.jsonl');
    expect(reservations()).toEqual([]);
  });

  it('does not create the history', async () => {
    site.writeBudget({ totalMax: '0.01' });
    expect(await reserveBudget('10000')).toMatchObject({ allowed: true });
    expect(fs.existsSync(configFile('history.jsonl'))).toBe(false);
  });

  it('waits while another process holds the budget lock', async () => {
    site.writeBudget({ totalMax: '0.01' });
    const unlock = await acquireLock('budget');
    let done = false;
    const pending = reserveBudget('10000').finally(() => { done = true; });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(done).toBe(false);
    unlock();
    expect(await pending).toMatchObject({ allowed: true });
  });
});
