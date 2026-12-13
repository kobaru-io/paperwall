import { describe, it, expect } from 'vitest';
import { buildAgentCard, buildLegacyAgentCard } from '../agent-card.js';
import { VERSION } from '../../version.js';

const OPTIONS = {
  url: 'http://localhost:4000',
  networks: ['eip155:324705682'],
};

describe('buildAgentCard', () => {
  it('returns a v1.0 card with required fields', () => {
    const card = buildAgentCard(OPTIONS);

    expect(card.name).toBe('Paperwall Agent');
    expect(card.skills).toHaveLength(1);
    expect(card.skills[0]!.id).toBe('fetch-content');
    expect(card.capabilities?.streaming).toBe(false);
    expect(card.capabilities?.pushNotifications).toBe(false);
  });

  it('advertises the JSON-RPC endpoint at both v1.0 and v0.3', () => {
    const card = buildAgentCard(OPTIONS);

    expect(card.supportedInterfaces).toEqual([
      {
        url: 'http://localhost:4000/rpc',
        protocolBinding: 'JSONRPC',
        tenant: '',
        protocolVersion: '1.0',
      },
      {
        url: 'http://localhost:4000/rpc',
        protocolBinding: 'JSONRPC',
        tenant: '',
        protocolVersion: '0.3',
      },
    ]);
  });

  it('includes fetch-content skill with tags', () => {
    const card = buildAgentCard({
      ...OPTIONS,
      networks: ['eip155:324705682', 'eip155:1187947933'],
    });

    expect(card.skills[0]!.tags).toContain('x402');
    expect(card.skills[0]!.tags).toContain('payment');
    expect(card.skills[0]!.tags).toContain('fetch');
  });

  it('includes defaultInputModes and defaultOutputModes', () => {
    const card = buildAgentCard(OPTIONS);

    expect(card.defaultInputModes).toContain('application/json');
    expect(card.defaultOutputModes).toContain('application/json');
  });
});

describe('buildLegacyAgentCard', () => {
  it('keeps the published v0.3 card shape unchanged', () => {
    expect(buildLegacyAgentCard(OPTIONS)).toEqual({
      protocol: 'A2A',
      name: 'Paperwall Agent',
      description:
        'Fetches x402-paywalled web content with automatic cryptocurrency micropayments. Supports both HTTP 402 and Paperwall meta tag payment signals.',
      protocolVersion: '0.3.0',
      version: VERSION,
      url: 'http://localhost:4000/rpc',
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
    });
  });
});
