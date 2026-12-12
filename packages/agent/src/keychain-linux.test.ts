import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// -- Test Helpers ---

type Store = 'secret-service' | 'keyutils';

interface FakeKeyringOptions {
  /** Whether a Secret Service is running at all. */
  readonly secretService: boolean;
  /** Secret Service is running but every operation throws (locked collection, dismissed prompt). */
  readonly lockedSecretService?: boolean;
  /** Secret Service accepts setPassword, but the next read returns another value or nothing. */
  readonly readBack?: 'mismatch' | 'missing';
  /** Called before every Secret Service read, with the 1-based read count. */
  readonly beforeSecretServiceRead?: (count: number, store: Map<string, string>) => void;
  /** The kernel keyring deletePassword throws. */
  readonly kernelDeleteFails?: boolean;
}

/**
 * Fake @napi-rs/keyring 2.x with the two Linux stores kept apart. Without a
 * store option the real library picks Secret Service and silently falls back
 * to the kernel keyring (keyutils), which is cleared on reboot.
 */
function fakeKeyring(options: FakeKeyringOptions) {
  const stores: Record<Store, Map<string, string>> = {
    'secret-service': new Map<string, string>(),
    keyutils: new Map<string, string>(),
  };
  const constructed: Array<Store | undefined> = [];
  const calls: string[] = [];
  let secretServiceReads = 0;
  let pendingReadBack = false;

  class Entry {
    private readonly store: Store;
    private readonly key: string;

    constructor(
      service: string,
      account: string,
      entryOptions?: { linux?: { store?: Store } },
    ) {
      const requested = entryOptions?.linux?.store;
      constructed.push(requested);
      this.store = requested ?? (options.secretService ? 'secret-service' : 'keyutils');
      this.key = `${service}/${account}`;
    }

    private map(): Map<string, string> {
      if (this.store === 'secret-service') {
        if (!options.secretService) throw new Error('Secret Service is not available');
        if (options.lockedSecretService) throw new Error('Collection is locked');
      }
      return stores[this.store];
    }

    setPassword(password: string): void {
      calls.push(`set:${this.store}`);
      this.map().set(this.key, password);
      if (this.store === 'secret-service' && options.readBack) pendingReadBack = true;
    }

    getPassword(): string | null {
      calls.push(`get:${this.store}`);
      const map = this.map();
      if (this.store === 'secret-service') {
        secretServiceReads += 1;
        options.beforeSecretServiceRead?.(secretServiceReads, map);
        if (pendingReadBack) {
          pendingReadBack = false;
          return options.readBack === 'mismatch' ? 'something-else' : null;
        }
      }
      return map.get(this.key) ?? null;
    }

    deletePassword(): boolean {
      calls.push(`delete:${this.store}`);
      if (this.store === 'keyutils' && options.kernelDeleteFails) {
        throw new Error('Permission denied');
      }
      return this.map().delete(this.key);
    }
  }

  return { module: { Entry }, stores, constructed, calls };
}

const KEY = 'paperwall/wallet-private-key';

// -- Linux store pinning ---

