import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { checkBudget } from './budget.js';
import type { BudgetCheckResult } from './budget.js';
import { acquireLock, getConfigDir } from './storage.js';

// -- Constants ---

const RESERVATIONS_DIR = 'reservations';

/**
 * How long a reservation counts when the process that made it died before
 * releasing it. Longer than any payment takes.
 */
const RESERVATION_TTL_MS = 10 * 60 * 1000;

// -- Types ---

export type BudgetReservationResult =
  | { readonly allowed: true; readonly release: () => void }
  | { readonly allowed: false; readonly check: BudgetCheckResult };

// -- Public API ---

/**
 * Check the budget and set the amount aside until the payment is in the
 * history. Payments in progress, in this process or in another one, count as
 * spent, so concurrent payments cannot exceed a limit together.
 *
 * The lock covers only the check, never the payment: it expires after a few
 * seconds, and a publisher can take longer than that to answer.
 *
 * Call `release` after the payment is in the history or was not made.
 */
export async function reserveBudget(amount: string, maxPrice?: string): Promise<BudgetReservationResult> {
  const unlock = await acquireLock('budget');
  try {
    const check = checkBudget(amount, maxPrice, getReservedTotal());
    if (!check.allowed) {
      return { allowed: false, check };
    }

    // The name holds the whole record, so a file is never read half-written
    const file = path.join(getReservationsDir(), `${Date.now()}_${amount}_${randomUUID()}`);
    fs.writeFileSync(file, '', { mode: 0o600 });
    return { allowed: true, release: () => fs.rmSync(file, { force: true }) };
  } finally {
    unlock();
  }
}

// -- Internal Helpers ---

function getReservationsDir(): string {
  const dir = path.join(getConfigDir(), RESERVATIONS_DIR);
  fs.mkdirSync(dir, { mode: 0o700, recursive: true });
  return dir;
}

/** Sum the payments in progress, in atomic units, and delete expired records. */
function getReservedTotal(): bigint {
  const dir = getReservationsDir();
  let total = 0n;
  for (const name of fs.readdirSync(dir)) {
    const match = /^(\d+)_(\d+)_/.exec(name);
    if (!match?.[1] || !match[2]) continue;
    if (Date.now() - Number(match[1]) > RESERVATION_TTL_MS) {
      fs.rmSync(path.join(dir, name), { force: true });
      continue;
    }
    total += BigInt(match[2]);
  }
  return total;
}
