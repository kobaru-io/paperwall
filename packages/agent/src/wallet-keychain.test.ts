import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { privateKeyToAccount } from 'viem/accounts';
import {
  clearKeyCache,
  importWallet,
  migrateToFile,
  migrateToKeychain,
  resolvePrivateKey,
} from './wallet.js';
import type { WalletFile } from './wallet.js';
import { assertKeychainKeyMatchesWallet } from './wallet-keychain.js';
import { readJsonFile, writeJsonFile } from './storage.js';
import * as keychainMod from './keychain.js';
import { KEY, fakeKeyring, pinPlatform } from './__tests__/helpers/fake-keyring.js';
import type { FakeKeyring } from './__tests__/helpers/fake-keyring.js';

vi.mock('./keychain.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('./keychain.js')>();
  return {
    ...original,
    detectKeychainAvailability: vi.fn(),
    loadKeychainAdapter: vi.fn(),
    checkKeychainPrerequisites: vi.fn(),
  };
});

// -- Test Helpers ---

const KEY_A = 'a'.repeat(64);
const KEY_B = 'b'.repeat(64);

function addressOf(rawKey: string): string {
  return privateKeyToAccount(`0x${rawKey}`).address;
}

function writeKeychainWallet(address: string): WalletFile {
  const wallet: WalletFile = {
    address,
    encryptedKey: '',
    keySalt: '',
    keyIv: '',
    networkId: 'eip155:324705682',
    keyStorage: 'keychain',
  };
  writeJsonFile('wallet.json', wallet);
  return wallet;
}

function fakeAdapter(retrieve: () => Promise<string | null>) {
  return {
    store: vi.fn().mockResolvedValue(undefined),
    retrieve: vi.fn(retrieve),
    delete: vi.fn().mockResolvedValue(true),
  };
}

function lockedError(): keychainMod.KeychainAccessError {
  return new keychainMod.KeychainAccessError('Failed to read secret from keychain');
}

/** Serve the real adapter, backed by a fake @napi-rs/keyring, to wallet.ts. */
async function useRealAdapter(fake: FakeKeyring): Promise<void> {
  vi.doMock('@napi-rs/keyring', () => fake.module);
  const actual = await vi.importActual<typeof import('./keychain.js')>('./keychain.js');
  actual.resetKeychainAdapterCache();
  vi.mocked(keychainMod.loadKeychainAdapter).mockResolvedValue(await actual.loadKeychainAdapter());
}

async function rejectionOf(promise: Promise<unknown>): Promise<Error> {
  return promise.then(
    () => { throw new Error('expected rejection'); },
    (err: unknown) => err as Error,
  );
}

// -- Tests ---