describe('Linux store pinning', () => {
  const originalPlatform = process.platform;
  const originalDbus = process.env['DBUS_SESSION_BUS_ADDRESS'];

  beforeEach(() => {
    vi.resetModules();
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    process.env['DBUS_SESSION_BUS_ADDRESS'] = 'unix:path=/run/user/1000/bus';
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    if (originalDbus === undefined) {
      delete process.env['DBUS_SESSION_BUS_ADDRESS'];
    } else {
      process.env['DBUS_SESSION_BUS_ADDRESS'] = originalDbus;
    }
    vi.restoreAllMocks();
  });

  async function load(fake: ReturnType<typeof fakeKeyring>) {
    vi.doMock('@napi-rs/keyring', () => fake.module);
    const keychain = await import('./keychain.js');
    keychain.resetKeychainAdapterCache();
    keychain.resetKeychainAvailabilityCache();
    const adapter = await keychain.loadKeychainAdapter();
    if (!adapter) throw new Error('adapter expected');
    return { keychain, adapter };
  }

  function stderrOutput(): string {
    return vi.mocked(process.stderr.write).mock.calls.map((call) => String(call[0])).join('');
  }

  describe('store', () => {
    it('stores in Secret Service', async () => {
      const fake = fakeKeyring({ secretService: true });
      const { adapter } = await load(fake);

      await adapter.store('paperwall', 'wallet-private-key', 'secret');

      expect(fake.stores['secret-service'].get(KEY)).toBe('secret');
      expect(fake.stores.keyutils.size).toBe(0);
      expect(fake.constructed[0]).toBe('secret-service');
    });

    it('removes a stale kernel keyring copy after storing in Secret Service', async () => {
      const fake = fakeKeyring({ secretService: true });
      fake.stores.keyutils.set(KEY, 'stale');
      const { adapter } = await load(fake);

      await adapter.store('paperwall', 'wallet-private-key', 'fresh');

      expect(fake.stores['secret-service'].get(KEY)).toBe('fresh');
      expect(fake.stores.keyutils.has(KEY)).toBe(false);
    });

    it('still succeeds when the kernel keyring copy cannot be removed', async () => {
      const fake = fakeKeyring({ secretService: true, kernelDeleteFails: true });
      fake.stores.keyutils.set(KEY, 'stale');
      const { adapter } = await load(fake);

      await expect(adapter.store('paperwall', 'wallet-private-key', 'fresh')).resolves.toBeUndefined();
      expect(fake.stores['secret-service'].get(KEY)).toBe('fresh');
    });

    it('refuses to store when only the kernel keyring is available', async () => {
      const fake = fakeKeyring({ secretService: false });
      fake.stores.keyutils.set(KEY, 'legacy');
      const { keychain, adapter } = await load(fake);

      await expect(adapter.store('paperwall', 'wallet-private-key', 'secret')).rejects.toBeInstanceOf(
        keychain.KeychainAccessError,
      );
      // A failed write leaves the legacy copy alone.
      expect(fake.stores.keyutils.get(KEY)).toBe('legacy');
    });
  });

  describe('detectKeychainAvailability', () => {
    it('reports the keychain unavailable when only the kernel keyring is available', async () => {
      const fake = fakeKeyring({ secretService: false });
      const { keychain } = await load(fake);

      const availability = await keychain.detectKeychainAvailability();

      expect(availability.available).toBe(false);
      expect(availability.reason).toContain('Keychain probe failed');
      expect(fake.stores.keyutils.size).toBe(0);
    });
  });

  describe('retrieve', () => {
    it('moves a key left in the kernel keyring to Secret Service', async () => {
      const fake = fakeKeyring({ secretService: true });
      fake.stores.keyutils.set(KEY, 'legacy');
      const { adapter } = await load(fake);

      const secret = await adapter.retrieve('paperwall', 'wallet-private-key');

      expect(secret).toBe('legacy');
      expect(fake.stores['secret-service'].get(KEY)).toBe('legacy');
      expect(fake.stores.keyutils.has(KEY)).toBe(false);
      expect(stderrOutput()).toContain('Moved the wallet key');
    });

    it('notes a kernel keyring copy it could not remove after a verified move', async () => {
      const fake = fakeKeyring({ secretService: true, kernelDeleteFails: true });
      fake.stores.keyutils.set(KEY, 'legacy');
      const { adapter } = await load(fake);

      await expect(adapter.retrieve('paperwall', 'wallet-private-key')).resolves.toBe('legacy');
      expect(fake.stores['secret-service'].get(KEY)).toBe('legacy');
      expect(stderrOutput()).toContain('could not remove the old copy');
      expect(stderrOutput()).not.toContain('legacy');
    });

    it.each(['mismatch', 'missing'] as const)(
      'keeps the kernel keyring copy when the Secret Service read-back is %s',
      async (readBack) => {
        const fake = fakeKeyring({ secretService: true, readBack });
        fake.stores.keyutils.set(KEY, 'legacy');
        const { adapter } = await load(fake);

        const secret = await adapter.retrieve('paperwall', 'wallet-private-key');

        expect(secret).toBe('legacy');
        expect(fake.stores.keyutils.get(KEY)).toBe('legacy');
        // The unverified copy is removed from Secret Service.
        expect(fake.stores['secret-service'].has(KEY)).toBe(false);
        expect(fake.calls).toContain('delete:secret-service');
        expect(fake.calls).not.toContain('delete:keyutils');
        const output = stderrOutput();
        expect(output).toContain('could not move the wallet key');
        expect(output).toContain('paperwall wallet migrate to-file');
        expect(output).not.toContain('Moved');
      },
    );

    it('does not overwrite a Secret Service entry that appears before the move', async () => {
      const fake = fakeKeyring({
        secretService: true,
        beforeSecretServiceRead: (count, store) => {
          if (count === 2) store.set(KEY, 'current');
        },
      });
      fake.stores.keyutils.set(KEY, 'legacy');
      const { adapter } = await load(fake);

      const secret = await adapter.retrieve('paperwall', 'wallet-private-key');

      expect(secret).toBe('current');
      expect(fake.stores['secret-service'].get(KEY)).toBe('current');
      expect(fake.stores.keyutils.get(KEY)).toBe('legacy');
      expect(fake.calls).not.toContain('set:secret-service');
    });

    it('returns a key left in the kernel keyring with a warning when Secret Service is missing', async () => {
      const fake = fakeKeyring({ secretService: false });
      fake.stores.keyutils.set(KEY, 'legacy');
      const { adapter } = await load(fake);

      const secret = await adapter.retrieve('paperwall', 'wallet-private-key');

      expect(secret).toBe('legacy');
      expect(fake.stores.keyutils.get(KEY)).toBe('legacy');
      expect(stderrOutput()).toContain('is cleared on reboot. If it is not saved elsewhere');
      expect(stderrOutput()).toContain('paperwall wallet migrate to-file');
    });

    it('never writes to a Secret Service it cannot read', async () => {
      const fake = fakeKeyring({ secretService: true, lockedSecretService: true });
      fake.stores['secret-service'].set(KEY, 'current');
      fake.stores.keyutils.set(KEY, 'legacy');
      const { adapter } = await load(fake);

      const secret = await adapter.retrieve('paperwall', 'wallet-private-key');

      expect(secret).toBe('legacy');
      expect(fake.calls).not.toContain('set:secret-service');
      expect(fake.calls).not.toContain('delete:keyutils');
      expect(fake.stores['secret-service'].get(KEY)).toBe('current');
      expect(fake.stores.keyutils.get(KEY)).toBe('legacy');
      expect(stderrOutput()).toContain('paperwall wallet migrate to-file');
    });

    it('never writes to Secret Service after a failed read, even if a later read succeeds', async () => {
      const fake = fakeKeyring({
        secretService: true,
        beforeSecretServiceRead: (count) => {
          if (count === 1) throw new Error('Unlock prompt dismissed');
        },
      });
      fake.stores.keyutils.set(KEY, 'legacy');
      const { adapter } = await load(fake);

      await expect(adapter.retrieve('paperwall', 'wallet-private-key')).resolves.toBe('legacy');
      expect(fake.calls).not.toContain('set:secret-service');
      expect(fake.stores['secret-service'].size).toBe(0);
      expect(fake.stores.keyutils.get(KEY)).toBe('legacy');
    });

    it('throws KeychainAccessError when Secret Service cannot be read and the kernel keyring is empty', async () => {
      const fake = fakeKeyring({ secretService: true, lockedSecretService: true });
      fake.stores['secret-service'].set(KEY, 'current');
      const { keychain, adapter } = await load(fake);

      await expect(adapter.retrieve('paperwall', 'wallet-private-key')).rejects.toBeInstanceOf(
        keychain.KeychainAccessError,
      );
      expect(fake.calls).not.toContain('set:secret-service');
    });

    it('prefers Secret Service when both stores hold different keys', async () => {
      const fake = fakeKeyring({ secretService: true });
      fake.stores['secret-service'].set(KEY, 'current');
      fake.stores.keyutils.set(KEY, 'stale');
      const { adapter } = await load(fake);

      const secret = await adapter.retrieve('paperwall', 'wallet-private-key');

      expect(secret).toBe('current');
      expect(fake.stores['secret-service'].get(KEY)).toBe('current');
      expect(fake.stores.keyutils.get(KEY)).toBe('stale');
      expect(fake.calls).toEqual(['get:secret-service']);
      expect(stderrOutput()).toBe('');
    });

    it('treats an empty Secret Service entry as absent', async () => {
      const fake = fakeKeyring({ secretService: true });
      fake.stores['secret-service'].set(KEY, '');
      fake.stores.keyutils.set(KEY, 'legacy');
      const { adapter } = await load(fake);

      await expect(adapter.retrieve('paperwall', 'wallet-private-key')).resolves.toBe('legacy');
      expect(fake.stores['secret-service'].get(KEY)).toBe('legacy');
    });

    it('treats an empty kernel keyring entry as absent', async () => {
      const fake = fakeKeyring({ secretService: true });
      fake.stores.keyutils.set(KEY, '');
      const { adapter } = await load(fake);

      await expect(adapter.retrieve('paperwall', 'wallet-private-key')).resolves.toBeNull();
      expect(fake.calls).not.toContain('set:secret-service');
    });

    it('returns null without warnings when the key is in neither store', async () => {
      const fake = fakeKeyring({ secretService: true });
      const { adapter } = await load(fake);

      await expect(adapter.retrieve('paperwall', 'wallet-private-key')).resolves.toBeNull();
      expect(stderrOutput()).toBe('');
    });
  });

  describe('delete', () => {
    it('deletes the key from both stores', async () => {
      const fake = fakeKeyring({ secretService: true });
      fake.stores['secret-service'].set(KEY, 'secret');
      fake.stores.keyutils.set(KEY, 'legacy');
      const { adapter } = await load(fake);

      await expect(adapter.delete('paperwall', 'wallet-private-key')).resolves.toBe(true);
      expect(fake.stores['secret-service'].size).toBe(0);
      expect(fake.stores.keyutils.size).toBe(0);
    });

    it('returns false when neither store holds the key', async () => {
      const fake = fakeKeyring({ secretService: true });
      const { adapter } = await load(fake);

      await expect(adapter.delete('paperwall', 'wallet-private-key')).resolves.toBe(false);
    });

    it('returns true when only the kernel keyring held the key', async () => {
      const fake = fakeKeyring({ secretService: false });
      fake.stores.keyutils.set(KEY, 'legacy');
      const { adapter } = await load(fake);

      await expect(adapter.delete('paperwall', 'wallet-private-key')).resolves.toBe(true);
      expect(fake.stores.keyutils.size).toBe(0);
    });
  });

  describe('other platforms', () => {
    beforeEach(() => {
      Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    });

    it('does not pass a store option', async () => {
      const fake = fakeKeyring({ secretService: true });
      const { adapter } = await load(fake);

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
      const { keychain, adapter } = await load(fake);

      await expect(adapter.retrieve('paperwall', 'wallet-private-key')).rejects.toBeInstanceOf(
        keychain.KeychainAccessError,
      );
      expect(fake.constructed).toEqual([undefined]);
      expect(fake.calls).toEqual(['get:secret-service']);
      expect(stderrOutput()).toBe('');
    });

    it('reads a missing key with one entry and deletes nothing', async () => {
      const fake = fakeKeyring({ secretService: true });
      const { adapter } = await load(fake);

      await expect(adapter.retrieve('paperwall', 'wallet-private-key')).resolves.toBeNull();
      expect(fake.constructed).toEqual([undefined]);
      expect(fake.calls).toEqual(['get:secret-service']);
    });
  });
});
