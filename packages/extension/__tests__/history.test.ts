import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createStorageMock } from './helpers/storage-mock.js';

// ── Chrome Storage Mock ────────────────────────────────────────────

const localStorageMock = createStorageMock();

vi.stubGlobal('chrome', {
  storage: {
    local: localStorageMock,
  },
});

import {
  addPayment,
  clearHistory,
  getHistory,
  isHistoryRecordingEnabled,
  setHistoryRecordingEnabled,
  updatePaymentStatus,
  type PaymentRecord,
} from '../src/background/history.js';

// ── Interleaving Helpers ───────────────────────────────────────────

const heldGetReleases: Array<() => void> = [];

interface HeldGet {
  /** Resolves once the paused write has read storage. */
  readonly reached: Promise<void>;
  /** Lets the paused write continue to its write step. */
  readonly release: () => void;
}

/**
 * Makes the next chrome.storage.local.get call read the store immediately
 * but return that snapshot only after release() runs. This reproduces a
 * write paused between its read and its write.
 */
function holdNextGet(): HeldGet {
  let release: () => void = () => undefined;
  let markReached: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const reached = new Promise<void>((resolve) => { markReached = resolve; });
  heldGetReleases.push(release);
  const realGet = localStorageMock.get.getMockImplementation();
  if (!realGet) throw new Error('storage mock get has no implementation');
  localStorageMock.get.mockImplementationOnce(async (keys?: string | string[] | null) => {
    const snapshot = await realGet(keys);
    markReached();
    await gate;
    return snapshot;
  });
  return { reached, release };
}

// ── Tests ──────────────────────────────────────────────────────────

