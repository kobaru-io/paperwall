// ── Auto-Pay Storage Manager ────────────────────────────────────────
// CRUD operations for auto-pay rules, budget tracking, and denylist.
// All amounts are string-encoded raw USDC units (6 decimals) for BigInt arithmetic.

import type { SiteRule, AutoPayRules, HeldSpending } from '../shared/auto-pay-types.js';
import { checkAutoPayEligibility, type AutoPayDecision } from './auto-pay-rules.js';
import { normalizeOrigin } from '../shared/origin-security.js';

export type { SiteRule, AutoPayRules };

const STORAGE_KEY = 'autoPayRules';

/** Above it, a refused payment just stays spent. */
const MAX_HELD = 100;

// ── Defaults ─────────────────────────────────────────────────────

const DEFAULT_RULES: AutoPayRules = {
  globalEnabled: true,
  dailyLimitRaw: '2000000',     // $2.00
  monthlyLimitRaw: '20000000',  // $20.00
  dailySpentRaw: '0',
  monthlySpentRaw: '0',
  dailyPeriodStart: 0,
  monthlyPeriodStart: 0,
  defaultSiteBudgetRaw: '500000',  // $0.50
  defaultMaxAmountRaw: '100000',   // $0.10
  sites: {},
  denylist: [],
  onboardingCompleted: false,
  explainerDismissed: false,
};

// ── Period Reset Logic ───────────────────────────────────────────

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function isNewCalendarMonth(periodStart: number, now: number): boolean {
  const periodDate = new Date(periodStart);
  const nowDate = new Date(now);
  return (
    periodDate.getUTCFullYear() !== nowDate.getUTCFullYear() ||
    periodDate.getUTCMonth() !== nowDate.getUTCMonth()
  );
}

function applyLazyResets(rules: AutoPayRules, now: number): AutoPayRules {
  let updated = { ...rules };
  let changed = false;

  // Daily reset: 24h elapsed since period start
  if (now - updated.dailyPeriodStart >= MS_PER_DAY) {
    updated = { ...updated, dailySpentRaw: '0', dailyPeriodStart: now };
    changed = true;
  }

  // Monthly reset: new calendar month
  if (updated.monthlyPeriodStart === 0 || isNewCalendarMonth(updated.monthlyPeriodStart, now)) {
    updated = { ...updated, monthlySpentRaw: '0', monthlyPeriodStart: now };
    changed = true;
  }

  // Per-site monthly resets
  const sites = { ...updated.sites };
  let sitesChanged = false;
  for (const origin of Object.keys(sites)) {
    const site = sites[origin]!;
    if (site.monthlyPeriodStart === 0 || isNewCalendarMonth(site.monthlyPeriodStart, now)) {
      sites[origin] = { ...site, monthlySpentRaw: '0', monthlyPeriodStart: now };
      sitesChanged = true;
    }
  }

  if (sitesChanged) {
    updated = { ...updated, sites };
    changed = true;
  }

  return changed ? updated : rules;
}

// ── Validation Helpers ───────────────────────────────────────────

function validateOrigin(origin: string): string {
  if (!origin.startsWith('https://')) {
    throw new Error('Invalid origin: must use HTTPS');
  }
  return normalizeOrigin(origin);
}

function isValidRawAmount(s: string): boolean {
  try {
    return BigInt(s) > 0n;
  } catch {
    return false;
  }
}

// ── Internal Helpers ─────────────────────────────────────────────

async function readRaw(): Promise<AutoPayRules> {
  const data = await chrome.storage.local.get(STORAGE_KEY);
  return (data[STORAGE_KEY] as AutoPayRules | undefined) ?? { ...DEFAULT_RULES };
}

async function write(rules: AutoPayRules): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEY]: rules });
}

// Every change reads the rules, edits them and writes them back. Running one
// at a time keeps two tabs from both spending the same budget.
let changeQueue: Promise<void> = Promise.resolve();

