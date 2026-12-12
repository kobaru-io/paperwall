import {
  PERSISTENT_LINUX_STORE,
  deleteEntry,
  isLinux,
  openEntry,
  present,
} from './keychain-entry.js';
import type { DeleteOptions, KeyringEntry, KeyringModule } from './keychain-entry.js';
import {
  deleteKernelKeyringCopy,
  moveToSecretService,
  readKernelKeyring,
  recoverAfterFailedRead,
} from './keychain-legacy.js';

// -- Types ---

/**
 * Wrapper around the OS keychain.
 *
 * - `store` throws a KeychainAccessError when the secret cannot be written.
 * - `retrieve` returns null when no secret is stored (an empty string counts
 *   as absent). When the keychain cannot be read it throws, without writing
 *   anything: a KeychainUnavailableError when the store cannot even be
 *   opened (e.g. no D-Bus session bus on Linux), a KeychainAccessError when
 *   the store exists but refuses the read (locked, access denied). Callers
 *   never mistake a locked keychain for a missing key.
 * - `delete` removes an entry only when it holds exactly `expected` (on
 *   Linux both stores are checked) and returns true only when something was
 *   removed; it never throws. An entry holding a different key is kept with
 *   a stderr note. An entry that cannot be read, or whose deletion fails, is
 *   left in place with a stderr note asking to remove it after unlocking.
 *   Notes never include the secret; `options.quiet` skips them per store.
 */
export interface KeychainAdapter {
  store(service: string, account: string, secret: string, options?: KeychainStoreOptions): Promise<void>;
  retrieve(service: string, account: string): Promise<string | null>;
  delete(
    service: string,
    account: string,
    expected: string,
    options?: KeychainDeleteOptions,
  ): Promise<boolean>;
}

export interface KeychainStoreOptions {
  /** Skip stderr notes about other copies left in the kernel keyring (availability probe). */
  readonly quiet?: boolean;
}

export interface KeychainDeleteOptions {
  /**
   * Skip stderr notes for stores this call never wrote to: 'kernel-keyring'
   * for the Linux kernel keyring only (rollback of our own Secret Service
   * write), 'all' for every store (availability probe).
   */
  readonly quiet?: 'kernel-keyring' | 'all';
}

export interface KeychainAvailability {
  readonly available: boolean;
  readonly reason?: string;
}

// -- Error Types ---

export class KeychainError extends Error {
  override readonly name: string = 'KeychainError';

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
  }
}

export class KeychainUnavailableError extends KeychainError {
  override readonly name = 'KeychainUnavailableError' as const;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
  }
}

export class KeychainAccessError extends KeychainError {
  override readonly name = 'KeychainAccessError' as const;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
  }
}

// -- Constants ---

export const KEYCHAIN_SERVICE = 'paperwall';
export const KEYCHAIN_ACCOUNT = 'wallet-private-key';

// -- Internal Helpers ---

let cachedAdapter: KeychainAdapter | null | undefined;
let cachedAvailability: KeychainAvailability | undefined;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Read the persistent store, classifying failures. Never writes. */
function readPersistent(keyring: KeyringModule, service: string, account: string): string | null {
  let entry: KeyringEntry;
  try {
    entry = openEntry(keyring, service, account);
  } catch (error: unknown) {
    throw new KeychainUnavailableError(`Keychain store could not be opened: ${messageOf(error)}`, {
      cause: error,
    });
  }
  try {
    return present(entry.getPassword());
  } catch (error: unknown) {
    throw new KeychainAccessError('Failed to read secret from keychain', { cause: error });
  }
}

/**
 * Read a secret, falling back on Linux to the kernel keyring for keys stored
 * there by earlier versions.
 */
function retrieveSecret(keyring: KeyringModule, service: string, account: string): string | null {
  let secret: string | null;
  try {
    secret = readPersistent(keyring, service, account);
  } catch (error: unknown) {
    if (!(error instanceof KeychainError)) throw error;
    return recoverAfterFailedRead(keyring, service, account, error);
  }
  if (secret !== null) return secret;
  if (!isLinux()) return null;
  const legacy = readKernelKeyring(keyring, service, account);
  return legacy === null ? null : moveToSecretService(keyring, service, account, legacy);
}

