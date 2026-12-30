import { NETWORK_FAMILIES, NETWORK_FAMILY_NAMES, type NetworkFamily } from './constants.js';

// ── Preferred Network ────────────────────────────────────────────
// Which network families the reader wants to pay with. Kept in
// chrome.storage.local; without the key, networks are chosen automatically.

const STORAGE_KEY = 'networkPreference';

// ── Types ────────────────────────────────────────────────────────

export interface NetworkPreference {
  /** Chosen families, best first. The ones left out come after, when `fallback` is on. */
  readonly order: readonly NetworkFamily[];
  /** Whether families outside `order` may be used. */
  readonly fallback: boolean;
}

interface InvalidNetworkPreference {
  readonly status: 'invalid';
  /** What is wrong with the value, for the console and error messages. */
  readonly problem: string;
}

interface ValidNetworkPreference {
  readonly status: 'valid';
  readonly preference: NetworkPreference;
}

/** The preference as found in storage. */
export type StoredNetworkPreference =
  | { readonly status: 'absent' }
  | ValidNetworkPreference
  | InvalidNetworkPreference;

/** Why the preference leaves a page without any network to pay on. */
export type NetworkProblem = 'not_accepted' | 'invalid_preference';

// ── Public API ───────────────────────────────────────────────────

/** Read the stored preference. An invalid one is reported, so that callers can refuse to pay. */
export async function readNetworkPreference(): Promise<StoredNetworkPreference> {
  const { [STORAGE_KEY]: value } = await chrome.storage.local.get(STORAGE_KEY);
  return value === undefined ? { status: 'absent' } : validatePreference(value);
}

/**
 * Store a preference in place of the current one, even if that one is invalid.
 * `null` goes back to the automatic choice.
 *
 * @throws If the value is not a valid preference
 */
export async function setNetworkPreference(value: unknown): Promise<NetworkPreference | null> {
  if (value === null) {
    await chrome.storage.local.remove(STORAGE_KEY);
    return null;
  }
  const result = validatePreference(value);
  if (result.status === 'invalid') {
    throw new Error(`Invalid network preference: ${result.problem}`);
  }
  await chrome.storage.local.set({ [STORAGE_KEY]: result.preference });
  return result.preference;
}

/** Whether a value from the popup is the given preference. No value means automatic. */
export function isSamePreference(value: unknown, current: NetworkPreference | undefined): boolean {
  if (value === undefined || value === null) return current === undefined;
  const result = validatePreference(value);
  return result.status === 'valid'
    && result.preference.fallback === current?.fallback
    && result.preference.order.join() === current.order.join();
}

/** What the reader is told when the prompt no longer matches what would be paid. */
export const PAGE_CHANGED_MESSAGE =
  'This page changed. Open Paperwall again to see what you are paying for.';

/** For a page with a payment signed for a real network, which stays valid for some minutes. */
export const REAL_PAYMENT_WARNING =
  'An earlier payment for this page may still go through for up to 10 minutes. Check your balance before paying again.';

/** What the reader is told when the preference leaves nothing to pay with. */
export function describeNetworkProblem(problem: NetworkProblem, preference?: NetworkPreference): string {
  if (problem === 'invalid_preference' || !preference) {
    return 'Your preferred network could not be read. Choose it again in Settings.';
  }
  const names = preference.order.map((family) => NETWORK_FAMILY_NAMES[family]).join(' or ');
  return `This site doesn't accept ${names}, your preferred network.`;
}

// ── Internal Helpers ─────────────────────────────────────────────

function validatePreference(value: unknown): ValidNetworkPreference | InvalidNetworkPreference {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { status: 'invalid', problem: 'it is not an object' };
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
    && value.every((family) => (NETWORK_FAMILIES as readonly unknown[]).includes(family))
    && new Set(value).size === value.length;
}
