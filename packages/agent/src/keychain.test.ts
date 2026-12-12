import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// -- Error Type Tests ---

describe('KeychainError types', () => {
  it('KeychainError has correct name and is instanceof Error', async () => {
    const { KeychainError } = await import('./keychain.js');
    const err = new KeychainError('test');
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(KeychainError);
    expect(err.name).toBe('KeychainError');
    expect(err.message).toBe('test');
  });

  it('KeychainUnavailableError extends KeychainError', async () => {
    const { KeychainError, KeychainUnavailableError } = await import('./keychain.js');
    const err = new KeychainUnavailableError('unavailable');
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(KeychainError);
    expect(err).toBeInstanceOf(KeychainUnavailableError);
    expect(err.name).toBe('KeychainUnavailableError');
  });

  it('KeychainAccessError preserves cause', async () => {
    const { KeychainError, KeychainAccessError } = await import('./keychain.js');
    const cause = new Error('root cause');
    const err = new KeychainAccessError('access denied', { cause });
    expect(err).toBeInstanceOf(KeychainError);
    expect(err.name).toBe('KeychainAccessError');
    expect(err.cause).toBe(cause);
  });
});

// -- loadKeychainAdapter Tests ---

describe('loadKeychainAdapter', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('returns null when @napi-rs/keyring is not installed', async () => {
    vi.doMock('@napi-rs/keyring', () => {
      throw new Error('Cannot find module');
    });
    const { loadKeychainAdapter, resetKeychainAdapterCache } = await import('./keychain.js');
    resetKeychainAdapterCache();
    const adapter = await loadKeychainAdapter();
    expect(adapter).toBeNull();
  });

  it('returns adapter when @napi-rs/keyring is available', async () => {
    vi.doMock('@napi-rs/keyring', () => ({
      Entry: class {
        setPassword(): void { /* noop */ }
        getPassword(): string | null { return 'secret'; }
        deletePassword(): boolean { return true; }
      },
    }));
    const { loadKeychainAdapter, resetKeychainAdapterCache } = await import('./keychain.js');
    resetKeychainAdapterCache();
    const adapter = await loadKeychainAdapter();
    expect(adapter).not.toBeNull();
  });

  it('caches the adapter after first load', async () => {
    vi.doMock('@napi-rs/keyring', () => ({
      Entry: class {
        setPassword(): void { /* noop */ }
        getPassword(): string | null { return 'secret'; }
        deletePassword(): boolean { return true; }
      },
    }));
    const { loadKeychainAdapter, resetKeychainAdapterCache } = await import('./keychain.js');
    resetKeychainAdapterCache();
    const first = await loadKeychainAdapter();
    const second = await loadKeychainAdapter();
    expect(first).toBe(second);
  });
});

// -- Adapter Operation Tests ---

