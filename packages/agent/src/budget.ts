import { readJsonFile, writeJsonFile } from './storage.js';
import { getSpendingTotals } from './history.js';

// -- Constants ---

/** budget.json; also the InvalidBudgetEntry key used when the file as a whole is unusable. */
const BUDGET_FILENAME = 'budget.json';
const USDC_DECIMALS = 6;
const USDC_MULTIPLIER = 10n ** BigInt(USDC_DECIMALS);

/** The limit keys budget.json may contain, in validation/report order. */
const BUDGET_LIMIT_KEYS: readonly BudgetLimitKey[] = ['perRequestMax', 'dailyMax', 'totalMax'];

// -- Types ---

export interface BudgetConfig {
  readonly perRequestMax?: string;
  readonly dailyMax?: string;
  readonly totalMax?: string;
}

export interface BudgetCheckResult {
  readonly allowed: boolean;
  readonly reason?: 'per_request' | 'daily' | 'total' | 'max_price' | 'no_budget' | 'invalid_budget';
  readonly limit?: string;
  readonly spent?: string;
  /** Stored limits that are present but malformed (only with reason "invalid_budget"). */
  readonly invalid?: readonly InvalidBudgetEntry[];
}

/** A stored budget limit that is present but not a valid USDC amount string. */
export interface InvalidBudgetEntry {
  /** Limit key (e.g. "dailyMax"), or "budget.json" when the file itself is unusable. */
  readonly key: string;
  readonly value: unknown;
}

/** budget.json as read from disk, with its malformed entries. */
export interface StoredBudget {
  /**
   * Parsed content as stored (unvalidated): null when the file is absent or
   * cannot be read/parsed. For display only; use `budget` for amounts.
   */
  readonly raw: unknown;
  /** The stored limits, only when budget.json exists and is fully valid; otherwise null. */
  readonly budget: BudgetConfig | null;
  /**
   * Present-but-malformed limits. A single "budget.json" entry when the file
   * cannot be read/parsed or is not a JSON object. Empty when there is no file.
   */
  readonly invalid: readonly InvalidBudgetEntry[];
}

/** A limit key budget.json may contain. */
export type BudgetLimitKey = keyof BudgetConfig;

/**
 * Thrown by setBudget when a provided limit is not a valid USDC amount.
 * Carries the offending key so callers can name their own flag/parameter.
 */
export class InvalidBudgetAmountError extends Error {
  readonly key: BudgetLimitKey;
  readonly value: string;

  constructor(key: BudgetLimitKey, value: string) {
    super(`Invalid ${key} "${value}": ${USDC_AMOUNT_FORMAT_HINT}`);
    this.name = 'InvalidBudgetAmountError';
    this.key = key;
    this.value = value;
  }
}

/**
 * Thrown by setBudget when the stored budget has a malformed limit that the
 * update would keep. Callers report it as error code "invalid_budget".
 */
export class InvalidStoredBudgetError extends Error {
  readonly invalidKeys: readonly string[];

  constructor(message: string, invalidKeys: readonly string[]) {
    super(message);
    this.name = 'InvalidStoredBudgetError';
    this.invalidKeys = invalidKeys;
  }
}

// -- Amount Format ---

/**
 * Plain decimal USDC amount: ASCII digits, optionally followed by a dot and
 * 1-6 fractional digits. Rejects signs, whitespace, exponents ("1e2"), hex
 * ("0x10"), "Infinity"/"NaN", Unicode digits and more precision than USDC can
 * represent. Single source of truth: every caller goes through isValidUsdcAmount.
 */
const USDC_AMOUNT_PATTERN = new RegExp(`^[0-9]+(\\.[0-9]{1,${USDC_DECIMALS}})?$`);

/**
 * Check that a user-supplied USDC amount (budget limit or max price) is a
 * non-negative decimal that converts exactly to the smallest unit.
 * "0" is valid and means "allow no paid requests".
 */
export function isValidUsdcAmount(value: string): boolean {
  return USDC_AMOUNT_PATTERN.test(value);
}

/**
 * Human-readable description of the accepted amount format, for error messages.
 */
export const USDC_AMOUNT_FORMAT_HINT =
  `expected a non-negative USDC amount with at most ${USDC_DECIMALS} decimal places (e.g. 0.05)`;

// -- Public API ---

/**
 * Convert human-readable USDC string (e.g., "0.01") to smallest unit string (e.g., "10000").
 * Uses integer arithmetic to avoid floating-point precision issues.
 * Throws unless the input passes isValidUsdcAmount, so lenient BigInt parsing
 * ("0x10", "", " 5", "+1") can never turn into a limit.
 */