describe('wallet keychain reads', () => {
  let tmpDir: string;

  beforeEach(() => {
    clearKeyCache();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paperwall-wallet-keychain-test-'));
    vi.stubEnv('HOME', tmpDir);
    vi.stubEnv('PAPERWALL_PRIVATE_KEY', undefined);
    vi.mocked(keychainMod.detectKeychainAvailability).mockReset()
      .mockResolvedValue({ available: false, reason: 'Keychain probe failed: locked' });
    vi.mocked(keychainMod.loadKeychainAdapter).mockReset();
    vi.mocked(keychainMod.checkKeychainPrerequisites).mockReset().mockResolvedValue({ available: true });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('resolvePrivateKey', () => {
    it('accepts a lowercase wallet address', async () => {
      writeKeychainWallet(addressOf(KEY_A).toLowerCase());
      vi.mocked(keychainMod.loadKeychainAdapter).mockResolvedValue(fakeAdapter(async () => KEY_A));

      await expect(resolvePrivateKey()).resolves.toBe(`0x${KEY_A}`);
    });

    it('refuses a key that belongs to another wallet, without key material', async () => {
      writeKeychainWallet(addressOf(KEY_B));
      const adapter = fakeAdapter(async () => KEY_A);
      vi.mocked(keychainMod.loadKeychainAdapter).mockResolvedValue(adapter);

      const error = await rejectionOf(resolvePrivateKey());

      expect(error.message).toContain(`belongs to ${addressOf(KEY_A)}`);
      expect(error.message).toContain(`does not belong to the configured wallet (${addressOf(KEY_B)})`);
      expect(error.message).toContain('If the OS keychain is locked, unlock it and retry');
      expect(error.message).toContain('back it up first');
      expect(error.message).not.toContain(KEY_A);
      expect(error.message).not.toContain('No wallet');
      expect(adapter.store).not.toHaveBeenCalled();
      expect(adapter.delete).not.toHaveBeenCalled();
    });

    it('refuses a malformed stored secret, without key material', async () => {
      const malformed = 'zz'.repeat(32);
      writeKeychainWallet(addressOf(KEY_A));
      vi.mocked(keychainMod.loadKeychainAdapter).mockResolvedValue(fakeAdapter(async () => malformed));

      const error = await rejectionOf(resolvePrivateKey());

      expect(error.message).toContain('not a valid private key');
      expect(error.message).toContain('does not belong to the configured wallet');
      expect(error.message).not.toContain(malformed);
    });

    it('reports a locked keychain without probing it, even when a probe would fail', async () => {
      writeKeychainWallet(addressOf(KEY_A));
      const cause = lockedError();
      const adapter = fakeAdapter(async () => { throw cause; });
      vi.mocked(keychainMod.loadKeychainAdapter).mockResolvedValue(adapter);

      const error = await rejectionOf(resolvePrivateKey());

      expect(error).toBeInstanceOf(keychainMod.KeychainAccessError);
      expect(error.message).toBe('OS keychain is locked or inaccessible. Unlock it and retry.');
      expect(error.cause).toBe(cause);
      expect(keychainMod.detectKeychainAvailability).not.toHaveBeenCalled();
      expect(adapter.store).not.toHaveBeenCalled();
      expect(adapter.delete).not.toHaveBeenCalled();
    });

    it('reports a keychain that cannot be opened with the D-Bus reason', async () => {
      writeKeychainWallet(addressOf(KEY_A));
      const cause = new keychainMod.KeychainUnavailableError('Keychain store could not be opened: DBus error');
      vi.mocked(keychainMod.loadKeychainAdapter).mockResolvedValue(fakeAdapter(async () => { throw cause; }));
      vi.mocked(keychainMod.checkKeychainPrerequisites).mockResolvedValue({
        available: false,
        reason: 'D-Bus session bus not available (required for Secret Service on Linux)',
      });

      const error = await rejectionOf(resolvePrivateKey());

      expect(error).toBeInstanceOf(keychainMod.KeychainUnavailableError);
      expect(error.message).toContain('keychain is unavailable: D-Bus session bus not available');
      expect(error.message).toContain('paperwall wallet migrate to-file');
      expect(error.cause).toBe(cause);
      expect(keychainMod.detectKeychainAvailability).not.toHaveBeenCalled();
    });

    it('falls back to the open error as the reason when the prerequisites look fine', async () => {
      writeKeychainWallet(addressOf(KEY_A));
      const cause = new keychainMod.KeychainUnavailableError('Keychain store could not be opened: no daemon');
      vi.mocked(keychainMod.loadKeychainAdapter).mockResolvedValue(fakeAdapter(async () => { throw cause; }));

      await expect(resolvePrivateKey()).rejects.toThrow(
        'keychain is unavailable: Keychain store could not be opened: no daemon',
      );
    });
  });

  describe('migrateToFile', () => {
    it('refuses a key that belongs to another wallet and changes nothing', async () => {
      const wallet = writeKeychainWallet(addressOf(KEY_B));
      const adapter = fakeAdapter(async () => KEY_A);
      vi.mocked(keychainMod.loadKeychainAdapter).mockResolvedValue(adapter);

      const error = await rejectionOf(migrateToFile());

      expect(error.message).toContain('does not belong to the configured wallet');
      expect(error.message).not.toContain(KEY_A);
      expect(adapter.delete).not.toHaveBeenCalled();
      expect(adapter.store).not.toHaveBeenCalled();
      expect(readJsonFile<WalletFile>('wallet.json')).toEqual(wallet);
    });

    it('reports a locked keychain and leaves the wallet untouched', async () => {
      const wallet = writeKeychainWallet(addressOf(KEY_A));
      const cause = lockedError();
      const adapter = fakeAdapter(async () => { throw cause; });
      vi.mocked(keychainMod.loadKeychainAdapter).mockResolvedValue(adapter);

      const error = await rejectionOf(migrateToFile());

      expect(error.message).toBe('OS keychain is locked or inaccessible. Unlock it and retry.');
      expect(error.cause).toBe(cause);
      expect(keychainMod.detectKeychainAvailability).not.toHaveBeenCalled();
      expect(adapter.delete).not.toHaveBeenCalled();
      expect(readJsonFile<WalletFile>('wallet.json')).toEqual(wallet);
    });

    it('explains why when the native addon is missing', async () => {
      writeKeychainWallet(addressOf(KEY_A));
      vi.mocked(keychainMod.loadKeychainAdapter).mockResolvedValue(null);
      vi.mocked(keychainMod.checkKeychainPrerequisites).mockResolvedValue({
        available: false,
        reason: 'Native keychain addon not installed',
      });

      await expect(migrateToFile()).rejects.toThrow(
        'OS keychain is not available: Native keychain addon not installed. Cannot retrieve key for migration.',
      );
      expect(keychainMod.detectKeychainAvailability).not.toHaveBeenCalled();
    });
  });

  describe('migrateToKeychain', () => {
    it('cleans up and keeps the file when the verification read fails', async () => {
      await importWallet(`0x${KEY_B}`);
      clearKeyCache();
      const before = readJsonFile<WalletFile>('wallet.json');
      vi.mocked(keychainMod.detectKeychainAvailability).mockResolvedValue({ available: true });
      const adapter = fakeAdapter(async () => { throw lockedError(); });
      vi.mocked(keychainMod.loadKeychainAdapter).mockResolvedValue(adapter);

      await expect(migrateToKeychain()).rejects.toThrow(
        'Keychain verification failed: could not read the stored key back',
      );
      expect(adapter.delete).toHaveBeenCalledWith('paperwall', 'wallet-private-key', KEY_B);
      expect(readJsonFile<WalletFile>('wallet.json')).toEqual(before);
      clearKeyCache();
      await expect(resolvePrivateKey()).resolves.toBe(`0x${KEY_B}`);
    });
  });

  describe('with the real adapter on Linux', () => {
    let restorePlatform: () => void;

    beforeEach(() => {
      restorePlatform = pinPlatform('linux');
      vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    });

    afterEach(() => {
      restorePlatform();
      vi.restoreAllMocks();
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

  describe('assertKeychainKeyMatchesWallet', () => {
    it('explains a wallet.json without an address instead of failing with a TypeError', () => {
      const wallet = { networkId: 'eip155:324705682' } as unknown as WalletFile;

      expect(() => assertKeychainKeyMatchesWallet(KEY_A, wallet)).toThrow('wallet.json has no valid address');
    });
  });
});
