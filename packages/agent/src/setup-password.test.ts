import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import select from '@inquirer/select';
import password from '@inquirer/password';
import { createWallet } from './wallet.js';
import { runSetup } from './setup.js';

// Mock inquirer modules before importing setup
vi.mock('@inquirer/select', () => ({ default: vi.fn() }));
vi.mock('@inquirer/input', () => ({ default: vi.fn() }));
vi.mock('@inquirer/password', () => ({ default: vi.fn() }));
vi.mock('@inquirer/confirm', () => ({ default: vi.fn() }));

vi.mock('./wallet.js', () => ({
  createWallet: vi.fn(),
  importWallet: vi.fn(),
  getKeyStorage: vi.fn().mockReturnValue('file'),
}));

vi.mock('./keychain.js', () => ({
  detectKeychainAvailability: () => Promise.resolve({ available: false }),
}));

vi.mock('./storage.js', () => ({
  readJsonFile: vi.fn().mockReturnValue(undefined),
  getConfigDir: vi.fn().mockReturnValue('/tmp/test/.paperwall'),
  readJsonlFile: vi.fn().mockReturnValue([]),
  writeJsonFile: vi.fn(),
  appendJsonlFile: vi.fn(),
}));

// -- Password storage in setup ---

describe('setup wallet with password storage', () => {
  const selectFn = vi.mocked(select);
  const passwordFn = vi.mocked(password);

  beforeEach(() => {
    selectFn.mockReset();
    passwordFn.mockReset();
    vi.mocked(createWallet).mockReset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    selectFn.mockResolvedValueOnce('create');
    selectFn.mockResolvedValueOnce('password'); // storage choice
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('masks both password prompts with Ctrl+T reveal turned off', async () => {
    passwordFn.mockResolvedValueOnce('correct horse battery staple');
    passwordFn.mockResolvedValueOnce('correct horse battery staple');
    vi.mocked(createWallet).mockResolvedValueOnce({
      address: '0x1234567890abcdef1234567890abcdef12345678',
      network: 'eip155:324705682',
      storagePath: '/tmp/test/.paperwall/wallet.json',
    });

    await runSetup({ skipAi: true, skipBudget: true, force: true });

    expect(passwordFn).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ message: 'Encryption password:', toggleMask: false }),
    );
    expect(passwordFn).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ message: 'Confirm password:', toggleMask: false }),
    );
    expect(createWallet).toHaveBeenCalledWith({
      force: true,
      keychain: false,
      mode: 'password',
      modeInput: 'correct horse battery staple',
    });
  });

  it('rejects mismatched passwords', async () => {
    passwordFn.mockResolvedValueOnce('first password');
    passwordFn.mockResolvedValueOnce('second password');

    await expect(runSetup({ skipAi: true, skipBudget: true, force: true })).rejects.toThrow(
      'Passwords do not match.',
    );
    expect(createWallet).not.toHaveBeenCalled();
  });

  it('requires a password', async () => {
    passwordFn.mockResolvedValueOnce('');

    await expect(runSetup({ skipAi: true, skipBudget: true, force: true })).rejects.toThrow(
      'Password is required',
    );
    expect(passwordFn).toHaveBeenCalledOnce();
    expect(createWallet).not.toHaveBeenCalled();
  });
});
