import { readJsonFile } from '../storage.js';
import { parseAccessKeys } from './access-gate.js';
import { resolveRequiredNetwork } from '../networks.js';
import type { ServerConfig } from './types.js';

interface CliOptions {
  readonly port?: string;
  readonly host?: string;
  readonly network?: string;
  readonly authTtl?: string;
}

const SERVER_CONFIG_FILENAME = 'server.json';

export function resolveServerConfig(cli: CliOptions): ServerConfig {
  const file = readJsonFile<Partial<ServerConfig>>(SERVER_CONFIG_FILENAME);

  const rawPort = parseInt(
    cli.port ??
      process.env['PAPERWALL_PORT'] ??
      String(file?.port ?? 4000),
    10,
  );
  const port = Number.isNaN(rawPort) ? 4000 : rawPort;
  const host =
    cli.host ??
    process.env['PAPERWALL_HOST'] ??
    file?.host ??
    '0.0.0.0';
  // Undefined means the network is chosen automatically for each payment
  const network =
    resolveRequiredNetwork(cli.network) ??
    resolveRequiredNetwork(readFileNetwork(file?.network));

  const rawAuthTtl = parseInt(
    cli.authTtl ??
      process.env['PAPERWALL_AUTH_TTL'] ??
      String(file?.authTtl ?? 300),
    10,
  );
  const authTtl = Number.isNaN(rawAuthTtl) ? 300 : rawAuthTtl;

  const envKeys = parseAccessKeys(process.env['PAPERWALL_ACCESS_KEYS']);
  const accessKeys =
    envKeys.length > 0 ? envKeys : (file?.accessKeys ?? []);

  return { port, host, network, accessKeys, authTtl };
}

// -- Internal Helpers ---

/**
 * Check the network of server.json, which can hold any JSON value. Leaving it
 * out means automatic; anything else that is not a network name is an error,
 * so a mistake never widens the choice.
 */
function readFileNetwork(network: unknown): string | undefined {
  if (network === undefined) return undefined;
  if (typeof network !== 'string' || network.trim() === '') {
    throw new Error(
      `invalid "network" in ${SERVER_CONFIG_FILENAME}: expected a CAIP-2 network such as "eip155:8453", ` +
      `got ${JSON.stringify(network)}. Remove it to choose the network automatically`,
    );
  }
  return network;
}
