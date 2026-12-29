import { afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The agent keeps its wallet in the home folder: give each test file, and the
// processes it starts, a temporary one instead of the home of whoever runs it.
const home = mkdtempSync(join(tmpdir(), 'paperwall-home-'));
process.env['HOME'] = home;
process.env['USERPROFILE'] = home; // os.homedir() on Windows

afterAll(() => rmSync(home, { recursive: true, force: true }));
