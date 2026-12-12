import { vi } from 'vitest';

// -- Types ---

export type FakeStore = 'secret-service' | 'keyutils';

export interface FakeKeyringOptions {
  /** Whether a Secret Service is running. When false, pinning an Entry to it throws. */
  readonly secretService: boolean;
  /** Whether the kernel keyring can be used (default true; false as under Docker seccomp). */
  readonly kernelKeyring?: boolean;
  /** Secret Service is running but every operation throws (locked collection, dismissed prompt). */
  readonly lockedSecretService?: boolean;
  /** Secret Service setPassword throws. */
  readonly secretServiceWriteFails?: boolean;
  /** Secret Service accepts setPassword, but the next read returns another value or nothing. */
  readonly readBack?: 'mismatch' | 'missing';
  /** Called before every Secret Service read, with the 1-based read count. May throw. */
  readonly beforeSecretServiceRead?: (count: number, store: Map<string, string>) => void;
  /** The kernel keyring getPassword throws. */
  readonly kernelReadFails?: boolean;
  /** The kernel keyring deletePassword throws. */
  readonly kernelDeleteFails?: boolean;
}

export interface FakeKeyring {
  readonly module: { readonly Entry: new (service: string, account: string, options?: EntryOptions) => unknown };
  readonly stores: Readonly<Record<FakeStore, Map<string, string>>>;
  readonly constructed: ReadonlyArray<FakeStore | undefined>;
  readonly calls: readonly string[];
}

interface EntryOptions {
  readonly linux?: { readonly store?: FakeStore };
}

// -- Constants ---

export const KEY = 'paperwall/wallet-private-key';
export const LOCKED_ERROR = 'Collection is locked';
export const READ_BACK_MISMATCH = 'another-writer-key';

// -- Public API ---

/**
 * Fake @napi-rs/keyring 2.x with the two Linux stores kept apart. Like the
 * real library, pinning an Entry to an unavailable store throws in the
 * constructor; without a store option the real library picks Secret Service
 * and silently falls back to the kernel keyring, which is cleared on reboot.
 */
export function fakeKeyring(options: FakeKeyringOptions): FakeKeyring {
  const stores: Record<FakeStore, Map<string, string>> = {
    'secret-service': new Map<string, string>(),
    keyutils: new Map<string, string>(),
  };
  const constructed: Array<FakeStore | undefined> = [];
  const calls: string[] = [];
  let secretServiceReads = 0;
  let pendingReadBack = false;

  function fail(op: string, store: FakeStore): void {
    if (store === 'secret-service' && options.lockedSecretService) throw new Error(LOCKED_ERROR);
    if (store === 'secret-service' && op === 'set' && options.secretServiceWriteFails) {
      throw new Error('Write refused');
    }
    if (store === 'keyutils' && op === 'get' && options.kernelReadFails) throw new Error('Operation not permitted');
    if (store === 'keyutils' && op === 'delete' && options.kernelDeleteFails) throw new Error('Permission denied');
  }

  class Entry {
    private readonly store: FakeStore;
    private readonly key: string;

    constructor(service: string, account: string, entryOptions?: EntryOptions) {
      const requested = entryOptions?.linux?.store;
      constructed.push(requested);
      if (requested === 'secret-service' && !options.secretService) {
        throw new Error('Platform failure: Secret Service is not available');
      }
      if (requested === 'keyutils' && options.kernelKeyring === false) {
        throw new Error('Platform failure: kernel keyring is not available');
      }
      this.store = requested ?? (options.secretService ? 'secret-service' : 'keyutils');
      this.key = `${service}/${account}`;
    }

    setPassword(password: string): void {
      calls.push(`set:${this.store}`);
      fail('set', this.store);
      stores[this.store].set(this.key, password);
      if (this.store === 'secret-service' && options.readBack) pendingReadBack = true;
    }

    getPassword(): string | null {
      calls.push(`get:${this.store}`);
      fail('get', this.store);
      if (this.store === 'secret-service') {
        secretServiceReads += 1;
        options.beforeSecretServiceRead?.(secretServiceReads, stores['secret-service']);
        if (pendingReadBack) {
          pendingReadBack = false;
          return options.readBack === 'mismatch' ? READ_BACK_MISMATCH : null;
        }
      }
      return stores[this.store].get(this.key) ?? null;
    }

    deletePassword(): boolean {
      calls.push(`delete:${this.store}`);
      fail('delete', this.store);
      return stores[this.store].delete(this.key);
    }
  }

  return { module: { Entry }, stores, constructed, calls };
}

/** Load keychain.js with the given fake as @napi-rs/keyring and fresh caches. */
export async function loadKeychainWith(fake: FakeKeyring) {
  vi.doMock('@napi-rs/keyring', () => fake.module);
  const keychain = await import('../../keychain.js');
  keychain.resetKeychainAdapterCache();
  keychain.resetKeychainAvailabilityCache();
  const adapter = await keychain.loadKeychainAdapter();
  if (!adapter) throw new Error('adapter expected');
  return { keychain, adapter };
}

/** Everything written to the mocked process.stderr.write so far. */
export function stderrOutput(): string {
  return vi.mocked(process.stderr.write).mock.calls.map((call) => String(call[0])).join('');
}

/** Pin process.platform (and a D-Bus address on Linux); returns a restore function. */
export function pinPlatform(platform: NodeJS.Platform): () => void {
  const originalPlatform = process.platform;
  const originalDbus = process.env['DBUS_SESSION_BUS_ADDRESS'];
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  process.env['DBUS_SESSION_BUS_ADDRESS'] = 'unix:path=/run/user/1000/bus';
  return () => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
    if (originalDbus === undefined) {
      delete process.env['DBUS_SESSION_BUS_ADDRESS'];
    } else {
      process.env['DBUS_SESSION_BUS_ADDRESS'] = originalDbus;
    }
  };
}
