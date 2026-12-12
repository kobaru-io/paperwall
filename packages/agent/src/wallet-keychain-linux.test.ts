import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { privateKeyToAccount } from 'viem/accounts';
import { clearKeyCache, importWallet, migrateToFile, migrateToKeychain } from './wallet.js';
import type { WalletFile } from './wallet.js';
import { readJsonFile, writeJsonFile } from './storage.js';
import * as keychainMod from './keychain.js';
import { KEY, fakeKeyring, pinPlatform, stderrOutput } from './__tests__/helpers/fake-keyring.js';
import type { FakeKeyring } from './__tests__/helpers/fake-keyring.js';

vi.mock('./keychain.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('./keychain.js')>();
  return {
    ...original,
    detectKeychainAvailability: vi.fn(),
    loadKeychainAdapter: vi.fn(),
  };
});

// -- Test Helpers ---

const KEY_A = 'a'.repeat(64);
const KEY_B = 'b'.repeat(64);

function addressOf(rawKey: string): string {
  return privateKeyToAccount(`0x${rawKey}`).address;
}

function writeKeychainWallet(address: string): void {
  writeJsonFile('wallet.json', {
    address,
    encryptedKey: '',
    keySalt: '',
    keyIv: '',
    networkId: 'eip155:324705682',
    keyStorage: 'keychain',
  } satisfies WalletFile);
}

/** Serve the real adapter, backed by a fake @napi-rs/keyring, to wallet.ts. */
async function useRealAdapter(fake: FakeKeyring): Promise<void> {
  vi.doMock('@napi-rs/keyring', () => fake.module);
  const actual = await vi.importActual<typeof import('./keychain.js')>('./keychain.js');
  actual.resetKeychainAdapterCache();
  vi.mocked(keychainMod.loadKeychainAdapter).mockResolvedValue(await actual.loadKeychainAdapter());
}

// -- Wallet migrations through the real adapter on Linux ---

describe('wallet migrations with the real keychain adapter on Linux', () => {
  let tmpDir: string;
  let restorePlatform: () => void;

  beforeEach(() => {
    clearKeyCache();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paperwall-wallet-keychain-linux-test-'));
    vi.stubEnv('HOME', tmpDir);
    vi.stubEnv('PAPERWALL_PRIVATE_KEY', undefined);
    vi.mocked(keychainMod.detectKeychainAvailability).mockReset();
    vi.mocked(keychainMod.loadKeychainAdapter).mockReset();
    restorePlatform = pinPlatform('linux');
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    restorePlatform();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('migrate to-file keeps a different key left in the kernel keyring', async () => {
    writeKeychainWallet(addressOf(KEY_A));
    const fake = fakeKeyring({ secretService: true });
    fake.stores['secret-service'].set(KEY, KEY_A);
    fake.stores.keyutils.set(KEY, KEY_B);
    await useRealAdapter(fake);

    await expect(migrateToFile()).resolves.toMatchObject({ to: 'file' });

    expect(fake.stores['secret-service'].has(KEY)).toBe(false);
    expect(fake.stores.keyutils.get(KEY)).toBe(KEY_B);
    expect(fake.calls).not.toContain('delete:keyutils');
    expect(stderrOutput()).toContain('cleared on reboot; if it holds funds, back it up first');
    expect(stderrOutput()).not.toContain(KEY_B);
  });

  it('migrate to-file says a copy may remain in a Secret Service it cannot read', async () => {
    // Secret Service is locked: the key comes from the kernel keyring fallback.
    writeKeychainWallet(addressOf(KEY_A));
    const fake = fakeKeyring({ secretService: true, lockedSecretService: true });
    fake.stores['secret-service'].set(KEY, KEY_A);
    fake.stores.keyutils.set(KEY, KEY_A);
    await useRealAdapter(fake);

    await expect(migrateToFile()).resolves.toMatchObject({ to: 'file' });

    expect(readJsonFile<WalletFile>('wallet.json')?.keyStorage).toBe('file');
    expect(fake.stores['secret-service'].get(KEY)).toBe(KEY_A);
    expect(fake.stores.keyutils.has(KEY)).toBe(false);
    const output = stderrOutput();
    expect(output).toContain('could not check the Secret Service keyring; a copy of the key may remain there');
    expect(output).toContain('Remove it after unlocking it.');
    expect(output).not.toContain(KEY_A);
  });

  it('rollback after an unreadable verify prints only the Secret Service note', async () => {
    await importWallet(`0x${KEY_A}`);
    clearKeyCache();
    vi.mocked(keychainMod.detectKeychainAvailability).mockResolvedValue({ available: true });
    const fake = fakeKeyring({
      secretService: true,
      kernelReadFails: true,
      beforeSecretServiceRead: () => { throw new Error('Unlock prompt dismissed'); },
    });
    await useRealAdapter(fake);

    await expect(migrateToKeychain()).rejects.toThrow('could not read the stored key back');

    const output = stderrOutput();
    expect(output).toContain('could not check the Secret Service keyring');
    expect(output).not.toContain('Linux kernel keyring');
    expect(output).not.toContain(KEY_A);
    expect(readJsonFile<WalletFile>('wallet.json')?.keyStorage).toBeUndefined();
  });

  it('cleanup after a failed verify keeps a value another writer stored before the verify read', async () => {
    await importWallet(`0x${KEY_A}`);
    clearKeyCache();
    vi.mocked(keychainMod.detectKeychainAvailability).mockResolvedValue({ available: true });
    const fake = fakeKeyring({
      secretService: true,
      beforeSecretServiceRead: (count, store) => {
        if (count === 1) store.set(KEY, KEY_B);
      },
    });
    await useRealAdapter(fake);

    await expect(migrateToKeychain()).rejects.toThrow('stored key does not match original');

    expect(fake.stores['secret-service'].get(KEY)).toBe(KEY_B);
    expect(fake.calls).not.toContain('delete:secret-service');
    expect(readJsonFile<WalletFile>('wallet.json')?.keyStorage).toBeUndefined();
  });
});
