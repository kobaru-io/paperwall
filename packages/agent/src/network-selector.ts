import { getAllNetworks, getNetworkPriority, getExpectedAsset, isTestnet } from './networks.js';
import type { NetworkFamily } from './networks.js';
import type { NetworkPreference } from './network-preference.js';

export interface AcceptEntry {
  readonly network: string;
  /** Price of this offer in atomic units (decimal integer string) */
  readonly amount: string;
  readonly asset?: string;
  readonly payTo: string;
}

export interface ResolvedPaymentOption {
  /** CAIP-2 network identifier */
  readonly network: string;
  /** Price in atomic units (decimal integer string) */
  readonly amount: string;
  /** Resolved USDC token contract address */
  readonly asset: string;
  /** Resolved recipient address */
  readonly payTo: string;
}

/** 78 digits hold any uint256. The site writes the amount, so its type is not trusted. */
const ATOMIC_AMOUNT = /^\d{1,78}$/;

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

/**
 * Resolve the offers the agent can pay: usable network, the network's own USDC
 * and a valid amount. Sorted by orderNetworks, best first; the order of the
 * page breaks ties. Pure function with no side effects.
 */
export function rankOffers(
  accepts: ReadonlyArray<AcceptEntry>,
  preference?: NetworkPreference,
): ResolvedPaymentOption[] {
  const order = orderNetworks(preference);
  return accepts
    .flatMap((entry) => {
      const asset = getExpectedAsset(entry.network);
      if (!asset || !order.includes(entry.network)) return []; // unknown, or ruled out by the preference
      if (typeof entry.amount !== 'string' || !ATOMIC_AMOUNT.test(entry.amount)) return [];
      if (entry.asset !== undefined && typeof entry.asset !== 'string') return [];
      if (entry.asset && entry.asset.toLowerCase() !== asset.toLowerCase()) return []; // not USDC
      return [{ network: entry.network, amount: entry.amount, asset, payTo: entry.payTo }];
    })
    .sort((a, b) => order.indexOf(a.network) - order.indexOf(b.network));
}

/**
 * Select the first offer, in the order of rankOffers, whose network has enough balance for the
 * price of that offer. Pure function with no side effects.
 *
 * @param accepts - Publisher-advertised payment options
 * @param balances - User balances keyed by CAIP-2 network identifier
 * @param preference - Network families to try first, or the only ones to use
 * @returns The best viable resolved payment option, or null if none qualify
 */
export function selectNetwork(
  accepts: ReadonlyArray<AcceptEntry>,
  balances: ReadonlyMap<string, { raw: string }>,
  preference?: NetworkPreference,
): ResolvedPaymentOption | null {
  return rankOffers(accepts, preference).find(
    (offer) => BigInt(balances.get(offer.network)?.raw ?? '0') >= BigInt(offer.amount),
  ) ?? null;
}
