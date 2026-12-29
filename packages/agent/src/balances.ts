import { getBalance } from './wallet.js';
import { getAllNetworks, getNetwork, isTestnet, resolveRequiredNetwork } from './networks.js';
import { readNetworkPreference, describeInvalidNetworkPreference } from './network-preference.js';
import { orderNetworks } from './network-selector.js';
import { log } from './logger.js';
import type { NetworkPreference } from './network-preference.js';

// -- Types ---

/** Which networks payments may use now, and what decided it. */
export interface PaymentNetworks {
  /** CAIP-2 ids, best first. Every network, in the automatic order, when payments are refused. */
  readonly order: readonly string[];
  /** The only network payments may use, if one is required. */
  readonly required?: string;
  readonly preference?: NetworkPreference;
  /** Problem that does not stop payments. */
  readonly warning?: string;
  /** Why every payment is refused, if it is. */
  readonly refusal?: {
    readonly error: 'unsupported_network' | 'invalid_network_preference';
    readonly message: string;
  };
}

interface NetworkLabel {
  readonly network: string;
  readonly name: string;
  readonly testnet: boolean;
}

/** Balance of one network. A failed lookup has no balance, because unknown is not the same as empty. */
export type NetworkBalance = NetworkLabel & (
  | { readonly balance: string; readonly balanceFormatted: string; readonly error?: undefined }
  | { readonly error: 'unavailable' }
);

// -- Public API ---

/** Read which networks payments may use now. The preference can change while a server runs. */
export function readPaymentNetworks(): PaymentNetworks {
  let required: string | undefined;
  try {
    required = resolveRequiredNetwork();
  } catch (error: unknown) {
    const message = `PAPERWALL_NETWORK blocks every payment without --network (${describeReason(error)}). `
      + `Unset it or use one of: ${[...getAllNetworks().keys()].join(', ')}`;
    return { order: orderNetworks(), refusal: { error: 'unsupported_network', message } };
  }

  const stored = readNetworkPreference();
  const preference = stored.status === 'valid' ? stored.preference : undefined;
  const warning = stored.status === 'invalid' ? describeInvalidNetworkPreference(stored.problem) : undefined;
  // A required network still pays with an invalid preference, because it is not read
  if (required) return { order: [required], required, preference, warning };
  if (warning) return { order: orderNetworks(), refusal: { error: 'invalid_network_preference', message: warning } };
  return { order: orderNetworks(preference), preference };
}

/**
 * Query the USDC balance of each network in parallel, keeping the given order.
 *
 * @throws If no network answered, with the reason of each one
 */
export async function getNetworkBalances(networks: readonly string[]): Promise<NetworkBalance[]> {
  const failures: string[] = [];
  const balances = await Promise.all(networks.map(async (network): Promise<NetworkBalance> => {
    const { name } = getNetwork(network);
    const label = { network, name, testnet: isTestnet(network) };
    try {
      const { balance, balanceFormatted } = await getBalance(network);
      return { ...label, balance, balanceFormatted };
    } catch (error: unknown) {
      failures.push(`${name}: ${describeReason(error)}`);
      return { ...label, error: 'unavailable' };
    }
  }));

  if (failures.length === networks.length) {
    throw new Error(`No network answered. ${failures.join('; ')}`);
  }
  for (const failure of failures) log(`Balance unavailable on ${failure}`);
  return balances;
}

// -- Internal Helpers ---

function describeReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
