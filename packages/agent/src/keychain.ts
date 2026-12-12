import { log } from './logger.js';

// -- Types ---

export interface KeychainAdapter {
  store(service: string, account: string, secret: string): Promise<void>;
  retrieve(service: string, account: string): Promise<string | null>;
  delete(service: string, account: string): Promise<boolean>;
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

type LinuxStore = 'secret-service' | 'keyutils';

interface KeyringEntry {
  setPassword(password: string): void;
  getPassword(): string | null;
  deletePassword(): boolean;
}

interface KeyringModule {
  readonly Entry: new (
    service: string,
    account: string,
    options?: { readonly linux?: { readonly store?: LinuxStore } },
  ) => KeyringEntry;
}

/**
 * On Linux, the keyring library falls back to the kernel keyring (keyutils)
 * when no Secret Service is running. The kernel keyring is cleared on reboot,
 * so a wallet key stored there is lost. Writes are pinned to Secret Service;
 * the kernel keyring is only read to recover keys stored there by earlier
 * versions. Other platforms ignore the store option.
 */
const PERSISTENT_LINUX_STORE: LinuxStore = 'secret-service';
const NON_PERSISTENT_LINUX_STORE: LinuxStore = 'keyutils';

function isLinux(): boolean {
  return process.platform === 'linux';
}

function openEntry(
  keyring: KeyringModule,
  service: string,
  account: string,
  store: LinuxStore = PERSISTENT_LINUX_STORE,
): KeyringEntry {
  return isLinux()
    ? new keyring.Entry(service, account, { linux: { store } })
    : new keyring.Entry(service, account);
}

/**
 * Read a secret left in the Linux kernel keyring by an earlier version and
 * move it to Secret Service when possible. Without Secret Service the secret
 * is still returned, with a warning, so the user can save it elsewhere.
 */
function recoverFromKernelKeyring(
  keyring: KeyringModule,
  service: string,
  account: string,
): string | null {
  let secret: string | null;
  try {
    secret = openEntry(keyring, service, account, NON_PERSISTENT_LINUX_STORE).getPassword();
  } catch {
    return null;
  }
  if (secret === null) {
    return null;
  }

  try {
    const persistent = openEntry(keyring, service, account);
    persistent.setPassword(secret);
    if (persistent.getPassword() === secret) {
      try {
        openEntry(keyring, service, account, NON_PERSISTENT_LINUX_STORE).deletePassword();
      } catch {
        // The copy in Secret Service is verified; a leftover is harmless.
      }
      log('Moved the wallet key from the Linux kernel keyring, which is cleared on reboot, to the Secret Service keyring.');
      return secret;
    }
  } catch {
    // No Secret Service: keep the secret where it is and warn below.
  }

  log(
    'WARNING: the wallet key is stored in the Linux kernel keyring, which is cleared on reboot. ' +
    'Save it now with: paperwall wallet migrate to-file',
  );
  return secret;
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

    const adapter: KeychainAdapter = {
      async store(service: string, account: string, secret: string): Promise<void> {
        try {
          openEntry(keyring, service, account).setPassword(secret);
        } catch (error: unknown) {
          throw new KeychainAccessError('Failed to store secret in keychain', {
            cause: error,
          });
        }
      },

      async retrieve(service: string, account: string): Promise<string | null> {
        let secret: string | null;
        try {
          secret = openEntry(keyring, service, account).getPassword();
        } catch {
          secret = null;
        }
        if (secret !== null || !isLinux()) {
          return secret;
        }
        return recoverFromKernelKeyring(keyring, service, account);
      },

      async delete(service: string, account: string): Promise<boolean> {
        let deleted = false;
        try {
          openEntry(keyring, service, account).deletePassword();
          deleted = true;
        } catch {
          // Store unavailable or access denied
        }
        if (isLinux()) {
          try {
            openEntry(keyring, service, account, NON_PERSISTENT_LINUX_STORE).deletePassword();
            deleted = true;
          } catch {
            // Kernel keyring unavailable
          }
        }
        return deleted;
      },
    };

    cachedAdapter = adapter;
    return adapter;
  } catch {
    cachedAdapter = null;
    return null;
  }
}

/**
 * Reset the cached adapter (for testing).
 */
export function resetKeychainAdapterCache(): void {
  cachedAdapter = undefined;
}

/**
 * Detect whether the OS keychain is available and functional.
 *
 * Checks:
 * 1. Whether the native addon is installed
 * 2. On Linux, whether D-Bus session bus is available
 * 3. Probes the keychain with a test store + delete. On Linux the probe is
 *    pinned to Secret Service, so a machine that only has the kernel keyring
 *    (cleared on reboot) is reported as unavailable.
 *
 * The result is memoized after the first call.
 */
export async function detectKeychainAvailability(): Promise<KeychainAvailability> {
  if (cachedAvailability !== undefined) {
    return cachedAvailability;
  }

  const adapter = await loadKeychainAdapter();

  if (adapter === null) {
    cachedAvailability = {
      available: false,
      reason: 'Native keychain addon not installed',
    };
    return cachedAvailability;
  }

  if (process.platform === 'linux' && !process.env['DBUS_SESSION_BUS_ADDRESS']) {
    cachedAvailability = {
      available: false,
      reason: 'D-Bus session bus not available (required for Secret Service on Linux)',
    };
    return cachedAvailability;
  }

  // Probe: store + delete a test entry
  const probeService = 'paperwall-probe';
  const probeAccount = 'availability-test';
  try {
    await adapter.store(probeService, probeAccount, 'probe');
    await adapter.delete(probeService, probeAccount);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    cachedAvailability = {
      available: false,
      reason: `Keychain probe failed: ${message}`,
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