export function usdcToSmallest(usdc: string): string {
  if (!isValidUsdcAmount(usdc)) {
    throw new Error(`Invalid USDC amount ${JSON.stringify(usdc)}: ${USDC_AMOUNT_FORMAT_HINT}`);
  }
  const parts = usdc.split('.');
  const wholePart = parts[0] ?? '0';
  const fracPart = (parts[1] ?? '').padEnd(USDC_DECIMALS, '0').slice(0, USDC_DECIMALS);

  const whole = BigInt(wholePart) * USDC_MULTIPLIER;
  const frac = BigInt(fracPart);

  return (whole + frac).toString();
}

/**
 * Convert smallest unit string (e.g., "10000") to human-readable USDC string (e.g., "0.01").
 */
export function smallestToUsdc(smallest: string): string {
  const value = BigInt(smallest);
  const whole = value / USDC_MULTIPLIER;
  const remainder = value % USDC_MULTIPLIER;

  // Pad remainder to 6 digits, then strip trailing zeros but keep at least 2 decimal places
  const fracStr = remainder.toString().padStart(USDC_DECIMALS, '0');
  const trimmed = fracStr.replace(/0+$/, '');

  const decimal = trimmed.length < 2 ? trimmed.padEnd(2, '0') : trimmed;

  return `${whole}.${decimal}`;
}

/**
 * Find stored budget limits that are present but malformed.
 *
 * A limit key that exists must hold a string passing isValidUsdcAmount; any
 * other value (numbers such as 0, "", null, "0x10", "+1", ...) is reported.
 * A non-object budget (array, string, number, ...) is reported as a single
 * entry under the key "budget.json". `null` means "no budget" and is not reported.
 */
export function findInvalidBudgetEntries(budget: unknown): readonly InvalidBudgetEntry[] {
  if (budget === null || budget === undefined) return [];
  if (typeof budget !== 'object' || Array.isArray(budget)) {
    return [{ key: BUDGET_FILENAME, value: budget }];
  }
  const record = budget as Readonly<Record<string, unknown>>;
  const invalid: InvalidBudgetEntry[] = [];
  for (const key of BUDGET_LIMIT_KEYS) {
    if (!Object.hasOwn(record, key)) continue;
    const value = record[key];
    if (typeof value !== 'string' || !isValidUsdcAmount(value)) {
      invalid.push({ key, value });
    }
  }
  return invalid;
}

/**
 * Human-readable description of invalid stored limits, for error messages.
 */
export function describeInvalidBudget(entries: readonly InvalidBudgetEntry[]): string {
  if (entries.some((entry) => entry.key === BUDGET_FILENAME)) {
    return `Stored budget is invalid: ~/.paperwall/${BUDGET_FILENAME} is unreadable or not a JSON object. ` +
      'Fix or delete it, then set limits with "paperwall budget set".';
  }
  const parts = entries.map((entry) => `${entry.key}=${formatStoredValue(entry.value)}`);
  return `Stored budget is invalid (${parts.join(', ')}): ${USDC_AMOUNT_FORMAT_HINT}. ` +
    'Replace the invalid limit(s) with "paperwall budget set" (or the set_budget MCP tool).';
}

/**
 * Set budget limits. Merges with existing config (partial update); undefined
 * values are ignored. Every provided limit is validated before anything is
 * written. Throws InvalidBudgetAmountError (first invalid key, in
 * BUDGET_LIMIT_KEYS order) if a provided limit is not a valid USDC amount, and
 * InvalidStoredBudgetError if the stored budget has an invalid limit that this
 * update does not replace (it would otherwise be kept silently and block every
 * payment).
 */
export function setBudget(partial: Partial<BudgetConfig>): BudgetConfig {
  for (const key of BUDGET_LIMIT_KEYS) {
    const value = partial[key];
    if (value !== undefined && !isValidUsdcAmount(value)) {
      throw new InvalidBudgetAmountError(key, value);
    }
  }

  const stored = readStoredBudget();
  const updates = filterUndefined(partial);
  const keptInvalid = stored.invalid.filter(
    (entry) => !Object.hasOwn(updates, entry.key),
  );
  if (keptInvalid.length > 0) {
    const wholeFile = keptInvalid.some((entry) => entry.key === BUDGET_FILENAME);
    throw new InvalidStoredBudgetError(
      wholeFile
        ? describeInvalidBudget(keptInvalid)
        : `${describeInvalidBudget(keptInvalid)} Include the invalid limit(s) in this update to replace them.`,
      keptInvalid.map((entry) => entry.key),
    );
  }

  // Only invalid limits that this update replaces remain, so the stored object is safe to merge
  const merged: BudgetConfig = {
    ...((stored.raw as BudgetConfig | null) ?? {}),
    ...updates,
  };

  writeJsonFile(BUDGET_FILENAME, merged);
  return merged;
}