function createAdapter(keyring: KeyringModule): KeychainAdapter {
  return {
    async store(
      service: string,
      account: string,
      secret: string,
      options: KeychainStoreOptions = {},
    ): Promise<void> {
      try {
        openEntry(keyring, service, account).setPassword(secret);
      } catch (error: unknown) {
        throw new KeychainAccessError('Failed to store secret in keychain', { cause: error });
      }
      if (isLinux()) {
        // Drop a kernel keyring copy of the same key. A different key there
        // may be the only copy of another key: it is kept (Secret Service
        // wins on read). Nothing is known to be there, so stay quiet if the
        // kernel keyring cannot be read.
        deleteKernelKeyringCopy(keyring, service, account, secret, {
          quiet: options.quiet === true ? 'all' : 'unreadable',
        });
      }
    },

    async retrieve(service: string, account: string): Promise<string | null> {
      return retrieveSecret(keyring, service, account);
    },

    async delete(
      service: string,
      account: string,
      expected: string,
      options: KeychainDeleteOptions = {},
    ): Promise<boolean> {
      const persistentOptions: DeleteOptions = options.quiet === 'all' ? { quiet: 'all' } : {};
      const kernelOptions: DeleteOptions = options.quiet === undefined ? {} : { quiet: 'all' };
      let deleted = deleteEntry(keyring, service, account, PERSISTENT_LINUX_STORE, expected, persistentOptions);
      if (isLinux() && deleteKernelKeyringCopy(keyring, service, account, expected, kernelOptions)) {
        deleted = true;
      }
      return deleted;
    },
  };
}

// -- Public API ---

/**
 * Dynamically load the @napi-rs/keyring module and return a KeychainAdapter
 * wrapping its Entry class. Returns null if the native addon is not installed.
 *
 * The result is cached after the first successful call.
 */
export async function loadKeychainAdapter(): Promise<KeychainAdapter | null> {
  if (cachedAdapter !== undefined) {
    return cachedAdapter;
  }

  try {
    const keyring = await import('@napi-rs/keyring') as KeyringModule;
    cachedAdapter = createAdapter(keyring);
  } catch {
    cachedAdapter = null;
  }
  return cachedAdapter;
}

/**
 * Reset the cached adapter (for testing).
 */
export function resetKeychainAdapterCache(): void {
  cachedAdapter = undefined;
}

/**
 * Cheap checks that never touch a keychain entry: whether the native addon
 * is installed and, on Linux, whether a D-Bus session bus is configured.
 * Safe to call when the keychain is locked (no unlock prompt).
 */
export async function checkKeychainPrerequisites(): Promise<KeychainAvailability> {
  const adapter = await loadKeychainAdapter();
  if (adapter === null) {
    return { available: false, reason: 'Native keychain addon not installed' };
  }
  if (isLinux() && !process.env['DBUS_SESSION_BUS_ADDRESS']) {
    return {
      available: false,
      reason: 'D-Bus session bus not available (required for Secret Service on Linux)',
    };
  }
  return { available: true };
}

/**
 * Detect whether the OS keychain is available and can store new keys.
 *
 * Runs checkKeychainPrerequisites(), then probes the keychain with a test
 * store + delete. On Linux the probe is pinned to Secret Service, so a
 * machine that only has the kernel keyring (cleared on reboot) is reported
 * as unavailable. The probe writes, which may open an unlock prompt: do not
 * use it to explain a failed read.
 *
 * The result is memoized after the first call.
 */
export async function detectKeychainAvailability(): Promise<KeychainAvailability> {
  if (cachedAvailability !== undefined) {
    return cachedAvailability;
  }

  const prerequisites = await checkKeychainPrerequisites();
  const adapter = await loadKeychainAdapter();
  if (!prerequisites.available || adapter === null) {
    cachedAvailability = prerequisites;
    return cachedAvailability;
  }

  // Probe: store + delete a test entry
  const probeService = 'paperwall-probe';
  const probeAccount = 'availability-test';
  const probeValue = 'probe';
  try {
    // Quiet: nothing worth reporting can be left by the probe.
    await adapter.store(probeService, probeAccount, probeValue, { quiet: true });
    await adapter.delete(probeService, probeAccount, probeValue, { quiet: 'all' });
  } catch (error: unknown) {
    cachedAvailability = {
      available: false,
      reason: `Keychain probe failed: ${messageOf(error)}`,
    };
    return cachedAvailability;
  }

  cachedAvailability = { available: true };
  return cachedAvailability;
}

/**
 * Reset the cached availability result (for testing).
 */
export function resetKeychainAvailabilityCache(): void {
  cachedAvailability = undefined;
}
