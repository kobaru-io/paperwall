// ── Payment History ──────────────────────────────────────────────
// Persists payment records in chrome.storage.local.
// Records are stored most-recent-first, capped at 1000 entries.
// Every write goes through one in-module queue so concurrent
// read-modify-write cycles cannot overwrite each other.

const STORAGE_KEY = 'paymentHistory';
const RECORDING_KEY = 'historyRecordingEnabled';
const MAX_RECORDS = 1000;

// ── Types ────────────────────────────────────────────────────────

export interface PaymentRecord {
  requestId: string;
  origin: string;
  url: string;
  amount: string;
  formattedAmount: string;
  network: string;
  asset: string;
  from: string;
  to: string;
  txHash: string;
  status: 'pending' | 'confirmed' | 'failed';
  timestamp: number;
  settledAt?: number;
  error?: string;
}

// ── Write Queue ──────────────────────────────────────────────────

let writeQueue: Promise<void> = Promise.resolve();

function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(task);
  writeQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

// ── Public API ───────────────────────────────────────────────────

/**
 * Adds a payment record to the beginning of the history.
 * Caps total records at 1000 (oldest dropped).
 * Does nothing when the reader has turned history recording off.
 */
export function addPayment(record: PaymentRecord): Promise<void> {
  return enqueueWrite(async () => {
    const data = await chrome.storage.local.get([STORAGE_KEY, RECORDING_KEY]);
    if (data[RECORDING_KEY] === false) return;

    const existing = (data[STORAGE_KEY] as PaymentRecord[] | undefined) ?? [];
    const updated = [record, ...existing].slice(0, MAX_RECORDS);

    await chrome.storage.local.set({ [STORAGE_KEY]: updated });
  });
}

/**
 * Updates the status of a payment record by requestId.
 * Does nothing when no record has that requestId (cleared or never recorded).
 */
export function updatePaymentStatus(
  requestId: string,
  status: 'confirmed' | 'failed',
  fields: { txHash?: string; settledAt?: number; error?: string },
): Promise<void> {
  return enqueueWrite(async () => {
    const data = await chrome.storage.local.get(STORAGE_KEY);
    const records = (data[STORAGE_KEY] as PaymentRecord[] | undefined) ?? [];

    if (!records.some((record) => record.requestId === requestId)) return;

    const updated = records.map((record) =>
      record.requestId === requestId
        ? { ...record, status, ...fields }
        : record,
    );

    await chrome.storage.local.set({ [STORAGE_KEY]: updated });
  });
}

/**
 * Deletes every saved payment record. Only the history key is removed:
 * wallet, auto-pay rules and budget counters are left untouched.
 */
export function clearHistory(): Promise<void> {
  return enqueueWrite(() => chrome.storage.local.remove(STORAGE_KEY));
}

/**
 * Returns whether new payments are recorded. Defaults to true when unset.
 */
export async function isHistoryRecordingEnabled(): Promise<boolean> {
  const data = await chrome.storage.local.get(RECORDING_KEY);
  return data[RECORDING_KEY] !== false;
}

/**
 * Turns recording of future payments on or off. Existing records are kept.
 */
export function setHistoryRecordingEnabled(enabled: boolean): Promise<void> {
  return enqueueWrite(() => chrome.storage.local.set({ [RECORDING_KEY]: enabled }));
}

/**
 * Retrieves payment history with pagination.
 * @param limit Maximum number of records to return (default 10).
 * @param offset Number of records to skip from the beginning (default 0).
 */
export async function getHistory(
  limit = 10,
  offset = 0,
): Promise<PaymentRecord[]> {
  const data = await chrome.storage.local.get(STORAGE_KEY);
  const records = (data[STORAGE_KEY] as PaymentRecord[] | undefined) ?? [];

  return records.slice(offset, offset + limit);
}
