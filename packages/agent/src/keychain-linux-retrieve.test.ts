import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  KEY,
  LOCKED_ERROR,
  READ_BACK_MISMATCH,
  fakeKeyring,
  loadKeychainWith,
  pinPlatform,
  stderrOutput,
} from './__tests__/helpers/fake-keyring.js';
import type { FakeKeyringOptions } from './__tests__/helpers/fake-keyring.js';

// -- Linux retrieve: Secret Service first, kernel keyring recovery ---

describe('Linux keychain retrieve', () => {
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

  async function retrieveWith(options: FakeKeyringOptions, seed: { ss?: string; kernel?: string }) {
    const fake = fakeKeyring(options);
    if (seed.ss !== undefined) fake.stores['secret-service'].set(KEY, seed.ss);
    if (seed.kernel !== undefined) fake.stores.keyutils.set(KEY, seed.kernel);
    const { keychain, adapter } = await loadKeychainWith(fake);
    const result = adapter.retrieve('paperwall', 'wallet-private-key');
    return { fake, keychain, result };
  }

  function expectMoveFailedWarning(): void {
    const output = stderrOutput();
    expect(output).toContain('could not move the wallet key');
    expect(output).toContain('paperwall wallet migrate to-file');
    expect(output).not.toContain('Moved');
  }

  describe('moving a legacy key to Secret Service', () => {
    it('moves a key left in the kernel keyring', async () => {
      const { fake, result } = await retrieveWith({ secretService: true }, { kernel: 'legacy' });

      await expect(result).resolves.toBe('legacy');
      expect(fake.stores['secret-service'].get(KEY)).toBe('legacy');
      expect(fake.stores.keyutils.has(KEY)).toBe(false);
      expect(stderrOutput()).toContain('Moved the wallet key');
    });

    it('treats an empty Secret Service entry as absent and moves the legacy key', async () => {
      const { fake, result } = await retrieveWith({ secretService: true }, { ss: '', kernel: 'legacy' });

      await expect(result).resolves.toBe('legacy');
      expect(fake.stores['secret-service'].get(KEY)).toBe('legacy');
      expect(fake.stores.keyutils.has(KEY)).toBe(false);
      expect(stderrOutput()).toContain('Moved the wallet key');
    });

    it('notes a kernel keyring copy it could not remove after a verified move', async () => {
      const { fake, result } = await retrieveWith(
        { secretService: true, kernelDeleteFails: true },
        { kernel: 'legacy' },
      );

      await expect(result).resolves.toBe('legacy');
      expect(fake.stores['secret-service'].get(KEY)).toBe('legacy');
      expect(stderrOutput()).toContain('could not remove the key from the Linux kernel keyring');
      expect(stderrOutput()).not.toContain('legacy');
    });

    it('rolls back an unverified write when the read-back is empty', async () => {
      const { fake, result } = await retrieveWith({ secretService: true, readBack: 'missing' }, { kernel: 'legacy' });

      await expect(result).resolves.toBe('legacy');
      expect(fake.stores.keyutils.get(KEY)).toBe('legacy');
      expect(fake.stores['secret-service'].has(KEY)).toBe(false);
      expect(fake.calls).toContain('delete:secret-service');
      expect(fake.calls).not.toContain('delete:keyutils');
      expectMoveFailedWarning();
    });

    it('rolls back an unverified write when the read-back fails', async () => {
      // Reads: 1 = first read, 2 = re-read before the write, 3 = read-back.
      const { fake, result } = await retrieveWith(
        {
          secretService: true,
          beforeSecretServiceRead: (count) => {
            if (count === 3) throw new Error('D-Bus timeout');
          },
        },
        { kernel: 'legacy' },
      );

      await expect(result).resolves.toBe('legacy');
      expect(fake.stores.keyutils.get(KEY)).toBe('legacy');
      expect(fake.calls).toContain('delete:secret-service');
      expect(fake.calls).not.toContain('delete:keyutils');
      expectMoveFailedWarning();
    });

    it('keeps a different key that replaced the kernel copy during the move', async () => {
      const fake = fakeKeyring({
        secretService: true,
        beforeSecretServiceRead: (count) => {
          if (count === 3) fake.stores.keyutils.set(KEY, 'replaced-key');
        },
      });
      fake.stores.keyutils.set(KEY, 'legacy');
      const { adapter } = await loadKeychainWith(fake);

      await expect(adapter.retrieve('paperwall', 'wallet-private-key')).resolves.toBe('legacy');
      expect(fake.stores.keyutils.get(KEY)).toBe('replaced-key');
      expect(fake.calls).not.toContain('delete:keyutils');
      expect(stderrOutput()).toContain('Linux kernel keyring holds a different wallet key');
      expect(stderrOutput()).not.toContain('replaced-key');
    });

    it('leaves a different key written by someone else meanwhile and returns it', async () => {
      const { fake, result } = await retrieveWith({ secretService: true, readBack: 'mismatch' }, { kernel: 'legacy' });

      await expect(result).resolves.toBe(READ_BACK_MISMATCH);
      expect(fake.calls).not.toContain('delete:secret-service');
      expect(fake.calls).not.toContain('delete:keyutils');
      expect(fake.stores.keyutils.get(KEY)).toBe('legacy');
      expect(stderrOutput()).not.toContain('Moved');
    });

    it('does not overwrite a Secret Service entry that appears before the write', async () => {
      const { fake, result } = await retrieveWith(
        {
          secretService: true,
          beforeSecretServiceRead: (count, store) => {
            if (count === 2) store.set(KEY, 'current');
          },
        },
        { kernel: 'legacy' },
      );

      await expect(result).resolves.toBe('current');
      expect(fake.stores['secret-service'].get(KEY)).toBe('current');
      expect(fake.stores.keyutils.get(KEY)).toBe('legacy');
      expect(fake.calls).not.toContain('set:secret-service');
    });

    it('keeps the legacy key when the Secret Service write fails', async () => {
      const { fake, result } = await retrieveWith(
        { secretService: true, secretServiceWriteFails: true },
        { kernel: 'legacy' },
      );

      await expect(result).resolves.toBe('legacy');
      expect(fake.stores['secret-service'].size).toBe(0);
      expect(fake.stores.keyutils.get(KEY)).toBe('legacy');
      expect(fake.calls).not.toContain('delete:keyutils');
      expectMoveFailedWarning();
    });

    it('keeps the legacy key when the re-read before the write fails', async () => {
      const { fake, result } = await retrieveWith(
        {
          secretService: true,
          beforeSecretServiceRead: (count) => {
            if (count === 2) throw new Error('D-Bus timeout');
          },
        },
        { kernel: 'legacy' },
      );

      await expect(result).resolves.toBe('legacy');
      expect(fake.calls).not.toContain('set:secret-service');
      expect(fake.stores.keyutils.get(KEY)).toBe('legacy');
      expectMoveFailedWarning();
    });
  });

  describe('after a failed Secret Service read', () => {
    it('returns a legacy key with a warning when Secret Service is missing', async () => {
      const { fake, result } = await retrieveWith({ secretService: false }, { kernel: 'legacy' });

      await expect(result).resolves.toBe('legacy');
      expect(fake.stores.keyutils.get(KEY)).toBe('legacy');
      expect(stderrOutput()).toContain('is cleared on reboot. If it is not saved elsewhere');
      expect(stderrOutput()).toContain('paperwall wallet migrate to-file');
    });

    it('never writes to a locked Secret Service', async () => {
      const { fake, result } = await retrieveWith(
        { secretService: true, lockedSecretService: true },
        { ss: 'current', kernel: 'legacy' },
      );

      await expect(result).resolves.toBe('legacy');
      expect(fake.calls).not.toContain('set:secret-service');
      expect(fake.calls).not.toContain('delete:keyutils');
      expect(fake.stores['secret-service'].get(KEY)).toBe('current');
      expect(fake.stores.keyutils.get(KEY)).toBe('legacy');
    });

    it('never writes to Secret Service, even if a later read succeeds', async () => {
      const { fake, result } = await retrieveWith(
        {
          secretService: true,
          beforeSecretServiceRead: (count) => {
            if (count === 1) throw new Error('Unlock prompt dismissed');
          },
        },
        { kernel: 'legacy' },
      );

      await expect(result).resolves.toBe('legacy');
      expect(fake.calls).not.toContain('set:secret-service');
      expect(fake.stores['secret-service'].size).toBe(0);
    });

    it('throws KeychainAccessError when Secret Service is locked and the kernel keyring is empty', async () => {
      const { fake, keychain, result } = await retrieveWith(
        { secretService: true, lockedSecretService: true },
        { ss: 'current' },
      );

      const error = await result.catch((err: unknown) => err);
      expect(error).toBeInstanceOf(keychain.KeychainAccessError);
      expect(((error as Error).cause as Error).message).toBe(LOCKED_ERROR);
      expect(fake.calls).not.toContain('set:secret-service');
    });

    it('throws KeychainUnavailableError when Secret Service is missing and the kernel keyring is empty', async () => {
      const { keychain, result } = await retrieveWith({ secretService: false }, {});

      await expect(result).rejects.toBeInstanceOf(keychain.KeychainUnavailableError);
    });
  });

  describe('when the kernel keyring cannot be read', () => {
    it('returns null when Secret Service holds no key', async () => {
      const { fake, result } = await retrieveWith({ secretService: true, kernelReadFails: true }, {});

      await expect(result).resolves.toBeNull();
      expect(fake.calls).not.toContain('set:secret-service');
    });

    it('rethrows the Secret Service access error when Secret Service is locked', async () => {
      const { keychain, result } = await retrieveWith(
        { secretService: true, lockedSecretService: true, kernelReadFails: true },
        { ss: 'current' },
      );

      const error = await result.catch((err: unknown) => err);
      expect(error).toBeInstanceOf(keychain.KeychainAccessError);
      expect(((error as Error).cause as Error).message).toBe(LOCKED_ERROR);
    });
  });

  describe('plain reads', () => {
    it('prefers Secret Service when both stores hold different keys', async () => {
      const { fake, result } = await retrieveWith({ secretService: true }, { ss: 'current', kernel: 'stale' });

      await expect(result).resolves.toBe('current');
      expect(fake.stores['secret-service'].get(KEY)).toBe('current');
      expect(fake.stores.keyutils.get(KEY)).toBe('stale');
      expect(fake.calls).toEqual(['get:secret-service']);
      expect(stderrOutput()).toBe('');
    });

    it('treats an empty kernel keyring entry as absent', async () => {
      const { fake, result } = await retrieveWith({ secretService: true }, { kernel: '' });

      await expect(result).resolves.toBeNull();
      expect(fake.calls).not.toContain('set:secret-service');
    });

    it('returns null without warnings when the key is in neither store', async () => {
      const { result } = await retrieveWith({ secretService: true }, {});

      await expect(result).resolves.toBeNull();
      expect(stderrOutput()).toBe('');
    });
  });
});
