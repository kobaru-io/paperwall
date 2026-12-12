import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  KEY,
  fakeKeyring,
  loadKeychainWith,
  pinPlatform,
  stderrOutput,
} from './__tests__/helpers/fake-keyring.js';

// -- Linux delete: only entries holding the expected value, in both stores ---

describe('Linux keychain delete', () => {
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
    fake.stores['secret-service'].set(KEY, 'migrated-key-value');
    fake.stores.keyutils.set(KEY, 'other-funded-key');
    const { adapter } = await loadKeychainWith(fake);

    await expect(adapter.delete('paperwall', 'wallet-private-key', 'migrated-key-value')).resolves.toBe(true);
    expect(fake.stores['secret-service'].size).toBe(0);
    expect(fake.stores.keyutils.get(KEY)).toBe('other-funded-key');
    expect(fake.calls).not.toContain('delete:keyutils');
    expect(stderrOutput()).toContain('Linux kernel keyring holds a different wallet key');
    expect(stderrOutput()).toContain('It is cleared on reboot; if it holds funds, back it up first');
    expect(stderrOutput()).not.toContain('other-funded-key');
    expect(stderrOutput()).not.toContain('migrated-key-value');
  });

  it('keeps a different key in Secret Service', async () => {
    const fake = fakeKeyring({ secretService: true });
    fake.stores['secret-service'].set(KEY, 'newer-key');
    const { adapter } = await loadKeychainWith(fake);

    await expect(adapter.delete('paperwall', 'wallet-private-key', 'migrated-key-value')).resolves.toBe(false);
    expect(fake.stores['secret-service'].get(KEY)).toBe('newer-key');
    expect(fake.calls).not.toContain('delete:secret-service');
    expect(stderrOutput()).toContain('Secret Service keyring holds a different wallet key');
    expect(stderrOutput()).not.toContain('newer-key');
    expect(stderrOutput()).not.toContain('migrated-key-value');
  });

  it('keeps an expected-value entry it cannot read', async () => {
    const fake = fakeKeyring({ secretService: true, lockedSecretService: true });
    fake.stores['secret-service'].set(KEY, 'migrated-key-value');
    const { adapter } = await loadKeychainWith(fake);

    await expect(adapter.delete('paperwall', 'wallet-private-key', 'migrated-key-value')).resolves.toBe(false);
    expect(fake.stores['secret-service'].get(KEY)).toBe('migrated-key-value');
    expect(stderrOutput()).toContain('could not check the Secret Service keyring');
    expect(stderrOutput()).toContain('Remove it after unlocking it.');
    expect(stderrOutput()).not.toContain('migrated-key-value');
    expect(stderrOutput()).not.toContain('different wallet key');
  });

  it('keeps a kernel keyring entry it cannot read, even if deleting it would work', async () => {
    const fake = fakeKeyring({ secretService: true, kernelReadFails: true });
    fake.stores.keyutils.set(KEY, 'migrated-key-value');
    const { adapter } = await loadKeychainWith(fake);

    await expect(adapter.delete('paperwall', 'wallet-private-key', 'migrated-key-value')).resolves.toBe(false);
    expect(fake.stores.keyutils.get(KEY)).toBe('migrated-key-value');
    expect(fake.calls).not.toContain('delete:keyutils');
    expect(stderrOutput()).toContain('could not check the Linux kernel keyring');
    expect(stderrOutput()).not.toContain('migrated-key-value');
  });

  it('keeps a Secret Service entry it cannot read, even if deleting it would work', async () => {
    const fake = fakeKeyring({
      secretService: true,
      beforeSecretServiceRead: () => { throw new Error('D-Bus timeout'); },
    });
    fake.stores['secret-service'].set(KEY, 'migrated-key-value');
    const { adapter } = await loadKeychainWith(fake);

    await expect(adapter.delete('paperwall', 'wallet-private-key', 'migrated-key-value')).resolves.toBe(false);
    expect(fake.stores['secret-service'].get(KEY)).toBe('migrated-key-value');
    expect(fake.calls).not.toContain('delete:secret-service');
    expect(stderrOutput()).toContain('could not check the Secret Service keyring');
    expect(stderrOutput()).not.toContain('migrated-key-value');
  });

  it('skips kernel keyring notes on request but keeps the Secret Service note', async () => {
    const fake = fakeKeyring({ secretService: true, lockedSecretService: true, kernelReadFails: true });
    fake.stores['secret-service'].set(KEY, 'migrated-key-value');
    fake.stores.keyutils.set(KEY, 'other-funded-key');
    const { adapter } = await loadKeychainWith(fake);

    await expect(
      adapter.delete('paperwall', 'wallet-private-key', 'migrated-key-value', { quiet: 'kernel-keyring' }),
    ).resolves.toBe(false);
    expect(stderrOutput()).toContain('could not check the Secret Service keyring');
    expect(stderrOutput()).not.toContain('Linux kernel keyring');
  });

  it('removes nothing and says nothing for an empty expected value', async () => {
    const fake = fakeKeyring({ secretService: true });
    fake.stores['secret-service'].set(KEY, 'secret');
    const { adapter } = await loadKeychainWith(fake);

    await expect(adapter.delete('paperwall', 'wallet-private-key', '')).resolves.toBe(false);
    expect(fake.stores['secret-service'].get(KEY)).toBe('secret');
    expect(stderrOutput()).toBe('');
  });

  it('lets the availability probe remove only its own value', async () => {
    const probeKey = 'paperwall-probe/availability-test';
    const fake = fakeKeyring({ secretService: true });
    fake.stores.keyutils.set(probeKey, 'unrelated');
    const { keychain } = await loadKeychainWith(fake);

    await expect(keychain.detectKeychainAvailability()).resolves.toEqual({ available: true });
    expect(fake.stores['secret-service'].has(probeKey)).toBe(false);
    expect(fake.calls).toContain('delete:secret-service');
    expect(fake.stores.keyutils.get(probeKey)).toBe('unrelated');
    expect(stderrOutput()).toBe('');
  });

  it('returns false when neither store holds the key', async () => {
    const { adapter } = await loadKeychainWith(fakeKeyring({ secretService: true }));

    await expect(adapter.delete('paperwall', 'wallet-private-key', 'secret')).resolves.toBe(false);
    expect(stderrOutput()).toBe('');
  });

  it('returns true when Secret Service is unavailable but the kernel keyring held the key', async () => {
    const fake = fakeKeyring({ secretService: false });
    fake.stores.keyutils.set(KEY, 'legacy');
    const { adapter } = await loadKeychainWith(fake);

    await expect(adapter.delete('paperwall', 'wallet-private-key', 'legacy')).resolves.toBe(true);
    expect(fake.stores.keyutils.size).toBe(0);
  });

  it('returns true when the kernel keyring is unavailable but Secret Service held the key', async () => {
    const fake = fakeKeyring({ secretService: true, kernelKeyring: false });
    fake.stores['secret-service'].set(KEY, 'secret');
    const { adapter } = await loadKeychainWith(fake);

    await expect(adapter.delete('paperwall', 'wallet-private-key', 'secret')).resolves.toBe(true);
    expect(fake.stores['secret-service'].size).toBe(0);
  });

  it('returns false without throwing when neither store can be opened', async () => {
    const fake = fakeKeyring({ secretService: false, kernelKeyring: false });
    const { adapter } = await loadKeychainWith(fake);

    await expect(adapter.delete('paperwall', 'wallet-private-key', 'secret')).resolves.toBe(false);
    expect(stderrOutput()).toBe('');
  });

  it('returns false without throwing when the stores refuse the delete, and says so', async () => {
    const fake = fakeKeyring({ secretService: true, lockedSecretService: true, kernelDeleteFails: true });
    fake.stores['secret-service'].set(KEY, 'legacy');
    fake.stores.keyutils.set(KEY, 'legacy');
    const { adapter } = await loadKeychainWith(fake);

    await expect(adapter.delete('paperwall', 'wallet-private-key', 'legacy')).resolves.toBe(false);
    expect(stderrOutput()).toContain('could not check the Secret Service keyring');
    expect(stderrOutput()).toContain('could not remove the key from the Linux kernel keyring');
    expect(stderrOutput()).not.toContain('legacy');
  });
});
