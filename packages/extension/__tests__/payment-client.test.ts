import { describe, it, expect, afterEach } from 'vitest';
import type { PaymentRequirements } from '@x402/core/types';
import {
  initializePaymentClient,
  createSignedPayload,
  clearPaymentClient,
} from '../src/background/payment-client.js';

// Runs the real x402 client (no mocks): other suites mock payment-client.js,
// so this is the only place that catches x402 rejecting our payment assets.

// Well-known Hardhat test key
const TEST_PRIVATE_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const SKALE_TESTNET = 'eip155:324705682';
const SKALE_TESTNET_USDC = '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD';

const RESOURCE = {
  url: 'https://example.com/premium',
  description: 'Premium article',
  mimeType: 'text/html',
};

function requirements(asset: string): PaymentRequirements {
  return {
    scheme: 'exact',
    network: SKALE_TESTNET,
    amount: '10000',
    asset,
    payTo: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
    maxTimeoutSeconds: 300,
    extra: { name: 'USDC', version: '2' },
  };
}

describe('payment-client', () => {
  afterEach(() => {
    clearPaymentClient();
  });

  it('signs a payment in SKALE USDC', async () => {
    initializePaymentClient(TEST_PRIVATE_KEY, SKALE_TESTNET);

    const payload = await createSignedPayload(RESOURCE, requirements(SKALE_TESTNET_USDC));

    expect(payload.accepted.asset).toBe(SKALE_TESTNET_USDC);
    expect(payload.payload).toHaveProperty('signature');
  });

  it('refuses a token that is not a known USDC contract', async () => {
    initializePaymentClient(TEST_PRIVATE_KEY, SKALE_TESTNET);

    await expect(
      createSignedPayload(RESOURCE, requirements('0x000000000000000000000000000000000000dEaD')),
    ).rejects.toThrow(/spendControls/);
  });
});
