import { afterEach, describe, expect, it, vi } from 'vitest';
import { log } from './logger.js';

describe('log', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['line breaks', 'refused\r\n[paperwall] Payment settled\u2028ok', 'refused [paperwall] Payment settled ok'],
    ['terminal escapes', 'refused\u001B[2J\u009B1A', 'refused [2J 1A'],
    ['format characters', 'refused\u202Eok', 'refused ok'],
  ])('writes one line without %s', (_name, message, expected) => {
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    log(message);
    expect(write.mock.calls).toEqual([[`[paperwall] ${expected}\n`]]);
  });
});
