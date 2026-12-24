import { describe, expect, it } from 'vitest';
import { dollarToRaw, rawToDollar } from '../src/shared/format.js';

describe('rawToDollar', () => {
  it.each([
    ['500000', '0.50'],
    ['20000000', '20.00'],
    ['25000', '0.025'],
    ['4000', '0.004'],
  ])('shows %s as %s and saves the same amount', (raw, dollar) => {
    expect(rawToDollar(raw)).toBe(dollar);
    expect(dollarToRaw(dollar)).toBe(raw);
  });
});