function exclusive<T>(task: () => Promise<T>): Promise<T> {
  const run = changeQueue.then(task);
  changeQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * Takes an amount out of what was spent. A period that started after the
 * deduction is left alone: it never counted the amount.
 */
function giveBack(
  rules: AutoPayRules,
  origin: string,
  amountRaw: string,
  deductedAt: number,
): AutoPayRules {
  const amount = BigInt(amountRaw);
  const lower = (spentRaw: string, periodStart: number): string => {
    if (periodStart > deductedAt) return spentRaw;
    const rest = BigInt(spentRaw) - amount;
    return (rest < 0n ? 0n : rest).toString();
  };

  const normalizedOrigin = normalizeOrigin(origin);
  const site = rules.sites[normalizedOrigin];
  return {
    ...rules,
    dailySpentRaw: lower(rules.dailySpentRaw, rules.dailyPeriodStart),
    monthlySpentRaw: lower(rules.monthlySpentRaw, rules.monthlyPeriodStart),
    sites: site
      ? {
          ...rules.sites,
          [normalizedOrigin]: { ...site, monthlySpentRaw: lower(site.monthlySpentRaw, site.monthlyPeriodStart) },
        }
      : rules.sites,
  };
}

// ── Public API ───────────────────────────────────────────────────

/**
 * Returns the full auto-pay rules with lazy period resets applied.
 * If resets occurred, the updated rules are persisted.
 */
export function getRules(): Promise<AutoPayRules> {
  return exclusive(loadRules);
}

/** getRules() for code that already runs inside `exclusive`, which would deadlock. */
export async function loadRules(): Promise<AutoPayRules> {
  const raw = await readRaw();
  const now = Date.now();
  const reset = applyLazyResets(raw, now);
  if (reset !== raw) {
    await write(reset);
  }
  return reset;
}

/**
 * Adds a site to the trusted list with the given max amount.
 * A new site gets the default budget if none is provided; a site already trusted
 * keeps its budget, what it has spent and a higher max amount. Removes from
 * denylist if present.
 */
export function trustSite(
  origin: string,
  maxAmountRaw: string,
  monthlyBudgetRaw?: string,
): Promise<void> {
  return exclusive(async () => {
    const normalized = validateOrigin(origin);

    const rules = await readRaw();
    const now = Date.now();
    const existing = rules.sites[normalized];
    const site: SiteRule = {
      origin: normalized,
      maxAmountRaw: existing && BigInt(existing.maxAmountRaw) > BigInt(maxAmountRaw)
        ? existing.maxAmountRaw
        : maxAmountRaw,
      monthlyBudgetRaw: monthlyBudgetRaw ?? existing?.monthlyBudgetRaw ?? rules.defaultSiteBudgetRaw,
      monthlySpentRaw: existing?.monthlySpentRaw ?? '0',
      monthlyPeriodStart: existing?.monthlyPeriodStart ?? now,
      createdAt: existing?.createdAt ?? now,
    };
    const sites = { ...rules.sites, [normalized]: site };
    const denylist = rules.denylist.filter((o) => o !== normalized);
    await write({ ...rules, sites, denylist });
  });
}

/**
 * Removes a site from the trusted list.
 */
export function removeSite(origin: string): Promise<void> {
  return exclusive(async () => {
    const normalized = normalizeOrigin(origin);
    const rules = await readRaw();
    const sites = { ...rules.sites };
    delete sites[normalized];
    await write({ ...rules, sites });
  });
}

/**
 * Updates a trusted site's maxAmount or budget.
 */
export function updateSite(
  origin: string,
  changes: { maxAmountRaw?: string; monthlyBudgetRaw?: string },
): Promise<void> {
  return exclusive(async () => {
    if (changes.maxAmountRaw !== undefined && !isValidRawAmount(changes.maxAmountRaw)) {
      throw new Error('Invalid maxAmountRaw: must be a positive BigInt-parseable string');
    }
    if (changes.monthlyBudgetRaw !== undefined && !isValidRawAmount(changes.monthlyBudgetRaw)) {
      throw new Error('Invalid monthlyBudgetRaw: must be a positive BigInt-parseable string');
    }
    const normalized = normalizeOrigin(origin);
    const rules = await readRaw();
    const existing = rules.sites[normalized];
    if (!existing) return;
    const sites = { ...rules.sites, [normalized]: { ...existing, ...changes } };
    await write({ ...rules, sites });
  });
}

/**
 * Updates global limits or defaults.
 */
export function updateGlobals(changes: {
  dailyLimitRaw?: string;
  monthlyLimitRaw?: string;
  defaultSiteBudgetRaw?: string;
  defaultMaxAmountRaw?: string;
}): Promise<void> {
  return exclusive(async () => {
    const rawFields: (keyof typeof changes)[] = [
      'dailyLimitRaw', 'monthlyLimitRaw', 'defaultSiteBudgetRaw', 'defaultMaxAmountRaw',
    ];
    for (const field of rawFields) {
      const value = changes[field];
      if (value !== undefined && !isValidRawAmount(value)) {
        throw new Error(`Invalid ${field}: must be a positive BigInt-parseable string`);
      }
    }
    const rules = await readRaw();
    await write({ ...rules, ...changes });
  });
}

/**
 * Adds an origin to the denylist. Removes from trusted sites if present.
 */
export function addToDenylist(origin: string): Promise<void> {
  return exclusive(async () => {
    const normalized = validateOrigin(origin);
    const rules = await readRaw();
    const sites = { ...rules.sites };
    delete sites[normalized];
    const denylist = rules.denylist.includes(normalized)
      ? rules.denylist
      : [...rules.denylist, normalized];
    await write({ ...rules, sites, denylist });
  });
}

/**
 * Removes an origin from the denylist.
 */
export function removeFromDenylist(origin: string): Promise<void> {
  return exclusive(async () => {
    const normalized = normalizeOrigin(origin);
    const rules = await readRaw();
    const denylist = rules.denylist.filter((o) => o !== normalized);
    await write({ ...rules, denylist });
  });
}

/**
 * Pauses or resumes all auto-pay.
 */
export function toggleEnabled(enabled: boolean): Promise<void> {
  return exclusive(async () => {
    const rules = await readRaw();
    await write({ ...rules, globalEnabled: enabled });
  });
}

/**
 * Atomically deducts spending from site + global budgets.
 * Applies lazy resets before deduction.
 */
export function deductSpending(origin: string, amountRaw: string): Promise<void> {
  return exclusive(async () => {
    const normalizedOrigin = normalizeOrigin(origin);
    const rules = await readRaw();
    const now = Date.now();
    const reset = applyLazyResets(rules, now);

    const amount = BigInt(amountRaw);

    // Global daily
    const newDailySpent = (BigInt(reset.dailySpentRaw) + amount).toString();
    // Global monthly
    const newMonthlySpent = (BigInt(reset.monthlySpentRaw) + amount).toString();

    let sites = { ...reset.sites };
    const site = sites[normalizedOrigin];
    if (site) {
      sites = {
        ...sites,
        [normalizedOrigin]: {
          ...site,
          monthlySpentRaw: (BigInt(site.monthlySpentRaw) + amount).toString(),
        },
      };
    }

    await write({
      ...reset,
      dailySpentRaw: newDailySpent,
      monthlySpentRaw: newMonthlySpent,
      sites,
    });
  });
}

/**
 * Gives back what checkAndDeduct took, for a payment that can never be charged.
 * One that was signed for a real network goes to holdSpending instead.
 */
export function refundSpending(origin: string, amountRaw: string, deductedAt: number): Promise<void> {
  return exclusive(async () => write(giveBack(await readRaw(), origin, amountRaw, deductedAt)));
}

/** Keeps the budget of a refused payment deducted until closeHold decides about it. */
export function holdSpending(hold: HeldSpending): Promise<void> {
  return exclusive(async () => {
    const rules = await readRaw();
    const held = rules.held ?? [];
    if (held.length >= MAX_HELD) return;
    await write({ ...rules, held: [...held, hold] });
  });
}

/** Ends the hold of a payment, and gives its budget back when it was never charged. */
export function closeHold(nonce: string, { refund }: { readonly refund: boolean }): Promise<void> {
  return exclusive(async () => {
    const rules = await readRaw();
    const hold = rules.held?.find(({ authorization }) => authorization.nonce === nonce);
    if (!hold) return;
    const rest = { ...rules, held: rules.held?.filter((other) => other !== hold) };
    // One write for both, so that nothing is given back twice
    await write(refund ? giveBack(rest, hold.origin, hold.amountRaw, hold.deductedAt) : rest);
  });
}

/**
 * Atomically checks auto-pay eligibility AND deducts spending in a single
 * read-modify-write cycle. Prevents TOCTOU race where two concurrent tabs
 * could both pass the budget check before either deducts.
 *
 * Delegates the 9-step decision chain to checkAutoPayEligibility (single
 * source of truth in auto-pay-rules.ts). On 'auto-pay' action, the
 * deduction has already been applied.
 */
export function checkAndDeduct(
  origin: string,
  priceRaw: string,
): Promise<AutoPayDecision> {
  return exclusive(async () => {
    // Delegate the 9-step decision to the canonical rules engine
    const decision = await checkAutoPayEligibility(origin, priceRaw);

    if (decision.action !== 'auto-pay') {
      return decision;
    }

    // Decision is auto-pay: atomically deduct spending
    const normalizedOrigin = normalizeOrigin(origin);
    const raw = await readRaw();
    const now = Date.now();
    const rules = applyLazyResets(raw, now);

    let price: bigint;
    try {
      price = BigInt(priceRaw);
    } catch {
      return { action: 'prompt', reason: 'Invalid price value' };
    }

    const site = rules.sites[normalizedOrigin];
    const newDailySpent = (BigInt(rules.dailySpentRaw) + price).toString();
    const newMonthlySpent = (BigInt(rules.monthlySpentRaw) + price).toString();
    const updatedSites = site
      ? {
          ...rules.sites,
          [normalizedOrigin]: {
            ...site,
            monthlySpentRaw: (BigInt(site.monthlySpentRaw) + price).toString(),
          },
        }
      : rules.sites;

    await write({
      ...rules,
      dailySpentRaw: newDailySpent,
      monthlySpentRaw: newMonthlySpent,
      sites: updatedSites,
    });

    return { action: 'auto-pay' };
  });
}

/**
 * First-run setup: sets global limits and marks onboarding complete.
 */
export function initializeDefaults(
  dailyLimitRaw: string,
  monthlyLimitRaw: string,
  defaultSiteBudgetRaw: string,
): Promise<void> {
  return exclusive(async () => {
    const rules = await readRaw();
    const now = Date.now();
    await write({
      ...rules,
      dailyLimitRaw,
      monthlyLimitRaw,
      defaultSiteBudgetRaw,
      dailyPeriodStart: now,
      monthlyPeriodStart: now,
      onboardingCompleted: true,
    });
  });
}

/**
 * Sets the explainer dismissed flag.
 */
export function dismissExplainer(): Promise<void> {
  return exclusive(async () => {
    const rules = await readRaw();
    await write({ ...rules, explainerDismissed: true });
  });
}
