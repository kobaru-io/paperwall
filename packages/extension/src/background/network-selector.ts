import {
  getAllNetworks,
  getExpectedAsset,
  getNetworkPriority,
  isTestnet,
  type NetworkFamily,
} from '../shared/constants.js';
import {
  describeNetworkProblem,
  isSamePreference,
  type NetworkPreference,
  type NetworkProblem,
  type StoredNetworkPreference,
} from '../shared/network-preference.js';

export interface AcceptEntry {
  readonly network: string;
  readonly asset?: string;
  readonly payTo?: string;
}

export interface ResolvedPaymentOption<PayTo = string> {
  /** CAIP-2 network identifier */
  readonly network: string;
  /** Resolved USDC token contract address */
  readonly asset: string;
  /** Recipient address of the selected entry */
  readonly payTo: PayTo;
}

/**
 * List the networks payments may use, best first. Test networks always come
 * before real ones, so that a preference never spends real money while test
 * money can pay. Without fallback, only the preferred families are listed.
 */
export function orderNetworks(preference?: NetworkPreference): string[] {
  const preferred = preference?.order ?? [];
  const position = (family: NetworkFamily): number =>
    preferred.includes(family) ? preferred.indexOf(family) : preferred.length;

  return [...getAllNetworks()]
    .filter(([, { family }]) => !preference || preference.fallback || preferred.includes(family))
    .sort(([a, { family: familyA }], [b, { family: familyB }]) =>
      Number(isTestnet(b)) - Number(isTestnet(a))
      || position(familyA) - position(familyB)
      || getNetworkPriority(a) - getNetworkPriority(b))
    .map(([network]) => network);
}

/** Whether payments may use a network. An invalid preference allows none. */
export function isNetworkAllowed(network: string, stored: StoredNetworkPreference): boolean {
  if (stored.status === 'invalid') return false;
  return orderNetworks(stored.status === 'valid' ? stored.preference : undefined).includes(network);
}

/**
 * Selects the first network, in the order of orderNetworks, that has sufficient
 * balance for the required payment amount. Pure function with no side effects.
 *
 * @param accepts - Publisher-advertised payment options
 * @param balances - User balances keyed by CAIP-2 network identifier
 * @param requiredAmount - Payment amount in atomic units (decimal integer string)
 * @param preference - Network families to try first, or the only ones to use
 * @returns The best viable resolved payment option, or null if none qualify
 */
export function selectNetwork<T extends AcceptEntry>(
  accepts: ReadonlyArray<T>,
  balances: ReadonlyMap<string, { raw: string }>,
  requiredAmount: string,
  preference?: NetworkPreference,
): ResolvedPaymentOption<T['payTo']> | null {
  const required = BigInt(requiredAmount);

  for (const { network, asset: offered, payTo } of sortOffers(accepts, preference)) {
    const asset = getExpectedAsset(network);
    // A publisher-supplied asset that doesn't match the registry rejects the entry
    if (!asset || (offered && offered.toLowerCase() !== asset.toLowerCase())) continue;
    if (BigInt(balances.get(network)?.raw ?? '0') >= required) return { network, asset, payTo };
  }
  return null;
}

export interface PreferredOffers<T> {
  /** What may be paid, best first. In the order of the page without a preference. */
  readonly offers: ReadonlyArray<T>;
  readonly preference?: NetworkPreference;
  /** Set when the preference is the reason that `offers` is empty. */
  readonly problem?: NetworkProblem;
}

/**
 * Applies the stored preference to what a page accepts, and leaves out the
 * networks in `refused`, which already refused a payment of the page.
 */
export function applyPreference<T extends AcceptEntry>(
  accepts: ReadonlyArray<T>,
  stored: StoredNetworkPreference,
  refused: readonly string[] = [],
): PreferredOffers<T> {
  if (stored.status === 'invalid') return { offers: [], problem: 'invalid_preference' };
  if (stored.status === 'absent') return { offers: leaveOutRefused(accepts, refused) };

  const { preference } = stored;
  const offers = sortOffers(accepts, preference);
  return offers.length === 0 && !preference.fallback
    ? { offers, preference, problem: 'not_accepted' }
    : { offers: leaveOutRefused(offers, refused), preference };
}

/** What the reader is told when the prompt no longer matches what would be paid. */
export const PAGE_CHANGED_MESSAGE =
  'This page changed. Open Paperwall again to see what you are paying for.';

export interface PaymentPlan<T> {
  readonly offers: ReadonlyArray<T>;
  readonly preference?: NetworkPreference;
  /** Why nothing may be paid. */
  readonly refusal?: string;
}

/** Decides which offers of a page a payment may use, best first. */
export function planPayment<T extends AcceptEntry>(
  accepts: ReadonlyArray<T>,
  stored: StoredNetworkPreference,
  { autoPay, approved, refused = [] }: {
    readonly autoPay: boolean;
    readonly approved: { readonly network: string; readonly networkPreference?: unknown };
    /** Real networks that already refused a payment of this page. */
    readonly refused?: readonly string[];
  },
): PaymentPlan<T> {
  const { offers: preferred, preference, problem } = applyPreference(accepts, stored, refused);

  // An approval that showed a testnet must never move real money. Auto-pay
  // shows nothing, so on a page that takes both it only uses testnets and
  // leaves real money to the popup, even when the preference rules those out.
  const testnetOnly = autoPay
    ? accepts.some((offer) => isTestnet(offer.network))
    : isTestnet(approved.network);
  const offers = testnetOnly ? preferred.filter((offer) => isTestnet(offer.network)) : preferred;
  const refuse = (refusal: string): PaymentPlan<T> => ({ offers: [], preference, refusal });

  if (problem === 'invalid_preference') return refuse(describeNetworkProblem(problem));
  if (!autoPay && !isSamePreference(approved.networkPreference, preference)) return refuse(PAGE_CHANGED_MESSAGE);
  if (problem) return refuse(describeNetworkProblem(problem, preference));
  if (autoPay && offers.length === 0) return refuse('No preferred network can be paid without approval');
  if (!autoPay && !isNetworkAllowed(approved.network, stored)) return refuse(PAGE_CHANGED_MESSAGE);
  // An older prompt may still show a refused network. It must not pay on another one.
  if (!autoPay && refused.includes(approved.network) && !offers.some(({ network }) => network === approved.network)) {
    return refuse(PAGE_CHANGED_MESSAGE);
  }
  return { offers, preference };
}

/**
 * The real networks to remember as refused after `network` refused a signed
 * payment. The list is empty when no other real network in `payable` is left, so
 * that all of them can be tried again. Undefined for a test network: those are
 * never remembered.
 */
export function refusedAfter(
  network: string,
  payable: readonly string[],
  refused: readonly string[],
): readonly string[] | undefined {
  if (isTestnet(network)) return undefined;
  return payable.some((other) => other !== network && !isTestnet(other)) ? [...refused, network] : [];
}

// ── Internal Helpers ─────────────────────────────────────────────

/** Keeps every offer when all were refused: the reader then has nothing else to choose. */
function leaveOutRefused<T extends AcceptEntry>(offers: ReadonlyArray<T>, refused: readonly string[]): ReadonlyArray<T> {
  const rest = offers.filter((offer) => !refused.includes(offer.network));
  return rest.length > 0 ? rest : offers;
}

/** Drops the networks that may not be used. The order of the page breaks ties. */
function sortOffers<T extends AcceptEntry>(accepts: ReadonlyArray<T>, preference?: NetworkPreference): T[] {
  return orderNetworks(preference).flatMap((network) => accepts.filter((offer) => offer.network === network));
}
