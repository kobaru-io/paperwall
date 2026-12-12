import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  KEY,
  fakeKeyring,
  loadKeychainWith,
  pinPlatform,
  stderrOutput,
} from './__tests__/helpers/fake-keyring.js';

// -- Linux store pinning: store, delete, availability ---

describe('Linux keychain store pinning', () => {
  let restorePlatform: () => void;

  beforeEach(() => {
    vi.resetModules();
    restorePlatform = pinPlatform('linux');
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    restorePlatform();
    vi.restoreAllMocks();
  });

  describe('store', () => {
    it('stores in Secret Service', async () => {
      const fake = fakeKeyring({ secretService: true });
      const { adapter } = await loadKeychainWith(fake);

      await adapter.store('paperwall', 'wallet-private-key', 'secret');

      expect(fake.stores['secret-service'].get(KEY)).toBe('secret');
      expect(fake.stores.keyutils.size).toBe(0);
      expect(fake.constructed[0]).toBe('secret-service');
    });

    it('removes a kernel keyring copy of the same key', async () => {
      const fake = fakeKeyring({ secretService: true });
      fake.stores.keyutils.set(KEY, 'same');
      const { adapter } = await loadKeychainWith(fake);

      await adapter.store('paperwall', 'wallet-private-key', 'same');

      expect(fake.stores['secret-service'].get(KEY)).toBe('same');
      expect(fake.stores.keyutils.has(KEY)).toBe(false);
    });

    it('keeps a different key in the kernel keyring and says so without the secret', async () => {
      const fake = fakeKeyring({ secretService: true });
      fake.stores.keyutils.set(KEY, 'other-funded-key');
      const { adapter } = await loadKeychainWith(fake);

      await adapter.store('paperwall', 'wallet-private-key', 'fresh');

      expect(fake.stores['secret-service'].get(KEY)).toBe('fresh');
      expect(fake.stores.keyutils.get(KEY)).toBe('other-funded-key');
      expect(fake.calls).not.toContain('delete:keyutils');
      expect(stderrOutput()).toContain('different wallet key');
      expect(stderrOutput()).not.toContain('other-funded-key');
      expect(stderrOutput()).not.toContain('fresh');
    });

    it('still succeeds when the kernel keyring copy cannot be removed', async () => {
      const fake = fakeKeyring({ secretService: true, kernelDeleteFails: true });
      fake.stores.keyutils.set(KEY, 'fresh');
      const { adapter } = await loadKeychainWith(fake);

      await expect(adapter.store('paperwall', 'wallet-private-key', 'fresh')).resolves.toBeUndefined();
      expect(fake.stores['secret-service'].get(KEY)).toBe('fresh');
    });

    it('still succeeds when the kernel keyring is unavailable', async () => {
      const fake = fakeKeyring({ secretService: true, kernelKeyring: false });
      const { adapter } = await loadKeychainWith(fake);

      await expect(adapter.store('paperwall', 'wallet-private-key', 'fresh')).resolves.toBeUndefined();
      expect(fake.stores['secret-service'].get(KEY)).toBe('fresh');
    });

    it('refuses to store when only the kernel keyring is available', async () => {
      const fake = fakeKeyring({ secretService: false });
      fake.stores.keyutils.set(KEY, 'legacy');
      const { keychain, adapter } = await loadKeychainWith(fake);

      await expect(adapter.store('paperwall', 'wallet-private-key', 'secret')).rejects.toBeInstanceOf(
        keychain.KeychainAccessError,
      );
      expect(fake.stores.keyutils.get(KEY)).toBe('legacy');
      expect(fake.calls).not.toContain('set:keyutils');
    });
  });

  describe('detectKeychainAvailability', () => {
    it('reports the keychain unavailable when only the kernel keyring is available', async () => {
      const fake = fakeKeyring({ secretService: false });
      const { keychain } = await loadKeychainWith(fake);

      const availability = await keychain.detectKeychainAvailability();

      expect(availability.available).toBe(false);
      expect(availability.reason).toContain('Keychain probe failed');
      expect(fake.stores.keyutils.size).toBe(0);
    });
  });

  describe('delete', () => {
    it('removes the expected key from both stores', async () => {
      const fake = fakeKeyring({ secretService: true });
      fake.stores['secret-service'].set(KEY, 'secret');
      fake.stores.keyutils.set(KEY, 'secret');
      const { adapter } = await loadKeychainWith(fake);

      await expect(adapter.delete('paperwall', 'wallet-private-key', 'secret')).resolves.toBe(true);
      expect(fake.stores['secret-service'].size).toBe(0);
      expect(fake.stores.keyutils.size).toBe(0);
    });

    it('keeps a different key in the kernel keyring, with a note without the secret', async () => {
      const fake = fakeKeyring({ secretService: true });
      fake.stores['secret-service'].set(KEY, 'secret');
      fake.stores.keyutils.set(KEY, 'other-funded-key');
      const { adapter } = await loadKeychainWith(fake);

      await expect(adapter.delete('paperwall', 'wallet-private-key', 'secret')).resolves.toBe(true);
      expect(fake.stores['secret-service'].size).toBe(0);
      expect(fake.stores.keyutils.get(KEY)).toBe('other-funded-key');
      expect(fake.calls).not.toContain('delete:keyutils');
      expect(stderrOutput()).toContain('Linux kernel keyring holds a different wallet key');
      expect(stderrOutput()).not.toContain('other-funded-key');
    });

    it('keeps a different key in Secret Service', async () => {
      const fake = fakeKeyring({ secretService: true });
      fake.stores['secret-service'].set(KEY, 'newer-key');
      const { adapter } = await loadKeychainWith(fake);

      await expect(adapter.delete('paperwall', 'wallet-private-key', 'secret')).resolves.toBe(false);
      expect(fake.stores['secret-service'].get(KEY)).toBe('newer-key');
      expect(fake.calls).not.toContain('delete:secret-service');
      expect(stderrOutput()).toContain('Secret Service keyring holds a different wallet key');
    });

    it('keeps an expected-value entry it cannot read', async () => {
      const fake = fakeKeyring({ secretService: true, lockedSecretService: true });
      fake.stores['secret-service'].set(KEY, 'secret');
      const { adapter } = await loadKeychainWith(fake);

      await expect(adapter.delete('paperwall', 'wallet-private-key', 'secret')).resolves.toBe(false);
      expect(fake.stores['secret-service'].get(KEY)).toBe('secret');
    });

    it('removes whatever both stores hold when no value is expected (probe)', async () => {
      const fake = fakeKeyring({ secretService: true });
      fake.stores['secret-service'].set(KEY, 'probe');
      fake.stores.keyutils.set(KEY, 'probe-leftover');
      const { adapter } = await loadKeychainWith(fake);

      await expect(adapter.delete('paperwall', 'wallet-private-key')).resolves.toBe(true);
      expect(fake.stores['secret-service'].size).toBe(0);
      expect(fake.stores.keyutils.size).toBe(0);
    });

    it('returns false when neither store holds the key', async () => {
      const { adapter } = await loadKeychainWith(fakeKeyring({ secretService: true }));

      await expect(adapter.delete('paperwall', 'wallet-private-key')).resolves.toBe(false);
    });

    it('returns true when Secret Service is unavailable but the kernel keyring held the key', async () => {
      const fake = fakeKeyring({ secretService: false });
      fake.stores.keyutils.set(KEY, 'legacy');
      const { adapter } = await loadKeychainWith(fake);

      await expect(adapter.delete('paperwall', 'wallet-private-key')).resolves.toBe(true);
      expect(fake.stores.keyutils.size).toBe(0);
    });

    it('returns true when the kernel keyring is unavailable but Secret Service held the key', async () => {
      const fake = fakeKeyring({ secretService: true, kernelKeyring: false });
      fake.stores['secret-service'].set(KEY, 'secret');
      const { adapter } = await loadKeychainWith(fake);

      await expect(adapter.delete('paperwall', 'wallet-private-key')).resolves.toBe(true);
      expect(fake.stores['secret-service'].size).toBe(0);
    });

    it('returns false without throwing when neither store can be opened', async () => {
      const fake = fakeKeyring({ secretService: false, kernelKeyring: false });
      const { adapter } = await loadKeychainWith(fake);

      await expect(adapter.delete('paperwall', 'wallet-private-key')).resolves.toBe(false);
    });

    it('returns false without throwing when the stores refuse the delete', async () => {
      const fake = fakeKeyring({ secretService: true, lockedSecretService: true, kernelDeleteFails: true });
      fake.stores['secret-service'].set(KEY, 'secret');
      fake.stores.keyutils.set(KEY, 'legacy');
      const { adapter } = await loadKeychainWith(fake);

      await expect(adapter.delete('paperwall', 'wallet-private-key')).resolves.toBe(false);
    });
  });

  describe('other platforms', () => {
    beforeEach(() => {
      Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    });

    it('does not pass a store option', async () => {
      const fake = fakeKeyring({ secretService: true });
      const { adapter } = await loadKeychainWith(fake);

      await adapter.store('paperwall', 'wallet-private-key', 'secret');
      await adapter.retrieve('paperwall', 'wallet-private-key');

      expect(fake.constructed).toEqual([undefined, undefined]);
    });

    it('never runs the kernel keyring recovery after a failed read', async () => {
      const fake = fakeKeyring({
        secretService: true,
        beforeSecretServiceRead: (count) => {
          if (count === 1) throw new Error('User canceled the operation');
        },
      });
      fake.stores['secret-service'].set(KEY, 'secret');
      const { keychain, adapter } = await loadKeychainWith(fake);

      await expect(adapter.retrieve('paperwall', 'wallet-private-key')).rejects.toBeInstanceOf(
        keychain.KeychainAccessError,
      );
      expect(fake.constructed).toEqual([undefined]);
      expect(fake.calls).toEqual(['get:secret-service']);
      expect(stderrOutput()).toBe('');
    });

    it('deletes from the single store only, without the kernel keyring', async () => {
      const fake = fakeKeyring({ secretService: true });
      fake.stores['secret-service'].set(KEY, 'secret');
      const { adapter } = await loadKeychainWith(fake);

      await expect(adapter.delete('paperwall', 'wallet-private-key')).resolves.toBe(true);
      expect(fake.constructed).toEqual([undefined]);
      expect(fake.calls).toEqual(['delete:secret-service']);
    });

    it('reads a missing key with one entry and deletes nothing', async () => {
      const fake = fakeKeyring({ secretService: true });
      const { adapter } = await loadKeychainWith(fake);

      await expect(adapter.retrieve('paperwall', 'wallet-private-key')).resolves.toBeNull();
      expect(fake.constructed).toEqual([undefined]);
      expect(fake.calls).toEqual(['get:secret-service']);
    });
  });
});
