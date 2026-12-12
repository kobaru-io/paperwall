import { A2A_PROTOCOL_VERSION } from '@a2a-js/sdk';
import type { AgentCard } from '@a2a-js/sdk';
import { duplicateInterfacesForLegacy } from '@a2a-js/sdk/compat/v0_3';
import { VERSION } from '../version.js';

// -- Types ---

interface AgentCardOptions {
  readonly url: string;
  readonly networks: string[];
}

/**
 * Agent card in the A2A v0.3 wire shape, as published before the SDK moved
 * to protocol v1.0. Served verbatim to v0.3 clients (no `A2A-Version`
 * header) so the discovery contract stays byte-for-byte stable. `protocol`
 * is not part of any A2A spec, but published cards carry it and clients
 * may rely on it.
 */
export interface PaperwallLegacyAgentCard {
  readonly protocol: 'A2A';
  readonly name: string;
  readonly description: string;
  readonly protocolVersion: '0.3.0';
  readonly version: string;
  readonly url: string;
  readonly defaultInputModes: readonly string[];
  readonly defaultOutputModes: readonly string[];
  readonly skills: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly tags: readonly string[];
  }>;
  readonly capabilities: {
    readonly streaming: boolean;
    readonly pushNotifications: boolean;
    readonly stateTransitionHistory: boolean;
  };
}

// -- Constants ---

const NAME = 'Paperwall Agent';
const DESCRIPTION =
  'Fetches x402-paywalled web content with automatic cryptocurrency micropayments. Supports both HTTP 402 and Paperwall meta tag payment signals.';
const IO_MODES = ['application/json'];
const SKILL = {
  id: 'fetch-content',
  name: 'Fetch Paywalled Content',
  description:
    'Fetch a URL and automatically handle payment if the content is paywalled. Returns the content along with a structured AP2 payment receipt.',
  tags: ['x402', 'payment', 'fetch', 'paywall', 'content'],
} as const;

// -- Public API ---

/**
 * A2A v1.0 agent card. The JSON-RPC endpoint is advertised at both v1.0 and
 * v0.3: the SDK only routes v0.3 requests to an interface the card declares
 * at v0.3, so dropping the duplicate would reject every existing client.
 */
export function buildAgentCard(options: AgentCardOptions): AgentCard {
  return {
    name: NAME,
    description: DESCRIPTION,
    supportedInterfaces: duplicateInterfacesForLegacy(
      [
        {
          url: `${options.url}/rpc`,
          protocolBinding: 'JSONRPC',
          tenant: '',
          protocolVersion: A2A_PROTOCOL_VERSION,
        },
      ],
      ['JSONRPC'],
    ),
    provider: undefined,
    version: VERSION,
    capabilities: {
      streaming: false,
      pushNotifications: false,
      extensions: [],
    },
    securitySchemes: {},
    securityRequirements: [],
    defaultInputModes: [...IO_MODES],
    defaultOutputModes: [...IO_MODES],
    skills: [
      {
        ...SKILL,
        tags: [...SKILL.tags],
        examples: [],
        inputModes: [],
        outputModes: [],
        securityRequirements: [],
      },
    ],
    signatures: [],
  };
}

export function buildLegacyAgentCard(
  options: AgentCardOptions,
): PaperwallLegacyAgentCard {
  return {
    protocol: 'A2A',
    name: NAME,
    description: DESCRIPTION,
    protocolVersion: '0.3.0',
    version: VERSION,
    url: `${options.url}/rpc`,
    defaultInputModes: [...IO_MODES],
    defaultOutputModes: [...IO_MODES],
    skills: [{ ...SKILL, tags: [...SKILL.tags] }],
    capabilities: {
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: true,
    },
  };
}
