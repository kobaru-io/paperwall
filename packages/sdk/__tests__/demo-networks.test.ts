// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ARTICLES = join(__dirname, '../../../demo/articles');
const TESTNETS = ['eip155:324705682', 'eip155:84532'];

// The demo pays a sample wallet, so it must never accept real money.
describe('demo articles', () => {
  const files = readdirSync(ARTICLES).filter((file) => file.endsWith('.html'));

  it('has articles to check', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)('%s accepts only test networks', (file) => {
    const page = new DOMParser().parseFromString(readFileSync(join(ARTICLES, file), 'utf-8'), 'text/html');
    const script = page.querySelector('script[data-pay-to]');
    const accepts = JSON.parse(script?.getAttribute('data-accepts') ?? '[]') as Array<{ network: string }>;

    expect(script?.hasAttribute('data-network')).toBe(false);
    expect(accepts.map(({ network }) => network).sort()).toEqual([...TESTNETS].sort());
  });
});
