import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Makes the folder that holds the homes of one run (temp-home.ts) and removes it at the end. */
export default function setup(): () => void {
  const root = mkdtempSync(join(tmpdir(), 'paperwall-home-'));
  process.env['PAPERWALL_TEST_HOMES'] = root;
  return () => rmSync(root, { recursive: true, force: true });
}
