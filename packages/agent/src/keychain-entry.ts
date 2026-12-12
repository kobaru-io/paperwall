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
