import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';

// The agent keeps its wallet in the home folder: give each test file, and the
// processes it starts, a temporary one instead of the home of whoever runs it.
const home = mkdtempSync(join(process.env['PAPERWALL_TEST_HOMES'] as string, 'file-'));
process.env['HOME'] = home;
process.env['USERPROFILE'] = home; // os.homedir() on Windows