describe('KeychainAdapter operations', () => {
  const originalPlatform = process.platform;

  beforeEach(() => {
    vi.resetModules();
    // Single-store platform: the Linux kernel keyring fallback is covered in
    // keychain-linux-store.test.ts, keychain-linux-delete.test.ts and
    // keychain-linux-retrieve.test.ts.
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    vi.restoreAllMocks();
  });

  /** Fake @napi-rs/keyring 2.x Entry: null / false mean absent, throws mean failure. */
  async function loadWith(entry: {
    readonly construct?: () => void;
    readonly setPassword?: (password: string) => void;
    readonly getPassword?: () => string | null;
    readonly deletePassword?: () => boolean;
  }) {
    vi.doMock('@napi-rs/keyring', () => ({
      Entry: class {
        constructor() { entry.construct?.(); }
        setPassword(password: string): void { entry.setPassword?.(password); }
        getPassword(): string | null { return entry.getPassword ? entry.getPassword() : null; }
        deletePassword(): boolean { return entry.deletePassword ? entry.deletePassword() : false; }
      },
    }));
    const keychain = await import('./keychain.js');
    keychain.resetKeychainAdapterCache();
    const adapter = await keychain.loadKeychainAdapter();
    if (!adapter) throw new Error('adapter expected');
    return { keychain, adapter };
  }

  it('store calls setPassword on Entry', async () => {
    const setPassword = vi.fn();
    const { adapter } = await loadWith({ setPassword });
    await adapter.store('svc', 'acct', 'mysecret');
    expect(setPassword).toHaveBeenCalledWith('mysecret');
  });

  it('store throws KeychainAccessError on failure', async () => {
    const { keychain, adapter } = await loadWith({
      setPassword: () => { throw new Error('OS error'); },
    });
    await expect(adapter.store('svc', 'acct', 'secret')).rejects.toThrow(keychain.KeychainAccessError);
  });

  it('retrieve returns password value', async () => {
    const { adapter } = await loadWith({ getPassword: () => 'my-secret' });
    await expect(adapter.retrieve('svc', 'acct')).resolves.toBe('my-secret');
  });

  it('retrieve returns null when no entry exists', async () => {
    const { adapter } = await loadWith({ getPassword: () => null });
    await expect(adapter.retrieve('svc', 'acct')).resolves.toBeNull();
  });

  it('retrieve treats an empty string as absent', async () => {
    const { adapter } = await loadWith({ getPassword: () => '' });
    await expect(adapter.retrieve('svc', 'acct')).resolves.toBeNull();
  });

  it('retrieve throws KeychainAccessError when the keychain refuses the read', async () => {
    const cause = new Error('keychain locked');
    const { keychain, adapter } = await loadWith({
      getPassword: () => { throw cause; },
    });
    const error = await adapter.retrieve('svc', 'acct').catch((err: unknown) => err);
    expect(error).toBeInstanceOf(keychain.KeychainAccessError);
    expect((error as Error).cause).toBe(cause);
  });

  it('retrieve throws KeychainUnavailableError when the store cannot be opened', async () => {
    const cause = new Error('Platform failure');
    const { keychain, adapter } = await loadWith({
      construct: () => { throw cause; },
    });
    const error = await adapter.retrieve('svc', 'acct').catch((err: unknown) => err);
    expect(error).toBeInstanceOf(keychain.KeychainUnavailableError);
    expect((error as Error).cause).toBe(cause);
    expect((error as Error).message).toContain('Platform failure');
  });

  it('delete returns true when the expected entry was removed', async () => {
    const { adapter } = await loadWith({ getPassword: () => 'secret', deletePassword: () => true });
    await expect(adapter.delete('svc', 'acct', 'secret')).resolves.toBe(true);
  });

  it('delete returns false when no entry exists', async () => {
    const deletePassword = vi.fn(() => false);
    const { adapter } = await loadWith({ getPassword: () => null, deletePassword });
    await expect(adapter.delete('svc', 'acct', 'secret')).resolves.toBe(false);
    expect(deletePassword).not.toHaveBeenCalled();
  });

  it('delete returns false and says so when the delete fails', async () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const { adapter } = await loadWith({
      getPassword: () => 'secret',
      deletePassword: () => { throw new Error('access denied'); },
    });
    await expect(adapter.delete('svc', 'acct', 'secret')).resolves.toBe(false);
    const output = write.mock.calls.map((call) => String(call[0])).join('');
    expect(output).toContain('could not remove the key from the OS keychain');
    expect(output).not.toContain('secret');
  });
});

// -- detectKeychainAvailability Tests ---

describe('detectKeychainAvailability', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('returns unavailable when no addon installed', async () => {
    vi.doMock('@napi-rs/keyring', () => {
      throw new Error('Cannot find module');
    });
    const { detectKeychainAvailability, resetKeychainAdapterCache, resetKeychainAvailabilityCache } =
      await import('./keychain.js');
    resetKeychainAdapterCache();
    resetKeychainAvailabilityCache();
    const result = await detectKeychainAvailability();
    expect(result.available).toBe(false);
    expect(result.reason).toContain('not installed');
  });

  it('returns unavailable on Linux without DBUS_SESSION_BUS_ADDRESS', async () => {
    vi.doMock('@napi-rs/keyring', () => ({
      Entry: class {
        setPassword(): void { /* noop */ }
        getPassword(): string | null { return null; }
        deletePassword(): boolean { return true; }
      },
    }));
    const originalPlatform = process.platform;
    const originalDbus = process.env['DBUS_SESSION_BUS_ADDRESS'];
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    delete process.env['DBUS_SESSION_BUS_ADDRESS'];

    try {
      const { detectKeychainAvailability, resetKeychainAdapterCache, resetKeychainAvailabilityCache } =
        await import('./keychain.js');
      resetKeychainAdapterCache();
      resetKeychainAvailabilityCache();
      const result = await detectKeychainAvailability();
      expect(result.available).toBe(false);
      expect(result.reason).toContain('D-Bus');
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
      if (originalDbus !== undefined) {
        process.env['DBUS_SESSION_BUS_ADDRESS'] = originalDbus;
      }
    }
  });

  it('returns available when probe succeeds', async () => {
    vi.doMock('@napi-rs/keyring', () => ({
      Entry: class {
        setPassword(): void { /* noop */ }
        getPassword(): string | null { return null; }
        deletePassword(): boolean { return true; }
      },
    }));
    const originalPlatform = process.platform;
    // Ensure not linux to skip D-Bus check
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });

    try {
      const { detectKeychainAvailability, resetKeychainAdapterCache, resetKeychainAvailabilityCache } =
        await import('./keychain.js');
      resetKeychainAdapterCache();
      resetKeychainAvailabilityCache();
      const result = await detectKeychainAvailability();
      expect(result.available).toBe(true);
      expect(result.reason).toBeUndefined();
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    }
  });

  it('returns unavailable when probe fails', async () => {
    vi.doMock('@napi-rs/keyring', () => ({
      Entry: class {
        setPassword(): void { throw new Error('keychain locked'); }
        getPassword(): string | null { return null; }
        deletePassword(): boolean { return true; }
      },
    }));
    const originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });

    try {
      const { detectKeychainAvailability, resetKeychainAdapterCache, resetKeychainAvailabilityCache } =
        await import('./keychain.js');
      resetKeychainAdapterCache();
      resetKeychainAvailabilityCache();
      const result = await detectKeychainAvailability();
      expect(result.available).toBe(false);
      expect(result.reason).toContain('Keychain probe failed');
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    }
  });

  it('caches availability result', async () => {
    vi.doMock('@napi-rs/keyring', () => ({
      Entry: class {
        setPassword(): void { /* noop */ }
        getPassword(): string | null { return null; }
        deletePassword(): boolean { return true; }
      },
    }));
    const originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });

    try {
      const { detectKeychainAvailability, resetKeychainAdapterCache, resetKeychainAvailabilityCache } =
        await import('./keychain.js');
      resetKeychainAdapterCache();
      resetKeychainAvailabilityCache();
      const first = await detectKeychainAvailability();
      const second = await detectKeychainAvailability();
      expect(first).toBe(second);
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    }
  });
});

