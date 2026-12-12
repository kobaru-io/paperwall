import { describe, it, expect, afterEach } from 'vitest';
import type { PaymentRequirements } from '@x402/core/types';
import {
  initializePaymentClient,
  createSignedPayload,
  clearPaymentClient,
} from '../src/background/payment-client.js';

// Runs the real x402 client (no mocks): other suites mock it, so this is the
// only place that catches x402's spend controls rejecting our payments.

// Well-known Hardhat test key
const TEST_PRIVATE_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

const RESOURCE = {
  url: 'https://example.com/premium',
  description: 'Premium article',
  mimeType: 'text/html',
};

function requirements(network: string, asset: string, amount: string): PaymentRequirements {
  return {
    scheme: 'exact',
    network: network as `${string}:${string}`,
    amount,
    asset,
    payTo: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
    maxTimeoutSeconds: 300,
    extra: { name: 'USDC', version: '2' },
  };
}

describe('payment-client with the real x402 client', () => {
  afterEach(() => {
    clearPaymentClient();
  });

  it('signs a payment in SKALE USDC, which is not an x402 default asset', async () => {
    initializePaymentClient(TEST_PRIVATE_KEY);
    const accepted = requirements(
      'eip155:324705682',
      '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD',
      '10000',
    );

    const payload = await createSignedPayload(RESOURCE, accepted);

    expect(payload.accepted.asset).toBe(accepted.asset);
    expect(payload.payload).toHaveProperty('signature');
  });

  it('does not apply the x402 $1 cap to Base USDC: Paperwall limits decide', async () => {
    initializePaymentClient(TEST_PRIVATE_KEY);
    const accepted = requirements(
      'eip155:8453',
      '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
      '2000000',
    );

    const payload = await createSignedPayload(RESOURCE, accepted);

    expect(payload.accepted.amount).toBe('2000000');
  });

  it('refuses a token that is not a known USDC contract', async () => {
    initializePaymentClient(TEST_PRIVATE_KEY);

    await expect(
      createSignedPayload(
        RESOURCE,
        requirements('eip155:324705682', '0x000000000000000000000000000000000000dEaD', '10000'),
      ),
    ).rejects.toThrow(/spendControls/);
  });
});
