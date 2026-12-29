import { it, expect } from 'vitest';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

it('runs the tests with a temporary home', () => {
  expect(homedir()).not.toBe(userInfo().homedir);
  expect(homedir()).toContain(join(tmpdir(), 'paperwall-home-'));
});
