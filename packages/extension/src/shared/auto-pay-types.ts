// ── Shared Auto-Pay Types ────────────────────────────────────────
// Shared between background (auto-pay-storage) and popup (budget) bundles.
// Kept in src/shared/ so both esbuild entry points can import independently.

export interface SiteRule {
  origin: string;
  maxAmountRaw: string;
  monthlyBudgetRaw: string;
  monthlySpentRaw: string;
  monthlyPeriodStart: number;
  createdAt: number;
}

/** A signed EIP-3009 authorization, which can be charged once until it expires. */
export interface SignedAuthorization {
  readonly network: string;
  readonly from: string;
  readonly nonce: string;
  /** In seconds, as the chain compares it. */
  readonly validBefore: number;
}

/** Budget of a refused auto-pay that can still be charged. */
export interface HeldSpending {
  readonly origin: string;
  readonly amountRaw: string;
  readonly deductedAt: number;
  readonly authorization: SignedAuthorization;
}

export interface AutoPayRules {
  globalEnabled: boolean;
  dailyLimitRaw: string;
  monthlyLimitRaw: string;
  dailySpentRaw: string;
  monthlySpentRaw: string;
  dailyPeriodStart: number;
  monthlyPeriodStart: number;
  defaultSiteBudgetRaw: string;
  defaultMaxAmountRaw: string;
  sites: Record<string, SiteRule>;
  denylist: string[];
  onboardingCompleted: boolean;
  explainerDismissed: boolean;
  /** Already counted as spent. Rules saved by older versions do not have it. */
  held?: readonly HeldSpending[];
}
