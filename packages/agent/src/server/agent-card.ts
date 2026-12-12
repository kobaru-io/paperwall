import type { AgentCard } from '@a2a-js/sdk';
import { VERSION } from '../version.js';

interface AgentCardOptions {
  readonly url: string;
  readonly networks: string[];
}

// `protocol` is not part of the SDK's AgentCard type, but published cards
// carry it and clients may rely on it.
export type PaperwallAgentCard = AgentCard & { readonly protocol: 'A2A' };

export function buildAgentCard(options: AgentCardOptions): PaperwallAgentCard {
  return {
    protocol: 'A2A',
    name: 'Paperwall Agent',
    description:
      'Fetches x402-paywalled web content with automatic cryptocurrency micropayments. Supports both HTTP 402 and Paperwall meta tag payment signals.',
    protocolVersion: '0.3.0',
    version: VERSION,
    url: `${options.url}/rpc`,
    defaultInputModes: ['application/json'],
    defaultOutputModes: ['application/json'],
    skills: [
      {
        id: 'fetch-content',
        name: 'Fetch Paywalled Content',
        description:
          'Fetch a URL and automatically handle payment if the content is paywalled. Returns the content along with a structured AP2 payment receipt.',
        tags: ['x402', 'payment', 'fetch', 'paywall', 'content'],
      },
    ],
    capabilities: {
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: true,
    },
  };
}
