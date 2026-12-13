import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

import {
  setBudget,
  readStoredBudget,
  checkBudget,
  usdcToSmallest,
  smallestToUsdc,
  isValidUsdcAmount,
  findInvalidBudgetEntries,
  InvalidStoredBudgetError,
  InvalidBudgetAmountError,
} from './budget.js';

import type { BudgetConfig } from './budget.js';

import { appendPayment } from './history.js';

describe('budget', () => {
  let originalHome: string | undefined;
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paperwall-budget-test-'));
    originalHome = process.env['HOME'];
    process.env['HOME'] = tmpDir;
  });

  afterEach(() => {
    process.env['HOME'] = originalHome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  /** Write budget.json verbatim, as an older version (or a hand edit) could have. */
  function writeRawBudget(content: unknown): void {
    const dir = path.join(tmpDir, '.paperwall');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      path.join(dir, 'budget.json'),
      typeof content === 'string' ? content : JSON.stringify(content),
      { mode: 0o600 },
    );
  }

  describe('usdcToSmallest', () => {
    it('should convert "0.01" to "10000"', () => {
      expect(usdcToSmallest('0.01')).toBe('10000');
    });

    it('should convert "1.00" to "1000000"', () => {
      expect(usdcToSmallest('1.00')).toBe('1000000');
    });

    it('should convert "5.00" to "5000000"', () => {
      expect(usdcToSmallest('5.00')).toBe('5000000');
    });

    it('should convert "50.00" to "50000000"', () => {
      expect(usdcToSmallest('50.00')).toBe('50000000');
    });

    it('should convert "0.000001" to "1"', () => {
      expect(usdcToSmallest('0.000001')).toBe('1');
    });

    it('should convert "100" to "100000000"', () => {
      expect(usdcToSmallest('100')).toBe('100000000');
    });

    it.each(['0x10', '0b101', '+1', '5.5.5', ' 5', '', '1e2', '-1', '.5', '5.', '0.0000001'])(
      'throws on non-canonical input %j instead of parsing it leniently',
      (value) => {
        expect(() => usdcToSmallest(value)).toThrow(/Invalid USDC amount/);
      },
    );

    it('should handle "0.50" correctly', () => {
      expect(usdcToSmallest('0.50')).toBe('500000');
    });
  });

  describe('smallestToUsdc', () => {
    it('should convert "10000" to "0.01"', () => {
      expect(smallestToUsdc('10000')).toBe('0.01');
    });

    it('should convert "1000000" to "1.00"', () => {
      expect(smallestToUsdc('1000000')).toBe('1.00');
    });

    it('should convert "5000000" to "5.00"', () => {
      expect(smallestToUsdc('5000000')).toBe('5.00');
    });

    it('should convert "0" to "0.00"', () => {
      expect(smallestToUsdc('0')).toBe('0.00');
    });

    it('should convert "1" to "0.000001"', () => {
      expect(smallestToUsdc('1')).toBe('0.000001');
    });

    it('should convert "50000000" to "50.00"', () => {
      expect(smallestToUsdc('50000000')).toBe('50.00');
    });
  });

  describe('isValidUsdcAmount', () => {
    it.each(['0', '0.0', '1', '5.00', '0.05', '0.050000', '0.000001', '100', '007.5', '123456789012345678901234567890'])(
      'accepts %j',
      (value) => {
        expect(isValidUsdcAmount(value)).toBe(true);
      },
    );

    it.each([
      '', ' ', ' 1', '1 ', 'abc', '-1', '-0', '+1', '1e2', '1E2', '1e-2', '0x10', '0b1', '0o7',
      'Infinity', '-Infinity', 'NaN', '0.0000001', '1.1234567', '.5', '5.', '1.2.3', '1,00', '$1', '1_000',
      '\u0661', '\uff11', '1\n', '\t1', '1\t', '0.05\n',
    ])('rejects %j', (value) => {
      expect(isValidUsdcAmount(value)).toBe(false);
    });

    it('accepted amounts convert exactly to smallest units', () => {
      expect(usdcToSmallest('0.000001')).toBe('1');
      expect(usdcToSmallest('0')).toBe('0');
      expect(usdcToSmallest('007.5')).toBe('7500000');
    });
  });

  describe('setBudget', () => {
    it.each([
      [{ perRequestMax: 'abc' }],
      [{ dailyMax: '-1' }],
      [{ totalMax: '1e2' }],
      [{ perRequestMax: '0.0000001' }],
      [{ dailyMax: '' }],
      [{ perRequestMax: '1.00', totalMax: 'Infinity' }],
    ])('rejects invalid limits %j without writing budget.json', (partial) => {
      setBudget({ dailyMax: '5.00' });
      expect(() => setBudget(partial)).toThrow(/Invalid \w+Max/);
      expect(readStoredBudget().raw).toEqual({ dailyMax: '5.00' });
    });

    it('throws InvalidBudgetAmountError naming the first invalid key in limit order', () => {
      let thrown: unknown;
      try {
        setBudget({ totalMax: '-1', perRequestMax: '0.10', dailyMax: 'abc' });
      } catch (error: unknown) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(InvalidBudgetAmountError);
      expect((thrown as InvalidBudgetAmountError).key).toBe('dailyMax');
      expect((thrown as InvalidBudgetAmountError).value).toBe('abc');
      expect(fs.existsSync(path.join(tmpDir, '.paperwall', 'budget.json'))).toBe(false);
    });

    it('rejects an update that would keep a malformed stored limit, naming it', () => {
      writeRawBudget({ perRequestMax: '0.10', dailyMax: '0x10' });
      let thrown: unknown;
      try {
        setBudget({ perRequestMax: '0.20' });
      } catch (error: unknown) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(InvalidStoredBudgetError);
      expect((thrown as InvalidStoredBudgetError).invalidKeys).toEqual(['dailyMax']);
      expect((thrown as Error).message).toContain('dailyMax="0x10"');
      // Nothing written
      expect(readStoredBudget().raw).toEqual({ perRequestMax: '0.10', dailyMax: '0x10' });
    });

    it('replaces a malformed stored limit when the update includes it', () => {
      writeRawBudget({ perRequestMax: '0.10', dailyMax: 0 });
      expect(setBudget({ dailyMax: '5.00' })).toEqual({ perRequestMax: '0.10', dailyMax: '5.00' });
    });

    it('rejects an update over a budget.json that is not an object', () => {
      writeRawBudget(['5.00']);
      expect(() => setBudget({ dailyMax: '5.00' })).toThrow(InvalidStoredBudgetError);
    });

    it('rejects an update over an unparseable budget.json as invalid_budget, leaving the file alone', () => {
      writeRawBudget('{ not json');
      let thrown: unknown;
      try {
        setBudget({ perRequestMax: '0.10', dailyMax: '5.00', totalMax: '50.00' });
      } catch (error: unknown) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(InvalidStoredBudgetError);
      expect((thrown as InvalidStoredBudgetError).invalidKeys).toEqual(['budget.json']);
      expect((thrown as Error).message).toContain('budget.json');
      expect(fs.readFileSync(path.join(tmpDir, '.paperwall', 'budget.json'), 'utf-8')).toBe('{ not json');
    });

    it('accepts 0 as a limit', () => {
      expect(setBudget({ perRequestMax: '0' })).toEqual({ perRequestMax: '0' });
    });

    it('should create budget.json with provided limits', () => {
      const result = setBudget({ dailyMax: '5.00', totalMax: '50.00' });
      expect(result).toEqual({ dailyMax: '5.00', totalMax: '50.00' });
    });

    it('should merge with existing budget', () => {
      setBudget({ perRequestMax: '1.00' });
      const result = setBudget({ dailyMax: '5.00' });
      expect(result).toEqual({ perRequestMax: '1.00', dailyMax: '5.00' });
    });

    it('should override existing field on re-set', () => {
      setBudget({ dailyMax: '5.00' });
      const result = setBudget({ dailyMax: '10.00' });
      expect(result).toEqual({ dailyMax: '10.00' });
    });

    it('should persist to disk', () => {
      setBudget({ perRequestMax: '1.00', dailyMax: '5.00', totalMax: '50.00' });
      const stored = readStoredBudget().raw;
      expect(stored).toEqual({
        perRequestMax: '1.00',
        dailyMax: '5.00',
        totalMax: '50.00',
      });
    });
  });

  describe('readStoredBudget', () => {
    it('returns no budget and no invalid entries when budget.json is absent', () => {
      expect(readStoredBudget()).toEqual({ raw: null, budget: null, invalid: [] });
    });

    it('returns the validated budget after set', () => {
      setBudget({ perRequestMax: '1.00', dailyMax: '5.00', totalMax: '50.00' });
      const expected = { perRequestMax: '1.00', dailyMax: '5.00', totalMax: '50.00' };
      expect(readStoredBudget()).toEqual({ raw: expected, budget: expected, invalid: [] });
    });

    it('reports malformed limits and withholds the budget', () => {
      writeRawBudget({ perRequestMax: '1.00', dailyMax: 0 });
      expect(readStoredBudget()).toEqual({
        raw: { perRequestMax: '1.00', dailyMax: 0 },
        budget: null,
        invalid: [{ key: 'dailyMax', value: 0 }],
      });
    });

    it('reports an unparseable budget.json as the budget.json entry instead of throwing', () => {
      writeRawBudget('{bad');
      const stored = readStoredBudget();
      expect(stored.budget).toBeNull();
      expect(stored.invalid.map((entry) => entry.key)).toEqual(['budget.json']);
    });

    it.each([[0], [false], ['']])('reports a falsy non-object budget.json %j as the budget.json entry', (content) => {
      writeRawBudget(JSON.stringify(content));
      const stored = readStoredBudget();
      expect(stored.budget).toBeNull();
      expect(stored.invalid).toEqual([{ key: 'budget.json', value: content }]);
    });
  });

  describe('checkBudget', () => {
    it('should allow when no budget configured and maxPrice covers it', () => {
      const result = checkBudget('10000', '0.05');
      expect(result.allowed).toBe(true);
    });

    it('should reject when no budget configured and no maxPrice', () => {
      const result = checkBudget('10000');
      expect(result.allowed).toBe(false);
      expect(result.reason).toBe('no_budget');
    });

    describe('zero limits', () => {
      it.each([
        [{ perRequestMax: '0' }, 'per_request'],
        [{ dailyMax: '0' }, 'daily'],
        [{ totalMax: '0' }, 'total'],
      ] as const)('%j blocks every paid request', (partial, reason) => {
        setBudget(partial);
        const result = checkBudget('1'); // 0.000001 USDC
        expect(result.allowed).toBe(false);
        expect(result.reason).toBe(reason);
        expect(result.limit).toBe('0');
      });
    });

    describe('per-request limit', () => {
      it('should allow when amount is within per-request limit', () => {
        setBudget({ perRequestMax: '1.00' });
        const result = checkBudget('500000'); // 0.50 USDC
        expect(result.allowed).toBe(true);
      });

      it('should reject when amount exceeds per-request limit', () => {
        setBudget({ perRequestMax: '1.00' });
        const result = checkBudget('2000000'); // 2.00 USDC
        expect(result.allowed).toBe(false);
        expect(result.reason).toBe('per_request');
        expect(result.limit).toBe('1000000');
      });

      it('should allow when amount equals per-request limit exactly', () => {
        setBudget({ perRequestMax: '1.00' });
        const result = checkBudget('1000000'); // exactly 1.00 USDC
        expect(result.allowed).toBe(true);
      });
    });

    describe('max-price limit', () => {
      it('should reject when amount exceeds maxPrice', () => {
        setBudget({ perRequestMax: '10.00' });
        const result = checkBudget('100000', '0.05'); // 0.10 USDC, max 0.05
        expect(result.allowed).toBe(false);
        expect(result.reason).toBe('max_price');
      });

      it('should allow when amount is within maxPrice', () => {
        setBudget({ perRequestMax: '10.00' });
        const result = checkBudget('10000', '0.05'); // 0.01 USDC, max 0.05
        expect(result.allowed).toBe(true);
      });
    });

    describe('daily limit', () => {
      it('should reject when today total + amount exceeds daily limit', () => {
        setBudget({ dailyMax: '5.00' });

        // Add existing payments for today
        appendPayment({
          ts: new Date().toISOString(),
          url: 'https://example.com/1',
          amount: '4500000', // 4.50 USDC
          asset: 'USDC',
          network: 'eip155:324705682',
          txHash: '0xaaa',
          mode: 'client',
        });

        const result = checkBudget('1000000'); // try to add 1.00 USDC (total would be 5.50)
        expect(result.allowed).toBe(false);
        expect(result.reason).toBe('daily');
        expect(result.spent).toBe('4500000');
      });

      it('should allow when today total + amount is within daily limit', () => {
        setBudget({ dailyMax: '5.00' });

        appendPayment({
          ts: new Date().toISOString(),
          url: 'https://example.com/1',
          amount: '3000000', // 3.00 USDC
          asset: 'USDC',
          network: 'eip155:324705682',
          txHash: '0xaaa',
          mode: 'client',
        });

        const result = checkBudget('1000000'); // 1.00 USDC (total 4.00 <= 5.00)
        expect(result.allowed).toBe(true);
      });

      it('should allow when today total + amount equals daily limit exactly', () => {
        setBudget({ dailyMax: '5.00' });

        appendPayment({
          ts: new Date().toISOString(),
          url: 'https://example.com/1',
          amount: '4000000', // 4.00 USDC
          asset: 'USDC',
          network: 'eip155:324705682',
          txHash: '0xaaa',
          mode: 'client',
        });

        const result = checkBudget('1000000'); // 1.00 USDC (total 5.00 == 5.00)
        expect(result.allowed).toBe(true);
      });
    });

    describe('total/lifetime limit', () => {
      it('should reject when lifetime total + amount exceeds total limit', () => {
        setBudget({ totalMax: '50.00' });

        // Add old payment
        appendPayment({
          ts: '2025-01-01T00:00:00.000Z',
          url: 'https://example.com/1',
          amount: '49500000', // 49.50 USDC
          asset: 'USDC',
          network: 'eip155:324705682',
          txHash: '0xaaa',
          mode: 'client',
        });

        const result = checkBudget('1000000'); // 1.00 USDC (total 50.50 > 50.00)
        expect(result.allowed).toBe(false);
        expect(result.reason).toBe('total');
        expect(result.spent).toBe('49500000');
      });

      it('should allow when lifetime total + amount is within total limit', () => {
        setBudget({ totalMax: '50.00' });

        appendPayment({
          ts: '2025-01-01T00:00:00.000Z',
          url: 'https://example.com/1',
          amount: '10000000', // 10.00 USDC
          asset: 'USDC',
          network: 'eip155:324705682',
          txHash: '0xaaa',
          mode: 'client',
        });

        const result = checkBudget('1000000'); // 1.00 USDC (total 11.00 <= 50.00)
        expect(result.allowed).toBe(true);
      });
    });

    describe('combined limits', () => {
      it('should check all limits and reject on first failure', () => {
        setBudget({
          perRequestMax: '1.00',
          dailyMax: '5.00',
          totalMax: '50.00',
        });

        // Per-request violation (2 USDC > 1 USDC per-request)
        const result = checkBudget('2000000');
        expect(result.allowed).toBe(false);
        expect(result.reason).toBe('per_request');
      });

      it('should pass all limits when within bounds', () => {
        setBudget({
          perRequestMax: '1.00',
          dailyMax: '5.00',
          totalMax: '50.00',
        });

        const result = checkBudget('500000'); // 0.50 USDC
        expect(result.allowed).toBe(true);
      });
    });
  });

  describe('findInvalidBudgetEntries', () => {
    it('returns nothing for a missing or valid budget', () => {
      expect(findInvalidBudgetEntries(null)).toEqual([]);
      expect(findInvalidBudgetEntries({})).toEqual([]);
      expect(findInvalidBudgetEntries({ perRequestMax: '0', dailyMax: '5.00', totalMax: '50' })).toEqual([]);
    });

    it('reports each present but malformed limit, including non-strings', () => {
      expect(findInvalidBudgetEntries({ perRequestMax: '0x10', dailyMax: 0, totalMax: null })).toEqual([
        { key: 'perRequestMax', value: '0x10' },
        { key: 'dailyMax', value: 0 },
        { key: 'totalMax', value: null },
      ]);
    });

    it('reports a non-object budget as the whole file', () => {
      expect(findInvalidBudgetEntries([])).toEqual([{ key: 'budget.json', value: [] }]);
      expect(findInvalidBudgetEntries('5')).toEqual([{ key: 'budget.json', value: '5' }]);
    });
  });

  describe('checkBudget with a malformed stored budget (fails closed)', () => {
    // Values older versions could write: lenient BigInt parsing used to read
    // "0x10" as 16 USDC, "+1" as 1, "5.5.5" as 5.5; numeric 0 and "" were
    // falsy and silently skipped the limit.
    it.each([
      ['perRequestMax', '0x10'],
      ['perRequestMax', '+1'],
      ['dailyMax', '5.5.5'],
      ['dailyMax', 0],
      ['totalMax', ''],
      ['totalMax', ' 5'],
      ['perRequestMax', '0b101'],
      ['dailyMax', 5],
      ['totalMax', null],
      ['perRequestMax', true],
    ])('%s=%j declines with invalid_budget naming the key', (key, value) => {
      writeRawBudget({ [key]: value });
      const result = checkBudget('1'); // 0.000001 USDC: below any sane limit
      expect(result).toEqual({ allowed: false, reason: 'invalid_budget', invalid: [{ key, value }] });
    });

    it('declines even when a valid maxPrice is given', () => {
      writeRawBudget({ perRequestMax: '1.00', dailyMax: '0x10' });
      const result = checkBudget('1', '0.05');
      expect(result.reason).toBe('invalid_budget');
      expect(result.invalid).toEqual([{ key: 'dailyMax', value: '0x10' }]);
    });

    it('lists every malformed key', () => {
      writeRawBudget({ perRequestMax: '0x10', dailyMax: '5.00', totalMax: 0 });
      expect(checkBudget('1').invalid?.map((entry) => entry.key)).toEqual(['perRequestMax', 'totalMax']);
    });

    it('declines when budget.json is not an object', () => {
      writeRawBudget([1, 2]);
      expect(checkBudget('1')).toEqual({ allowed: false, reason: 'invalid_budget', invalid: [{ key: 'budget.json', value: [1, 2] }] });
    });

    it('declines when budget.json is not valid JSON', () => {
      writeRawBudget('{ "dailyMax": ');
      const result = checkBudget('1');
      expect(result.reason).toBe('invalid_budget');
      expect(result.invalid?.map((entry) => entry.key)).toEqual(['budget.json']);
    });

    it('still enforces a valid stored "0" limit', () => {
      writeRawBudget({ dailyMax: '0' });
      expect(checkBudget('1').reason).toBe('daily');
    });
  });
});
