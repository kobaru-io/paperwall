import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createStorageMock } from './helpers/storage-mock.js';
import {
  describeNetworkProblem,
  readNetworkPreference,
  setNetworkPreference,
} from '../src/shared/network-preference.js';

const local = createStorageMock();
vi.stubGlobal('chrome', { storage: { local } });

describe('network preference storage', () => {
  beforeEach(() => local._reset());

  it('tells absent and valid apart', async () => {
    expect(await readNetworkPreference()).toEqual({ status: 'absent' });

    await setNetworkPreference({ order: ['base'], fallback: false });

    expect(local._getStore()).toEqual({ networkPreference: { order: ['base'], fallback: false } });
    expect(await readNetworkPreference()).toEqual({
      status: 'valid',
      preference: { order: ['base'], fallback: false },
    });
  });

  it.each([
    null,
    'base',
    ['base'],
    {},
    { order: ['base'] },
    { order: ['base'], fallback: 'yes' },
    { order: [], fallback: true },
    { order: 'base', fallback: true },
    { order: ['solana'], fallback: true },
    { order: ['base', 'base'], fallback: true },
  ])('reads %j as invalid', async (value) => {
    await local.set({ networkPreference: value });
    expect(await readNetworkPreference()).toMatchObject({ status: 'invalid' });
  });

  it('does not store an invalid preference', async () => {
    for (const value of [undefined, 'base', { order: ['solana'], fallback: true }]) {
      await expect(setNetworkPreference(value)).rejects.toThrow('Invalid network preference');
    }
    expect(local._getStore()).toEqual({});
  });

  it('stores only the two known fields', async () => {
    await setNetworkPreference({ order: ['skale'], fallback: true, other: 1 });
    expect(local._getStore()).toEqual({ networkPreference: { order: ['skale'], fallback: true } });
  });

  it('goes back to automatic with null, even from an invalid value', async () => {
    await local.set({ networkPreference: 'broken', wallet: 'kept' });
    expect(await setNetworkPreference(null)).toBeNull();
    expect(local._getStore()).toEqual({ wallet: 'kept' });
  });

  it('explains each problem to the reader', () => {
    expect(describeNetworkProblem('not_accepted', { order: ['base'], fallback: false }))
      .toBe("This site doesn't accept Base, your preferred network.");
    expect(describeNetworkProblem('invalid_preference')).toContain('Settings');
  });
});
