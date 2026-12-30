import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  readNetworkPreference,
  setNetworkPreference,
  clearNetworkPreference,
  describeInvalidNetworkPreference,
} from './network-preference.js';
import type { NetworkFamily } from './networks.js';

let home: string;
let file: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'paperwall-preference-'));
  vi.stubEnv('HOME', home);
  fs.mkdirSync(path.join(home, '.paperwall'));
  file = path.join(home, '.paperwall', 'network.json');
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('readNetworkPreference', () => {
  it('reports a missing file as absent', () => {
    expect(readNetworkPreference()).toEqual({ status: 'absent' });
  });

  it.each([
    { order: ['base'], fallback: true },
    { order: ['skale'], fallback: false },
    { order: ['base', 'skale'], fallback: true },
  ])('reads %j', (preference) => {
    fs.writeFileSync(file, JSON.stringify(preference));
    expect(readNetworkPreference()).toEqual({ status: 'valid', preference });
  });

  it.each([
    ['', 'not valid JSON'],
    ['{"order":', 'not valid JSON'],
    ['null', 'not a JSON object'],
    ['["base"]', 'not a JSON object'],
    ['"base"', 'not a JSON object'],
    ['{}', '"order"'],
    ['{"order":"base","fallback":true}', '"order"'],
    ['{"order":[],"fallback":true}', '"order"'],
    ['{"order":["solana"],"fallback":true}', '"order"'],
    ['{"order":["Base"],"fallback":true}', '"order"'],
    ['{"order":["base",null],"fallback":true}', '"order"'],
    ['{"order":["base","base"],"fallback":true}', '"order"'],
    ['{"order":["base"]}', '"fallback"'],
    ['{"order":["base"],"fallback":"false"}', '"fallback"'],
    ['{"order":["base"],"fallback":null}', '"fallback"'],
  ])('reports %j as invalid', (content, problem) => {
    fs.writeFileSync(file, content);
    expect(readNetworkPreference()).toEqual({ status: 'invalid', problem: expect.stringContaining(problem) });
  });

  it('reports a file that cannot be read as invalid', () => {
    fs.mkdirSync(file);
    expect(readNetworkPreference()).toEqual({ status: 'invalid', problem: expect.stringContaining('cannot be read') });
  });

  it('reports a dangling symlink as invalid, until the preference is set or cleared', () => {
    const target = path.join(home, 'missing.json');
    fs.symlinkSync(target, file);
    expect(readNetworkPreference()).toEqual({ status: 'invalid', problem: expect.stringContaining('cannot be read') });
    clearNetworkPreference();
    expect(readNetworkPreference()).toEqual({ status: 'absent' });

    fs.symlinkSync(target, file);
    setNetworkPreference(['base'], true);
    expect(readNetworkPreference()).toMatchObject({ status: 'valid' });
    expect(fs.existsSync(target)).toBe(false);
  });
});

describe('setNetworkPreference', () => {
  it('writes both fields to a file only the user can read', () => {
    const preference = { order: ['base'], fallback: true };
    setNetworkPreference(['base'], true);
    expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toEqual(preference);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(path.dirname(file))).toEqual(['network.json']);
  });

  it('replaces the stored preference instead of merging with it', () => {
    setNetworkPreference(['base'], false);
    setNetworkPreference(['skale'], true);
    expect(readNetworkPreference()).toEqual({ status: 'valid', preference: { order: ['skale'], fallback: true } });
  });

  it('replaces an invalid file, whatever its permissions', () => {
    fs.writeFileSync(file, 'broken', { mode: 0o444 });
    setNetworkPreference(['base'], false);
    expect(readNetworkPreference()).toEqual({ status: 'valid', preference: { order: ['base'], fallback: false } });
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it('leaves no temporary file behind when it fails', () => {
    fs.mkdirSync(file);
    expect(() => setNetworkPreference(['base'], true)).toThrow();
    expect(fs.readdirSync(path.dirname(file))).toEqual(['network.json']);
  });

  it.each<{ order: NetworkFamily[] }>([{ order: [] }, { order: ['base', 'base'] }])('refuses $order and keeps the stored file', ({ order }) => {
    setNetworkPreference(['skale'], true);
    expect(() => setNetworkPreference(order, true)).toThrow('"order"');
    expect(readNetworkPreference()).toEqual({ status: 'valid', preference: { order: ['skale'], fallback: true } });
  });
});

describe('clearNetworkPreference', () => {
  it.each(['{"order":["base"],"fallback":true}', 'broken'])('removes the file with %j', (content) => {
    fs.writeFileSync(file, content);
    clearNetworkPreference();
    expect(readNetworkPreference()).toEqual({ status: 'absent' });
  });

  it('accepts that there is no file', () => {
    expect(() => clearNetworkPreference()).not.toThrow();
  });
});

it('says how to fix an invalid file', () => {
  const message = describeInvalidNetworkPreference('it is not valid JSON');
  expect(message).toContain('~/.paperwall/network.json');
  expect(message).toContain('it is not valid JSON');
  expect(message).toContain('paperwall network prefer <skale|base>');
  expect(message).toContain('paperwall network reset');
});
