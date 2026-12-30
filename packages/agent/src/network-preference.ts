import * as fs from 'node:fs';
import * as path from 'node:path';
import { getConfigDir, writeJsonFile } from './storage.js';
import { NETWORK_FAMILIES, isNetworkFamily } from './networks.js';
import type { NetworkFamily } from './networks.js';

// -- Constants ---

const PREFERENCE_FILENAME = 'network.json';

/** Commands that change the preference, for error messages. */
export const NETWORK_PREFERENCE_HINT =
  `Change it with "paperwall network prefer <${NETWORK_FAMILIES.join('|')}>", ` +
  'or go back to automatic with "paperwall network reset".';

// -- Types ---

export interface NetworkPreference {
  /** Chosen families, best first. The ones left out come after, when `fallback` is on. */
  readonly order: readonly NetworkFamily[];
  /** Whether families outside `order` may be used. */
  readonly fallback: boolean;
}

/** network.json as read from disk. */
export type StoredNetworkPreference =
  | { readonly status: 'absent' }
  | { readonly status: 'valid'; readonly preference: NetworkPreference }
  /** `problem` says what is wrong, as the end of a sentence about the file. */
  | { readonly status: 'invalid'; readonly problem: string };

// -- Public API ---

/** Read the stored preference without throwing, so that callers can refuse to pay when it is invalid. */
export function readNetworkPreference(): StoredNetworkPreference {
  let content: string;
  try {
    const file = getPreferencePath();
    // lstat sees a dangling symlink, which reading would report as a missing file
    if (!fs.lstatSync(file, { throwIfNoEntry: false })) return { status: 'absent' };
    content = fs.readFileSync(file, 'utf-8');
  } catch {
    return { status: 'invalid', problem: 'it cannot be read' };
  }

  // Parsed here because readJsonFile returns null both for a missing file and for "null"
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return { status: 'invalid', problem: 'it is not valid JSON' };
  }
  return validatePreference(value);
}

/**
 * Store a preference in place of the current one, even if that one is invalid.
 *
 * @throws If the order is empty or repeats a family, or if the file cannot be written
 */
export function setNetworkPreference(order: readonly NetworkFamily[], fallback: boolean): void {
  const result = validatePreference({ order, fallback });
  if (result.status === 'invalid') {
    throw new Error(`Invalid network preference: ${result.problem}`);
  }

  // Renamed into place, so that a running server never reads a missing or partial file
  const temporary = `${PREFERENCE_FILENAME}.${process.pid}.tmp`;
  const temporaryPath = path.join(getConfigDir(), temporary);
  try {
    writeJsonFile(temporary, { order, fallback });
    fs.renameSync(temporaryPath, getPreferencePath());
  } finally {
    // Only still there when something failed
    fs.rmSync(temporaryPath, { force: true });
  }
}

/** Go back to the automatic choice. Does nothing when there is no preference. */
export function clearNetworkPreference(): void {
  fs.rmSync(getPreferencePath(), { force: true });
}

export function describeInvalidNetworkPreference(problem: string): string {
  return `Stored network preference is invalid (~/.paperwall/${PREFERENCE_FILENAME}): ${problem}. ${NETWORK_PREFERENCE_HINT}`;
}

// -- Internal Helpers ---

function getPreferencePath(): string {
  return path.join(getConfigDir(), PREFERENCE_FILENAME);
}

function validatePreference(value: unknown): StoredNetworkPreference {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { status: 'invalid', problem: 'it is not a JSON object' };
  }
  const { order, fallback } = value as { readonly order?: unknown; readonly fallback?: unknown };
  if (!isFamilyOrder(order)) {
    return { status: 'invalid', problem: `"order" must list one or more of ${NETWORK_FAMILIES.join(', ')}, without repeats` };
  }
  if (typeof fallback !== 'boolean') {
    return { status: 'invalid', problem: '"fallback" must be true or false' };
  }
  return { status: 'valid', preference: { order, fallback } };
}

function isFamilyOrder(value: unknown): value is readonly NetworkFamily[] {
  return Array.isArray(value)
    && value.length > 0
    && value.every(isNetworkFamily)
    && new Set(value).size === value.length;
}
