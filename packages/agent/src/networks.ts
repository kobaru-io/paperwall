/** Families of networks a reader can prefer. Each has a test and a real network. */
export const NETWORK_FAMILIES = ['skale', 'base'] as const;

export type NetworkFamily = (typeof NETWORK_FAMILIES)[number];

export function isNetworkFamily(value: unknown): value is NetworkFamily {
  return (NETWORK_FAMILIES as readonly unknown[]).includes(value);
}

export interface NetworkConfig {
  readonly name: string;
  readonly family: NetworkFamily;
  readonly rpcUrl: string;
  readonly usdcAddress: `0x${string}`;
  readonly chainId: number;
}

const KNOWN_NETWORKS: ReadonlyMap<string, NetworkConfig> = new Map<string, NetworkConfig>([
  [
    'eip155:324705682',
    {
      name: 'SKALE Testnet',
      family: 'skale',
      rpcUrl: 'https://base-sepolia-testnet.skalenodes.com/v1/jubilant-horrible-ancha',
      usdcAddress: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD',
      chainId: 324705682,
    },
  ],
  [
    'eip155:84532',
    {
      name: 'Base Sepolia',
      family: 'base',
      rpcUrl: 'https://sepolia.base.org',
      usdcAddress: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
      chainId: 84532,
    },
  ],
  [
    'eip155:1187947933',
    {
      name: 'SKALE Mainnet',
      family: 'skale',
      rpcUrl: 'https://skale-base.skalenodes.com/v1/base',
      usdcAddress: '0x85889c8c714505E0c94b30fcfcF64fE3Ac8FCb20',
      chainId: 1187947933,
    },
  ],
  [
    'eip155:8453',
    {
      name: 'Base Mainnet',
      family: 'base',
      rpcUrl: 'https://mainnet.base.org',
      usdcAddress: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
      chainId: 8453,
    },
  ],
]);

const TESTNET_NETWORKS: ReadonlySet<string> = new Set([
  'eip155:324705682',
  'eip155:84532',
]);

const NETWORK_PRIORITIES: ReadonlyMap<string, number> = new Map([
  ['eip155:324705682', 0],
  ['eip155:84532', 1],
  ['eip155:1187947933', 2],
  ['eip155:8453', 3],
]);

export function getNetwork(caip2: string): NetworkConfig {
  const config = KNOWN_NETWORKS.get(caip2);
  if (!config) {
    throw new Error(`unsupported network: ${caip2}`);
  }
  return config;
}

/**
 * Resolve the only network payments may use, or undefined to choose one
 * automatically for each payment.
 *
 * Precedence: explicit value (CLI flag / caller) > PAPERWALL_NETWORK. An empty
 * PAPERWALL_NETWORK counts as unset, because Docker Compose passes it that way;
 * an empty explicit value is an error, so a flag with a missing value never
 * widens the choice.
 *
 * @throws If the network is not a supported CAIP-2 identifier
 */
export function resolveRequiredNetwork(explicit?: string): string | undefined {
  const network = explicit?.trim() ?? (process.env['PAPERWALL_NETWORK']?.trim() || undefined);
  if (network === undefined) return undefined;
  getNetwork(network);
  return network;
}

export function parseChainId(caip2: string): number {
  const match = /^eip155:(\d+)$/.exec(caip2);
  if (!match?.[1]) {
    throw new Error(`Invalid CAIP-2 format (expected eip155:<chainId>): ${caip2}`);
  }
  return Number(match[1]);
}

export function getAllNetworks(): ReadonlyMap<string, NetworkConfig> {
  return KNOWN_NETWORKS;
}

export function getExpectedAsset(caip2: string): `0x${string}` | null {
  const config = KNOWN_NETWORKS.get(caip2);
  return config ? config.usdcAddress : null;
}

/**
 * Spend controls for every x402 client: which tokens it may pay with.
 *
 * x402 only allows its built-in default assets unless a client lists others in
 * `allowedAssets`, and SKALE USDC is not a default asset, so the USDC contract
 * of each known network is listed. x402 also caps default assets (such as Base
 * USDC) at $1 per payment; that cap is off because Paperwall's own limits
 * (budget, max price, auto-pay rules) decide how much a payment may cost.
 */
export function getPaymentSpendControls(): {
  allowedAssets: Array<{ network: `${string}:${string}`; asset: string }>;
  maxAmountPerPayment: false;
} {
  return {
    allowedAssets: [...KNOWN_NETWORKS].map(([network, config]) => ({
      network: network as `${string}:${string}`,
      asset: config.usdcAddress,
    })),
    maxAmountPerPayment: false,
  };
}

export function isTestnet(caip2: string): boolean {
  return TESTNET_NETWORKS.has(caip2);
}

export function getNetworkPriority(caip2: string): number {
  return NETWORK_PRIORITIES.get(caip2) ?? Infinity;
}