/**
 * Read budget.json without throwing: a file that cannot be read or parsed is
 * reported as the "budget.json" invalid entry (same as a non-object budget),
 * so every caller fails closed with "invalid_budget" instead of crashing.
 */
export function readStoredBudget(): StoredBudget {
  let raw: unknown;
  try {
    raw = readJsonFile<unknown>(BUDGET_FILENAME) ?? null;
  } catch {
    return { raw: null, budget: null, invalid: [{ key: BUDGET_FILENAME, value: undefined }] };
  }
  const invalid = findInvalidBudgetEntries(raw);
  // Validated: no invalid entries means raw is null or an object whose present limits are valid amounts
  const budget = invalid.length === 0 ? (raw as BudgetConfig | null) : null;
  return { raw, budget, invalid };
}

/**
 * Check if a payment amount (in smallest units) is within all budget limits.
 * maxPrice is in USDC (human-readable), e.g., "0.05"; an empty string means no cap.
 *
 * Fails closed: if budget.json is unreadable or any stored limit is malformed,
 * the payment is declined with reason "invalid_budget" (even when maxPrice is
 * given), because the configured limits cannot be enforced.
 */
export function checkBudget(amountSmallest: string, maxPrice?: string, reserved = 0n): BudgetCheckResult {
  const { budget, invalid } = readStoredBudget();
  if (invalid.length > 0) {
    return { allowed: false, reason: 'invalid_budget', invalid };
  }
  const amount = BigInt(amountSmallest);

  // If no budget configured: require maxPrice as a fallback
  if (!budget) {
    if (!maxPrice) {
      return { allowed: false, reason: 'no_budget' };
    }
    // With maxPrice but no budget, check maxPrice only
    const maxPriceSmallest = BigInt(usdcToSmallest(maxPrice));
    if (amount > maxPriceSmallest) {
      return {
        allowed: false,
        reason: 'max_price',
        limit: maxPriceSmallest.toString(),
      };
    }
    return { allowed: true };
  }

  // Check per-request limit
  if (budget.perRequestMax !== undefined) {
    const perRequestLimit = BigInt(usdcToSmallest(budget.perRequestMax));
    if (amount > perRequestLimit) {
      return {
        allowed: false,
        reason: 'per_request',
        limit: perRequestLimit.toString(),
      };
    }
  }

  // Check maxPrice flag (overrides per-request if more restrictive)
  if (maxPrice) {
    const maxPriceSmallest = BigInt(usdcToSmallest(maxPrice));
    if (amount > maxPriceSmallest) {
      return {
        allowed: false,
        reason: 'max_price',
        limit: maxPriceSmallest.toString(),
      };
    }
  }

  // Check daily and total limits (single file read for both)
  if (budget.dailyMax !== undefined || budget.totalMax !== undefined) {
    const totals = getSpendingTotals();

    if (budget.dailyMax !== undefined) {
      const dailyLimit = BigInt(usdcToSmallest(budget.dailyMax));
      const todaySpent = BigInt(totals.today) + reserved;
      if (todaySpent + amount > dailyLimit) {
        return {
          allowed: false,
          reason: 'daily',
          limit: dailyLimit.toString(),
          spent: todaySpent.toString(),
        };
      }
    }

    if (budget.totalMax !== undefined) {
      const totalLimit = BigInt(usdcToSmallest(budget.totalMax));
      const lifetimeSpent = BigInt(totals.lifetime) + reserved;
      if (lifetimeSpent + amount > totalLimit) {
        return {
          allowed: false,
          reason: 'total',
          limit: totalLimit.toString(),
          spent: lifetimeSpent.toString(),
        };
      }
    }
  }

  return { allowed: true };
}

// -- Internal Helpers ---

/**
 * Render a stored value for error messages (JSON form, truncated).
 */
function formatStoredValue(value: unknown): string {
  const json = JSON.stringify(value) ?? String(value);
  return json.length > 40 ? `${json.slice(0, 37)}...` : json;
}

/**
 * Strip undefined values from an object so Object.assign / spread merge works correctly.
 */
function filterUndefined(obj: Partial<BudgetConfig>): Partial<BudgetConfig> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result as Partial<BudgetConfig>;
}
