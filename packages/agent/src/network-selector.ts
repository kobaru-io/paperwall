import { getNetworkPriority, getExpectedAsset } from './networks.js';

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

/**
 * Resolve the offers the agent can pay: known network and the network's own
 * USDC. Sorted by network priority, best first; the order of the page breaks
 * ties. Pure function with no side effects.
 */
export function rankOffers(accepts: ReadonlyArray<AcceptEntry>): ResolvedPaymentOption[] {
  return accepts
    .flatMap((entry) => {
      const asset = getExpectedAsset(entry.network);
      if (!asset) return []; // unknown network
      if (entry.asset && entry.asset.toLowerCase() !== asset.toLowerCase()) return []; // not USDC
      return [{ network: entry.network, amount: entry.amount, asset, payTo: entry.payTo }];
    })
    .sort((a, b) => getNetworkPriority(a.network) - getNetworkPriority(b.network));
}

/**
 * Select the highest-priority offer whose network has enough balance for the
 * price of that offer. Pure function with no side effects.
 *
 * @param accepts - Publisher-advertised payment options
 * @param balances - User balances keyed by CAIP-2 network identifier
 * @returns The best viable resolved payment option, or null if none qualify
 */
export function selectNetwork(
  accepts: ReadonlyArray<AcceptEntry>,
  balances: ReadonlyMap<string, { raw: string }>,
): ResolvedPaymentOption | null {
  return rankOffers(accepts).find(
    (offer) => BigInt(balances.get(offer.network)?.raw ?? '0') >= BigInt(offer.amount),
  ) ?? null;
}
