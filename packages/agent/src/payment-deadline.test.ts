import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fetchWithPayment, flushPendingSettlements } from './payment-engine.js';
import { usePaidSite, PAGES } from './__tests__/helpers/paid-site.js';

vi.mock('./budget-reservation.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./budget-reservation.js')>()),
  PAYMENT_ANSWER_DEADLINE_MS: 50,
}));

const site = usePaidSite();
const reservations = (): string[] => fs.readdirSync(path.join(process.env['HOME'] ?? '', '.paperwall', 'reservations'));

describe('signed payment whose answer never ends', () => {
  it.each([
    ['402', 'false', 200],
    ['402', 'false', 402],
    ['client', 'false', 200],
    ['client', 'false', 400],
    ['client', 'true', 200],
    ['server', 'false', 200],
  ] as const)('is recorded as failed at the deadline (%s page, optimistic %s, HTTP %i)', async (mode, optimistic, status) => {
    vi.stubEnv('PAPERWALL_OPTIMISTIC', optimistic);
    site.writeBudget({ totalMax: '0.01' });
    site.unfinishedStatus = status;

    const result = await fetchWithPayment(PAGES[mode], {});
    await flushPendingSettlements();

    expect(result.ok).toBe(optimistic === 'true');
    expect(site.signed).toHaveLength(1);
    expect(site.history()).toMatchObject([{ amount: '10000', txHash: '', mode, status: 'failed' }]);
    expect(reservations()).toEqual([]);
  });
});

describe('answer that never ends before the payment is signed', () => {
  it.each(['client', 'server'] as const)('signs nothing (%s page)', async (mode) => {
    site.writeBudget({ totalMax: '0.01' });
    site.unfinishedBeforePayment = true;

    expect(await fetchWithPayment(PAGES[mode], {})).toMatchObject({ ok: false });
    expect(site.signed).toEqual([]);
    expect(site.history()).toEqual([]);
    expect(reservations()).toEqual([]);
  });

  it('does not hold an HTTP 402 payment', async () => {
    site.writeBudget({ totalMax: '0.01' });
    site.unfinishedBeforePayment = true;

    expect(await fetchWithPayment(PAGES['402'], {})).toMatchObject({ ok: true });
    expect(site.history()).toHaveLength(1);
  });
});
