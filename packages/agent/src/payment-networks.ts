import { getAllNetworks, resolveRequiredNetwork } from './networks.js';
import { readNetworkPreference, describeInvalidNetworkPreference } from './network-preference.js';
import { orderNetworks } from './network-selector.js';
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

// -- Public API ---

/** Read which networks payments may use now. The preference can change while a server runs. */
export function readPaymentNetworks(): PaymentNetworks {
  let required: string | undefined;
  try {
    required = resolveRequiredNetwork();
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    const message = `PAPERWALL_NETWORK blocks every payment without --network (${reason}). `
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
