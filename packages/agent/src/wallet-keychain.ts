import { privateKeyToAccount } from 'viem/accounts';
import {
  KEYCHAIN_ACCOUNT,
  KEYCHAIN_SERVICE,
  KeychainAccessError,
  KeychainError,
  KeychainUnavailableError,
  checkKeychainPrerequisites,
  loadKeychainAdapter,
} from './keychain.js';
import type { KeychainAdapter } from './keychain.js';
import { present } from './keychain-entry.js';
import type { WalletFile } from './wallet.js';

// -- Types ---

export interface KeychainReadMessages {
  /** Message for a keychain that cannot be opened, given the reason. */
  readonly unavailable: (reason: string) => string;
  /** Message for a readable keychain that holds no key. */
  readonly missing: string;
}

export interface KeychainKey {
  readonly adapter: KeychainAdapter;
  readonly rawKey: string;
}

// -- Constants ---

export const KEYCHAIN_LOCKED_MESSAGE = 'OS keychain is locked or inaccessible. Unlock it and retry.';

const MISMATCH_ADVICE =
  'Nothing was used or migrated. If the OS keychain is locked, unlock it and retry. ' +
  'If you have the private key of this wallet, re-import it with: ' +
  'paperwall wallet import --key 0x... --keychain --force ' +
  '(this overwrites the key now in the OS keychain: back it up first if it holds funds).';

// -- Internal Helpers ---

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function deriveAddress(rawKey: string): string | undefined {
  try {
    return privateKeyToAccount(`0x${rawKey}`).address;
  } catch {
    return undefined;
  }
}

/**
 * Explain a failed keychain read without probing the keychain: the probe
 * writes, which would open a second unlock prompt on a locked keychain.
 */
async function describeReadFailure(error: unknown, messages: KeychainReadMessages): Promise<KeychainError> {
  if (error instanceof KeychainAccessError) {
    return new KeychainAccessError(KEYCHAIN_LOCKED_MESSAGE, { cause: error });
  }
  const prerequisites = await checkKeychainPrerequisites();
  const reason = prerequisites.available
    ? messageOf(error)
    : prerequisites.reason ?? 'unknown reason';
  return new KeychainUnavailableError(messages.unavailable(reason), { cause: error });
}

// -- Public API ---

/**
 * Check that a key read from the OS keychain belongs to the configured
 * wallet. Errors never include key material.
 */
export function assertKeychainKeyMatchesWallet(rawKey: string, wallet: WalletFile): void {
  const expected: unknown = wallet.address;
  if (typeof expected !== 'string' || expected === '') {
    throw new KeychainError(
      'wallet.json has no valid address, so the key in the OS keychain cannot be checked. ' +
      'Restore wallet.json from a backup before using this wallet.',
    );
  }
  const derived = deriveAddress(rawKey);
  if (derived === undefined) {
    throw new KeychainError(
      `The key in the OS keychain is not a valid private key and does not belong to the configured wallet (${expected}). ${MISMATCH_ADVICE}`,
    );
  }
  if (derived.toLowerCase() !== expected.toLowerCase()) {
    throw new KeychainError(
      `The key in the OS keychain belongs to ${derived}, so it does not belong to the configured wallet (${expected}). ${MISMATCH_ADVICE}`,
    );
  }
}

/**
 * Read the wallet key from the OS keychain without requiring a writable
 * keychain: a key left in a store that can no longer be written to (the
 * Linux kernel keyring) must stay readable so it can be migrated. Nothing
 * on this path probes or writes to the keychain.
 *
 * Throws an actionable error when the keychain cannot be opened, is locked,
 * holds no key, or holds a key that does not belong to the configured wallet.
 */
export async function readKeychainKey(
  wallet: WalletFile,
  messages: KeychainReadMessages,
): Promise<KeychainKey> {
  const adapter = await loadKeychainAdapter();
  if (!adapter) {
    const prerequisites = await checkKeychainPrerequisites();
    throw new KeychainUnavailableError(
      messages.unavailable(prerequisites.reason ?? 'Keychain adapter failed to load'),
    );
  }

  let rawKey: string | null;
  try {
    rawKey = present(await adapter.retrieve(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT));
  } catch (error: unknown) {
    throw await describeReadFailure(error, messages);
  }
  if (rawKey === null) {
    throw new KeychainError(messages.missing);
  }

  assertKeychainKeyMatchesWallet(rawKey, wallet);
  return { adapter, rawKey };
}
