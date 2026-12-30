import { it, expect } from 'vitest';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

it('runs the tests with a temporary home', () => {
  expect(homedir()).toContain(join(tmpdir(), 'paperwall-home-'));
});
