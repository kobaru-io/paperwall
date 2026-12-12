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

function noteDifferentKey(store: LinuxStore): void {
  const kernel = isLinux() && store === NON_PERSISTENT_LINUX_STORE;
  log(
    `Note: the ${storeLabel(store)} holds a different wallet key; it was left in place.` +
    (kernel ? ' It is cleared on reboot; if it holds funds, back it up first (for example with keyctl).' : ''),
  );
}

function noteLeftover(what: string, options: DeleteOptions): false {
  if (options.quiet === undefined) {
    log(`Note: ${what}; a copy of the key may remain there. Remove it after unlocking it.`);
  }
  return false;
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

export interface DeleteOptions {
  /**
   * Notes to skip: 'unreadable' skips the notes about an entry that cannot
   * be checked or removed (opportunistic cleanup); 'all' skips every note
   * (cleanup of an entry this process may never have written there).
   */
  readonly quiet?: 'unreadable' | 'all';
}

/**
 * Delete an entry only when it holds exactly `expected`; never throws.
 * Returns true only if something was removed.
 *
 * - A store that cannot be opened, an absent entry, or an empty `expected`
 *   removes nothing, silently.
 * - An entry holding a different value may be the only copy of another key:
 *   it is kept, with a stderr note.
 * - An entry that cannot be read, or whose deletion fails after a match, is
 *   left in place with a stderr note asking to remove it after unlocking the
 *   store.
 * - `options.quiet` skips these notes (see DeleteOptions).
 *
 * Notes name the store only, never the secret.
 */
export function deleteEntry(
  keyring: KeyringModule,
  service: string,
  account: string,
  store: LinuxStore,
  expected: string,
  options: DeleteOptions = {},
): boolean {
  if (expected === '') return false;
  let entry: KeyringEntry;
  try {
    entry = openEntry(keyring, service, account, store);
  } catch {
    return false;
  }
  let current: string | null;
  try {
    current = present(entry.getPassword());
  } catch {
    return noteLeftover(`could not check the ${storeLabel(store)}`, options);
  }
  if (current === null) return false;
  if (current !== expected) {
    if (options.quiet !== 'all') noteDifferentKey(store);
    return false;
  }
  try {
    return entry.deletePassword();
  } catch {
    return noteLeftover(`could not remove the key from the ${storeLabel(store)}`, options);
  }
}