describe('history', () => {
  beforeEach(() => {
    localStorageMock._reset();
    vi.clearAllMocks();
  });

  afterEach(() => {
    for (const release of heldGetReleases.splice(0)) release();
  });

  function makeRecord(overrides?: Partial<PaymentRecord>): PaymentRecord {
    return {
      requestId: crypto.randomUUID(),
      origin: 'https://example.com',
      url: 'https://example.com/article',
      amount: '10000',
      formattedAmount: '0.01',
      network: 'eip155:324705682',
      asset: 'USDC',
      from: '0xsender',
      to: '0xreceiver',
      txHash: '0xdeadbeef',
      status: 'confirmed',
      timestamp: Date.now(),
      ...overrides,
    };
  }

  describe('addPayment', () => {
    it('appends a record to storage', async () => {
      const record = makeRecord();
      await addPayment(record);

      const store = localStorageMock._getStore();
      const records = store['paymentHistory'] as PaymentRecord[];
      expect(records).toHaveLength(1);
      expect(records[0]!.requestId).toBe(record.requestId);
    });

    it('prepends new records (most recent first)', async () => {
      const record1 = makeRecord({ requestId: 'first', timestamp: 1000 });
      const record2 = makeRecord({ requestId: 'second', timestamp: 2000 });

      await addPayment(record1);
      await addPayment(record2);

      const store = localStorageMock._getStore();
      const records = store['paymentHistory'] as PaymentRecord[];
      expect(records).toHaveLength(2);
      expect(records[0]!.requestId).toBe('second');
      expect(records[1]!.requestId).toBe('first');
    });
  });

  describe('getHistory', () => {
    it('returns most recent records with default limit', async () => {
      // Add 3 records
      for (let i = 0; i < 3; i++) {
        await addPayment(
          makeRecord({ requestId: `r-${i}`, timestamp: i * 1000 }),
        );
      }

      const result = await getHistory(10, 0);
      expect(result).toHaveLength(3);
      // Most recent first
      expect(result[0]!.requestId).toBe('r-2');
    });

    it('respects limit parameter', async () => {
      for (let i = 0; i < 5; i++) {
        await addPayment(makeRecord({ requestId: `r-${i}` }));
      }

      const result = await getHistory(2, 0);
      expect(result).toHaveLength(2);
    });

    it('respects offset parameter for pagination', async () => {
      for (let i = 0; i < 5; i++) {
        await addPayment(
          makeRecord({ requestId: `r-${i}`, timestamp: i * 1000 }),
        );
      }

      const result = await getHistory(2, 2);
      expect(result).toHaveLength(2);
      // Records are [r-4, r-3, r-2, r-1, r-0] (most recent first)
      // offset 2, limit 2 should give [r-2, r-1]
      expect(result[0]!.requestId).toBe('r-2');
      expect(result[1]!.requestId).toBe('r-1');
    });

    it('returns empty array when no records', async () => {
      const result = await getHistory(10, 0);
      expect(result).toEqual([]);
    });
  });

  describe('updatePaymentStatus', () => {
    it('should store payment with pending status', async () => {
      await addPayment(makeRecord({ status: 'pending', txHash: '' }));
      const history = await getHistory();
      expect(history[0]!.status).toBe('pending');
    });

    it('should update payment status to confirmed', async () => {
      const record = makeRecord({ status: 'pending', txHash: '' });
      await addPayment(record);
      await updatePaymentStatus(record.requestId, 'confirmed', { txHash: '0xabc', settledAt: Date.now() });
      const history = await getHistory();
      expect(history[0]!.status).toBe('confirmed');
      expect(history[0]!.txHash).toBe('0xabc');
    });

    it('should update payment status to failed', async () => {
      const record = makeRecord({ status: 'pending', txHash: '' });
      await addPayment(record);
      await updatePaymentStatus(record.requestId, 'failed', { error: 'Settlement timeout' });
      const history = await getHistory();
      expect(history[0]!.status).toBe('failed');
      expect(history[0]!.error).toBe('Settlement timeout');
    });
  });

  describe('cap at 1000 records', () => {
    it('drops oldest records when cap is exceeded', async () => {
      // Pre-populate with 1000 records
      const records: PaymentRecord[] = [];
      for (let i = 0; i < 1000; i++) {
        records.push(
          makeRecord({ requestId: `old-${i}`, timestamp: i }),
        );
      }
      // Manually set storage to simulate full history
      await localStorageMock.set({ paymentHistory: records });

      // Add one more
      await addPayment(
        makeRecord({ requestId: 'newest', timestamp: 999999 }),
      );

      const store = localStorageMock._getStore();
      const storedRecords = store['paymentHistory'] as PaymentRecord[];
      expect(storedRecords).toHaveLength(1000);
      // Newest should be first
      expect(storedRecords[0]!.requestId).toBe('newest');
      // The very last original record (old-999) should have been dropped
      const hasDropped = storedRecords.some(
        (r) => r.requestId === 'old-999',
      );
      expect(hasDropped).toBe(false);
    });
  });

  describe('write serialization', () => {
    it('keeps both records when two payments are added concurrently', async () => {
      await Promise.all([
        addPayment(makeRecord({ requestId: 'a' })),
        addPayment(makeRecord({ requestId: 'b' })),
      ]);

      const records = localStorageMock._getStore()['paymentHistory'] as PaymentRecord[];
      expect(records.map((r) => r.requestId).sort()).toEqual(['a', 'b']);
    });

    it('keeps the add when a status update runs at the same time', async () => {
      await addPayment(makeRecord({ requestId: 'pending-1', status: 'pending', txHash: '' }));

      const held = holdNextGet();
      const update = updatePaymentStatus('pending-1', 'confirmed', { txHash: '0xabc' });
      await held.reached;
      const add = addPayment(makeRecord({ requestId: 'new-1' }));
      held.release();
      await Promise.all([update, add]);

      const records = localStorageMock._getStore()['paymentHistory'] as PaymentRecord[];
      expect(records.map((r) => r.requestId).sort()).toEqual(['new-1', 'pending-1']);
      expect(records.find((r) => r.requestId === 'pending-1')!.status).toBe('confirmed');
    });

    it('runs later writes after a write fails', async () => {
      localStorageMock.set.mockRejectedValueOnce(new Error('quota exceeded'));

      await expect(addPayment(makeRecord({ requestId: 'lost' }))).rejects.toThrow('quota exceeded');
      await addPayment(makeRecord({ requestId: 'kept' }));

      const records = localStorageMock._getStore()['paymentHistory'] as PaymentRecord[];
      expect(records.map((r) => r.requestId)).toEqual(['kept']);
    });
  });

  describe('clearHistory', () => {
    it('removes only the paymentHistory key', async () => {
      await localStorageMock.set({
        wallet: { address: '0xabc', encryptedKey: 'k', keySalt: 's', keyIv: 'i' },
        autoPayRules: { dailySpentRaw: '150000', monthlySpentRaw: '900000', sites: {} },
        historyRecordingEnabled: true,
      });
      await addPayment(makeRecord());
      await addPayment(makeRecord());

      await clearHistory();

      const store = localStorageMock._getStore();
      expect('paymentHistory' in store).toBe(false);
      expect(store['wallet']).toEqual({ address: '0xabc', encryptedKey: 'k', keySalt: 's', keyIv: 'i' });
      expect(store['autoPayRules']).toEqual({ dailySpentRaw: '150000', monthlySpentRaw: '900000', sites: {} });
      expect(store['historyRecordingEnabled']).toBe(true);
      expect(localStorageMock.remove).toHaveBeenCalledWith('paymentHistory');
      expect(localStorageMock.clear).not.toHaveBeenCalled();
    });

    it('stays cleared when a pending status update was mid-write', async () => {
      await addPayment(makeRecord({ requestId: 'in-flight', status: 'pending', txHash: '' }));

      const held = holdNextGet();
      const update = updatePaymentStatus('in-flight', 'confirmed', { txHash: '0xabc', settledAt: 1 });
      await held.reached;
      const clear = clearHistory();
      held.release();
      await Promise.all([update, clear]);

      expect('paymentHistory' in localStorageMock._getStore()).toBe(false);
      expect(await getHistory()).toEqual([]);
    });

    it('keeps a payment added after the clear', async () => {
      await addPayment(makeRecord({ requestId: 'old' }));

      const held = holdNextGet();
      const addRacing = addPayment(makeRecord({ requestId: 'racing' }));
      await held.reached;
      const clear = clearHistory();
      const addAfterClear = addPayment(makeRecord({ requestId: 'after-clear' }));
      held.release();
      await Promise.all([addRacing, clear, addAfterClear]);

      const records = localStorageMock._getStore()['paymentHistory'] as PaymentRecord[];
      expect(records.map((r) => r.requestId)).toEqual(['after-clear']);
    });
  });

  describe('updatePaymentStatus on missing records', () => {
    it('does not recreate the history key after a clear', async () => {
      await addPayment(makeRecord({ requestId: 'gone', status: 'pending', txHash: '' }));
      await clearHistory();

      await updatePaymentStatus('gone', 'failed', { error: 'Settlement timeout' });

      expect('paymentHistory' in localStorageMock._getStore()).toBe(false);
      expect(localStorageMock.set).not.toHaveBeenCalledWith({ paymentHistory: [] });
    });
  });

  describe('history recording setting', () => {
    it('is enabled by default', async () => {
      expect(await isHistoryRecordingEnabled()).toBe(true);
    });

    it.each([
      { label: '0', value: 0 },
      { label: "''", value: '' },
      { label: "'false'", value: 'false' },
      { label: 'null', value: null },
    ])('stays enabled when the stored value is $label (only literal false disables)', async ({ value }) => {
      await localStorageMock.set({ historyRecordingEnabled: value });

      expect(await isHistoryRecordingEnabled()).toBe(true);

      await addPayment(makeRecord({ requestId: 'saved' }));

      const history = await getHistory();
      expect(history.map((r) => r.requestId)).toEqual(['saved']);
    });

    it('applies the setting change in queue order after earlier writes', async () => {
      const held = holdNextGet();
      const firstAdd = addPayment(makeRecord({ requestId: 'first' }));
      await held.reached;
      const queuedAdd = addPayment(makeRecord({ requestId: 'queued' }));
      const toggle = setHistoryRecordingEnabled(false);
      held.release();
      await Promise.all([firstAdd, queuedAdd, toggle]);

      const history = await getHistory();
      expect(history.map((r) => r.requestId)).toEqual(['queued', 'first']);
      expect(await isHistoryRecordingEnabled()).toBe(false);
    });

    it('skips an add queued after the setting change while an earlier write is still running', async () => {
      await addPayment(makeRecord({ requestId: 'pending-1', status: 'pending', txHash: '' }));

      const held = holdNextGet();
      const update = updatePaymentStatus('pending-1', 'confirmed', { txHash: '0xabc' });
      await held.reached;
      const toggle = setHistoryRecordingEnabled(false);
      const lateAdd = addPayment(makeRecord({ requestId: 'late' }));
      held.release();
      await Promise.all([update, toggle, lateAdd]);

      const history = await getHistory();
      expect(history.map((r) => r.requestId)).not.toContain('late');
      expect(history.map((r) => r.requestId)).toEqual(['pending-1']);
      expect(await isHistoryRecordingEnabled()).toBe(false);
    });

    it('skips new records while recording is off', async () => {
      await setHistoryRecordingEnabled(false);

      await addPayment(makeRecord({ requestId: 'not-saved' }));

      expect(await isHistoryRecordingEnabled()).toBe(false);
      expect(await getHistory()).toEqual([]);
      expect('paymentHistory' in localStorageMock._getStore()).toBe(false);
    });

    it('keeps existing records when recording is turned off', async () => {
      await addPayment(makeRecord({ requestId: 'kept' }));

      await setHistoryRecordingEnabled(false);

      const history = await getHistory();
      expect(history.map((r) => r.requestId)).toEqual(['kept']);
    });

    it('records again after recording is turned back on', async () => {
      await setHistoryRecordingEnabled(false);
      await addPayment(makeRecord({ requestId: 'skipped' }));
      await setHistoryRecordingEnabled(true);
      await addPayment(makeRecord({ requestId: 'saved' }));

      const history = await getHistory();
      expect(history.map((r) => r.requestId)).toEqual(['saved']);
    });

    it('still updates a record that was saved before recording was turned off', async () => {
      await addPayment(makeRecord({ requestId: 'in-flight', status: 'pending', txHash: '' }));
      await setHistoryRecordingEnabled(false);

      await updatePaymentStatus('in-flight', 'confirmed', { txHash: '0xabc' });

      const history = await getHistory();
      expect(history[0]!.status).toBe('confirmed');
    });
  });
});
