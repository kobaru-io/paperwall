// ── Held Spending ───────────────────────────────────────────────────
// A payment signed for a real network can be charged until it expires, whatever
// the facilitator answers. The budget of a refused one stays deducted until the
// chain shows that the authorization expired without being used.

import { getNetwork } from '../shared/constants.js';
import type { HeldSpending, SignedAuthorization } from '../shared/auto-pay-types.js';
import { closeHold, getRules } from './auto-pay-storage.js';

// ── Constants ───────────────────────────────────────────────────────

/** authorizationState(address,bytes32) of EIP-3009 */
const AUTHORIZATION_STATE_SELECTOR = '0xe94a0102';
const RPC_TIMEOUT_MS = 10_000;

/**
 * How long after the expiry the state is read. Some networks ignore the block
 * asked for, so a server that lags behind could still miss the last charges.
 */
const EXPIRY_MARGIN_SECONDS = 300;

// ── Public API ──────────────────────────────────────────────────────

/** Reads the EIP-3009 authorization of a signed payment, or undefined when it has none. */
export function readAuthorization(
  network: string,
  signed: { readonly payload?: unknown },
): SignedAuthorization | undefined {
  const { authorization } = (signed.payload ?? {}) as { authorization?: Record<string, unknown> };
  const { from, nonce, validBefore } = authorization ?? {};
  if (
    typeof from !== 'string' || !/^0x[0-9a-f]{40}$/i.test(from) ||
    typeof nonce !== 'string' || !/^0x[0-9a-f]{64}$/i.test(nonce) ||
    typeof validBefore !== 'string' || !/^\d+$/.test(validBefore)
  ) {
    return undefined;
  }
  return { network, from, nonce, validBefore: Number(validBefore) };
}

let running: Promise<void> | undefined;

/**
 * Asks the networks about the held payments that expired. The budget of the
 * unused ones is given back, and the others stay spent. A payment whose network
 * does not answer stays held until the next call.
 */
export function releaseExpiredHolds(): Promise<void> {
  running ??= checkExpiredHolds().finally(() => { running = undefined; });
  return running;
}

// ── Internal Helpers ────────────────────────────────────────────────

async function checkExpiredHolds(): Promise<void> {
  const { held = [] } = await getRules();
  const now = Date.now() / 1000;
  const expired = held.filter(({ authorization }) => isOver(authorization, now));
  const networks = [...new Set(expired.map(({ authorization }) => authorization.network))];

  await Promise.all(networks.map(async (network) => {
    try {
      await checkHoldsOnNetwork(network, expired.filter(({ authorization }) => authorization.network === network));
    } catch (err) {
      console.warn(`[paperwall] Could not check the held payments on ${network}:`, err);
    }
  }));
}

async function checkHoldsOnNetwork(network: string, holds: readonly HeldSpending[]): Promise<void> {
  // The clock of the reader may be wrong, so the one of the chain decides
  const block = await readLatestBlock(network);
  for (const { authorization } of holds) {
    if (!isOver(authorization, block.timestamp)) continue;
    const used = await wasUsed(authorization, block.number);
    await closeHold(authorization.nonce, { refund: !used });
  }
}

/** Whether the authorization expired long enough ago to read its final state. */
function isOver({ validBefore }: SignedAuthorization, now: number): boolean {
  return validBefore + EXPIRY_MARGIN_SECONDS <= now;
}

async function readLatestBlock(network: string): Promise<{ number: string; timestamp: number }> {
  const block = await callRpc(network, 'eth_getBlockByNumber', ['latest', false]);
  const { number, timestamp } = (block ?? {}) as Record<string, unknown>;
  if (!isHex(number) || !isHex(timestamp)) throw new Error('Unexpected block');
  return { number, timestamp: Number(timestamp) };
}

async function wasUsed({ network, from, nonce }: SignedAuthorization, block: string): Promise<boolean> {
  const data = AUTHORIZATION_STATE_SELECTOR + from.slice(2).toLowerCase().padStart(64, '0') + nonce.slice(2);
  const state = await callRpc(network, 'eth_call', [{ to: getNetwork(network).usdcAddress, data }, block]);
  // An empty answer is not a "no"
  if (typeof state !== 'string' || !/^0x[0-9a-f]{64}$/i.test(state)) throw new Error('Unexpected authorization state');
  return BigInt(state) !== 0n;
}

function isHex(value: unknown): value is string {
  return typeof value === 'string' && /^0x[0-9a-f]+$/i.test(value);
}

async function callRpc(network: string, method: string, params: readonly unknown[]): Promise<unknown> {
  const response = await fetch(getNetwork(network).rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`RPC status ${response.status}`);
  const { result, error } = (await response.json()) as { result?: unknown; error?: { message?: string } };
  if (error) throw new Error(`RPC error: ${error.message}`);
  return result;
}
