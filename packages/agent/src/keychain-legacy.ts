import { log } from './logger.js';
import {
  NON_PERSISTENT_LINUX_STORE,
  isLinux,
  openEntry,
  present,
} from './keychain-entry.js';
import type { KeyringEntry, KeyringModule } from './keychain-entry.js';

/**
 * Recovery of wallet keys that earlier versions stored in the Linux kernel
 * keyring (keyutils), which is cleared on reboot. Nothing here ever writes
 * to the kernel keyring.
 */

// -- Constants ---

const SAVE_ADVICE = 'If it is not saved elsewhere, save it with: paperwall wallet migrate to-file';

// -- Internal Helpers ---

function warnKeyLeftInKernelKeyring(): void {
  log(`WARNING: the wallet key is stored in the Linux kernel keyring, which is cleared on reboot. ${SAVE_ADVICE}`);
}

function warnMoveFailed(): void {
  log(
    'WARNING: could not move the wallet key from the Linux kernel keyring to the Secret Service keyring. ' +
    `It stays in the kernel keyring, which is cleared on reboot. ${SAVE_ADVICE}`,
  );
}

function readBackOrNull(entry: KeyringEntry): string | null {
  try {
    return present(entry.getPassword());
  } catch {
    return null;
  }
}

/**
 * Check the copy just written to Secret Service. Returns the secret to use.
 * Only an unverified write of our own (read-back empty or failed) is rolled
 * back; a different value means another writer stored a key meanwhile, and
 * it is left alone together with the kernel copy.
 */
function verifyMove(
  keyring: KeyringModule,
  service: string,
  account: string,
  persistent: KeyringEntry,
  legacy: string,
): string {
  const readBack = readBackOrNull(persistent);
  if (readBack === legacy) {
    if (!deleteKernelKeyringCopy(keyring, service, account)) {
      log('Note: could not remove the old copy of the wallet key from the Linux kernel keyring.');
    }
    log('Moved the wallet key from the Linux kernel keyring, which is cleared on reboot, to the Secret Service keyring.');
    return legacy;
  }
  if (readBack !== null) {
    log('Note: the Secret Service keyring now holds another wallet key; the kernel keyring copy was left in place.');
    return readBack;
  }
  try {
    persistent.deletePassword();
  } catch {
    // Best effort: the kernel keyring copy is kept either way.
  }
  warnMoveFailed();
  return legacy;
}

// -- Public API ---

/** Read the Linux kernel keyring, treating any failure as absent. */
export function readKernelKeyring(keyring: KeyringModule, service: string, account: string): string | null {
  try {
    return present(openEntry(keyring, service, account, NON_PERSISTENT_LINUX_STORE).getPassword());
  } catch {
    return null;
  }
}

/** Delete the Linux kernel keyring copy. Returns true if one was removed; never throws. */
export function deleteKernelKeyringCopy(keyring: KeyringModule, service: string, account: string): boolean {
  try {
    return openEntry(keyring, service, account, NON_PERSISTENT_LINUX_STORE).deletePassword();
  } catch {
    return false;
  }
}

/**
 * After a secret was stored in Secret Service, drop a kernel keyring copy of
 * the same secret. A different secret there may be the only copy of another
 * key, so it is kept (Secret Service wins on read).
 */
export function dropKernelKeyringCopy(
  keyring: KeyringModule,
  service: string,
  account: string,
  stored: string,
): void {
  const copy = readKernelKeyring(keyring, service, account);
  if (copy === null) return;
  if (copy === stored) {
    deleteKernelKeyringCopy(keyring, service, account);
    return;
  }
  log('Note: the Linux kernel keyring still holds a different wallet key from an earlier version; it was left in place.');
}

/**
 * Secret Service could not be read: it may hold a newer key, so it is never
 * written. On Linux, a key left in the kernel keyring is returned with a
 * warning so a user without Secret Service can still save it elsewhere;
 * otherwise the read error is rethrown.
 */
export function recoverAfterFailedRead(
  keyring: KeyringModule,
  service: string,
  account: string,
  readError: Error,
): string {
  const legacy = isLinux() ? readKernelKeyring(keyring, service, account) : null;
  if (legacy === null) {
    throw readError;
  }
  warnKeyLeftInKernelKeyring();
  return legacy;
}

/**
 * Move a secret found in the Linux kernel keyring to Secret Service. Only
 * called after Secret Service confirmed it holds no entry. Returns the
 * secret to use: a Secret Service entry that appeared meanwhile wins.
 */
export function moveToSecretService(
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
    const current = present(persistent.getPassword());
    if (current !== null) return current;
    persistent.setPassword(legacy);
  } catch {
    warnMoveFailed();
    return legacy;
  }
  return verifyMove(keyring, service, account, persistent, legacy);
}
