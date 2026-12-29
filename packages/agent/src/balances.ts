import { getBalance } from './wallet.js';
import { getNetwork, isTestnet } from './networks.js';
import { log } from './logger.js';

// -- Types ---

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

/**
 * Query the USDC balance of each network in parallel, keeping the given order.
 *
 * @throws If no network answered. The text of an RPC is not trusted, so the reasons only go to the log
 */
export async function getNetworkBalances(networks: readonly string[]): Promise<NetworkBalance[]> {
  const failures = new Map<string, unknown>();
  const balances = await Promise.all(networks.map(async (network): Promise<NetworkBalance> => {
    const label = { network, name: getNetwork(network).name, testnet: isTestnet(network) };
    try {
      const { balance, balanceFormatted } = await getBalance(network);
      return { ...label, balance, balanceFormatted };
    } catch (error: unknown) {
      failures.set(network, error);
      return { ...label, error: 'unavailable' };
    }
  }));

  for (const { network, name } of balances) {
    if (!failures.has(network)) continue;
    const error = failures.get(network);
    log(`Balance unavailable on ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (failures.size === networks.length) throw new Error('No network answered');
  return balances;
}
