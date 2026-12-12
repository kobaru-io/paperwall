import { log } from './logger.js';

// -- Types ---

export type LinuxStore = 'secret-service' | 'keyutils';

/** The part of the @napi-rs/keyring 2.x Entry contract used here. */
export interface KeyringEntry {
  setPassword(password: string): void;
  /** null when absent; throws when the store is locked or inaccessible. */
  getPassword(): string | null;
  /** false when absent; throws when the entry could not be deleted. */
  deletePassword(): boolean;
}

export interface KeyringModule {
  readonly Entry: new (
    service: string,
    account: string,
    options?: { readonly linux?: { readonly store?: LinuxStore } },
  ) => KeyringEntry;
}

// -- Constants ---

/**
 * On Linux, the keyring library falls back to the kernel keyring (keyutils)
 * when no Secret Service is running. The kernel keyring is cleared on reboot,
 * so a wallet key stored there is lost. Writes are pinned to Secret Service;
 * the kernel keyring is only read to recover keys stored there by earlier
 * versions. Other platforms ignore the store option.
 */
export const PERSISTENT_LINUX_STORE: LinuxStore = 'secret-service';
export const NON_PERSISTENT_LINUX_STORE: LinuxStore = 'keyutils';

// -- Internal Helpers ---

function storeLabel(store: LinuxStore): string {
  if (!isLinux()) return 'OS keychain';
  return store === PERSISTENT_LINUX_STORE ? 'Secret Service keyring' : 'Linux kernel keyring';
}

// -- Public API ---

export function isLinux(): boolean {
  return process.platform === 'linux';
}

/** A stored value, or null when absent. The empty string counts as absent. */
export function present(secret: string | null | undefined): string | null {
  return secret === null || secret === undefined || secret === '' ? null : secret;
}

/**
 * Open an entry. With a pinned store the library throws here when that
 * store is unavailable (e.g. the D-Bus session bus cannot be reached), so
 * always call this inside a try block.
 */
export function openEntry(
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
 * Delete an entry; never throws. Returns true only if something was removed.
 *
 * With `expected`, the entry is removed only when it holds exactly that
 * value: a different value may be the only copy of another key, so it is
 * kept with a stderr note (never the secret), and an entry that cannot be
 * read is kept too. Without `expected` the entry is removed whatever it
 * holds (used for the availability probe).
 */
export function deleteEntry(
  keyring: KeyringModule,
  service: string,
  account: string,
  store: LinuxStore,
  expected?: string,
): boolean {
  try {
    const entry = openEntry(keyring, service, account, store);
    if (expected !== undefined) {
      const current = present(entry.getPassword());
      if (current === null) return false;
      if (current !== expected) {
        log(`Note: the ${storeLabel(store)} holds a different wallet key; it was left in place.`);
        return false;
      }
    }
    return entry.deletePassword();
  } catch {
    return false;
  }
}