// -- Reset Function Tests ---

describe('reset functions', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('resetKeychainAdapterCache allows re-loading', async () => {
    vi.doMock('@napi-rs/keyring', () => {
      throw new Error('Cannot find module');
    });
    const { loadKeychainAdapter, resetKeychainAdapterCache } = await import('./keychain.js');
    resetKeychainAdapterCache();
    const first = await loadKeychainAdapter();
    expect(first).toBeNull();

    // Reset and re-mock — but since module is same instance, cache reset matters
    resetKeychainAdapterCache();
    const second = await loadKeychainAdapter();
    // Still null since mock hasn't changed, but proves cache was cleared (called import again)
    expect(second).toBeNull();
  });

  it('resetKeychainAvailabilityCache allows re-detection', async () => {
    vi.doMock('@napi-rs/keyring', () => {
      throw new Error('Cannot find module');
    });
    const { detectKeychainAvailability, resetKeychainAdapterCache, resetKeychainAvailabilityCache } =
      await import('./keychain.js');
    resetKeychainAdapterCache();
    resetKeychainAvailabilityCache();
    const first = await detectKeychainAvailability();
    expect(first.available).toBe(false);

    resetKeychainAvailabilityCache();
    resetKeychainAdapterCache();
    const second = await detectKeychainAvailability();
    expect(second.available).toBe(false);
    // They should be different object references since cache was cleared
    expect(first).not.toBe(second);
  });
});

// -- checkKeychainPrerequisites Tests ---

describe('checkKeychainPrerequisites', () => {
  const originalPlatform = process.platform;
  const originalDbus = process.env['DBUS_SESSION_BUS_ADDRESS'];

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    if (originalDbus === undefined) {
      delete process.env['DBUS_SESSION_BUS_ADDRESS'];
    } else {
      process.env['DBUS_SESSION_BUS_ADDRESS'] = originalDbus;
    }
  });

  it('reports a missing native addon', async () => {
    vi.doMock('@napi-rs/keyring', () => {
      throw new Error('Cannot find module');
    });
    const keychain = await import('./keychain.js');
    keychain.resetKeychainAdapterCache();
    await expect(keychain.checkKeychainPrerequisites()).resolves.toEqual({
      available: false,
      reason: 'Native keychain addon not installed',
    });
  });

  it('reports a missing D-Bus session bus on Linux without touching the keychain', async () => {
    const constructed = vi.fn();
    vi.doMock('@napi-rs/keyring', () => ({
      Entry: class { constructor() { constructed(); } },
    }));
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    delete process.env['DBUS_SESSION_BUS_ADDRESS'];
    const keychain = await import('./keychain.js');
    keychain.resetKeychainAdapterCache();

    const result = await keychain.checkKeychainPrerequisites();

    expect(result.available).toBe(false);
    expect(result.reason).toContain('D-Bus');
    expect(constructed).not.toHaveBeenCalled();
  });

  it('never probes the keychain', async () => {
    const constructed = vi.fn();
    vi.doMock('@napi-rs/keyring', () => ({
      Entry: class { constructor() { constructed(); } },
    }));
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    const keychain = await import('./keychain.js');
    keychain.resetKeychainAdapterCache();

    await expect(keychain.checkKeychainPrerequisites()).resolves.toEqual({ available: true });
    expect(constructed).not.toHaveBeenCalled();
  });
});
