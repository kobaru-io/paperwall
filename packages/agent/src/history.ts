import * as fs from 'node:fs';
import * as path from 'node:path';
import { appendJsonlFile, getConfigDir, readJsonlFile } from './storage.js';

const HISTORY_FILENAME = 'history.jsonl';
const DEFAULT_RECENT_COUNT = 20;

export interface HistoryEntry {
  readonly ts: string;
  readonly url: string;
  readonly amount: string;
  readonly asset: string;
  readonly network: string;
  readonly txHash: string;
  readonly mode: 'client' | 'server' | '402';
  readonly status?: 'pending' | 'confirmed' | 'failed';
  readonly settledAt?: string;
  readonly error?: string;
}

/**
 * Append a payment entry to history.jsonl.
 */
export function appendPayment(entry: HistoryEntry): void {
  appendJsonlFile(HISTORY_FILENAME, entry);
}

/**
 * Throw if history.jsonl exists and cannot be written.
 */
export function assertHistoryWritable(): void {
  const file = path.join(getConfigDir(), HISTORY_FILENAME);
  if (!fs.existsSync(file)) return;
  try {
    fs.accessSync(file, fs.constants.W_OK);
  } catch {
    throw new Error(`the payment history (${HISTORY_FILENAME}) cannot be written`);
  }
}

/**
 * Read recent history entries, returning the last N (default 20).
 */
export function getRecent(count?: number): HistoryEntry[] {
  const entries = readJsonlFile<HistoryEntry>(HISTORY_FILENAME);
  const n = count ?? DEFAULT_RECENT_COUNT;

  if (entries.length <= n) {
    return entries;
  }

  return entries.slice(entries.length - n);
}

/**
 * Read history once and return both today's total and lifetime total.
 * Both values are in smallest units as strings.
 */
export function getSpendingTotals(): { today: string; lifetime: string; count: number } {
  const entries = readJsonlFile<HistoryEntry>(HISTORY_FILENAME);

  const now = new Date();
  const todayStart = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    0, 0, 0, 0,
  ));

  let todayTotal = 0n;
  let lifetimeTotal = 0n;

  for (const entry of entries) {
    const amount = BigInt(entry.amount);
    lifetimeTotal += amount;
    const entryDate = new Date(entry.ts);
    if (entryDate.getTime() >= todayStart.getTime()) {
      todayTotal += amount;
    }
  }

  return {
    today: todayTotal.toString(),
    lifetime: lifetimeTotal.toString(),
    count: entries.length,
  };
}

/**
 * Sum all payment amounts where ts falls on today's date (UTC).
 * Returns the total in smallest units as a string.
 */
export function getTodayTotal(): string {
  return getSpendingTotals().today;
}

/**
 * Sum all payment amounts ever recorded.
 * Returns the total in smallest units as a string.
 */
export function getLifetimeTotal(): string {
  return getSpendingTotals().lifetime;
}
