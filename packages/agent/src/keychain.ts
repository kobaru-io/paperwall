import { log } from './logger.js';

// -- Types ---

/**
 * Wrapper around the OS keychain.
 *
 * - `store` throws a KeychainAccessError when the secret cannot be written.
 * - `retrieve` returns null when no secret is stored (an empty string counts
 *   as absent) and throws a KeychainAccessError when the keychain cannot be
 *   read (locked, access denied, store unavailable), so callers never mistake
 *   a locked keychain for a missing key.
 * - `delete` returns true only when a secret was actually removed; it never
 *   throws.
 */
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

const SAVE_ADVICE = 'If it is not saved elsewhere, save it with: paperwall wallet migrate to-file';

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

/**
 * Open an entry. With a pinned store the library throws here when that
 * store is unavailable, so always call this inside a try block.
 */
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

/** Read an entry; null and the empty string both mean absent. Throws on failure. */
function readEntry(
  keyring: KeyringModule,
  service: string,
  account: string,
  store: LinuxStore = PERSISTENT_LINUX_STORE,
): string | null {
  const secret = openEntry(keyring, service, account, store).getPassword();
  return secret === null || secret === '' ? null : secret;
}

/** Read the Linux kernel keyring, treating any failure as absent. */
function readKernelKeyring(keyring: KeyringModule, service: string, account: string): string | null {
  try {
    return readEntry(keyring, service, account, NON_PERSISTENT_LINUX_STORE);
  } catch {
    return null;
  }
}

/** Delete the Linux kernel keyring copy. Returns true if one was removed; never throws. */
function deleteKernelKeyringCopy(keyring: KeyringModule, service: string, account: string): boolean {
  try {
    return openEntry(keyring, service, account, NON_PERSISTENT_LINUX_STORE).deletePassword();
  } catch {
    return false;
  }
}

function warnKeyLeftInKernelKeyring(): void {
  log(`WARNING: the wallet key is stored in the Linux kernel keyring, which is cleared on reboot. ${SAVE_ADVICE}`);
}

function warnMoveFailed(): void {
  log(
    'WARNING: could not move the wallet key from the Linux kernel keyring to the Secret Service keyring. ' +
    `It stays in the kernel keyring, which is cleared on reboot. ${SAVE_ADVICE}`,
  );
}

/**
 * Move a secret found in the Linux kernel keyring to Secret Service. Only
 * called after Secret Service confirmed it holds no entry. Returns the
 * secret to use: the Secret Service entry if one appeared meanwhile,
 * otherwise the legacy secret.
 */
function moveToSecretService(
  keyring: KeyringModule,
  service: string,
  account: string,
  legacy: string,
): string {
  let persistent: KeyringEntry;
  try {
    persistent = openEntry(keyring, service, account);
    // Re-read right before writing: never overwrite an entry that appeared
    // since the first read.
    const current = persistent.getPassword();
    if (current !== null && current !== '') {
      return current;
    }
    persistent.setPassword(legacy);
  } catch {
    warnMoveFailed();
    return legacy;
  }

  let readBack: string | null = null;
  try {
    readBack = persistent.getPassword();
  } catch {
    // Treated as a mismatch below.
  }
  if (readBack !== legacy) {
    try {
      persistent.deletePassword();
    } catch {
      // Best effort: the kernel keyring copy is kept either way.
    }
    warnMoveFailed();
    return legacy;
  }

  if (!deleteKernelKeyringCopy(keyring, service, account)) {
    log('Note: could not remove the old copy of the wallet key from the Linux kernel keyring.');
  }
  log('Moved the wallet key from the Linux kernel keyring, which is cleared on reboot, to the Secret Service keyring.');
  return legacy;
}

/**
 * Read a secret, falling back on Linux to the kernel keyring for keys stored
 * there by earlier versions.
 */
function retrieveSecret(keyring: KeyringModule, service: string, account: string): string | null {
  let secret: string | null = null;
  let readError: unknown;
  let readFailed = false;
  try {
    secret = readEntry(keyring, service, account);
  } catch (error: unknown) {
    readFailed = true;
    readError = error;
  }
  if (secret !== null) {
    return secret;
  }

  const accessError = (): KeychainAccessError =>
    new KeychainAccessError('Failed to read secret from keychain', { cause: readError });

  if (!isLinux()) {
    if (readFailed) throw accessError();
    return null;
  }

  const legacy = readKernelKeyring(keyring, service, account);
  if (legacy === null) {
    if (readFailed) throw accessError();
    return null;
  }

  if (readFailed) {
    // Secret Service could not be read (absent, locked, D-Bus error): it may
    // hold a newer key, so never write to it. Return the legacy key so a user
    // without Secret Service can still save it elsewhere.
    warnKeyLeftInKernelKeyring();
    return legacy;
  }

  return moveToSecretService(keyring, service, account, legacy);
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
        if (isLinux()) {
          // Drop a copy an earlier version left in the kernel keyring, so a
          // stale key can never sit next to the new one.
          deleteKernelKeyringCopy(keyring, service, account);
        }
      },

      async retrieve(service: string, account: string): Promise<string | null> {
        return retrieveSecret(keyring, service, account);
      },

      async delete(service: string, account: string): Promise<boolean> {
        let deleted = false;
        try {
          deleted = openEntry(keyring, service, account).deletePassword();
        } catch {
          // Store unavailable or access denied
        }
        if (isLinux() && deleteKernelKeyringCopy(keyring, service, account)) {
          deleted = true;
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

  if (isLinux() && !process.env['DBUS_SESSION_BUS_ADDRESS']) {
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
