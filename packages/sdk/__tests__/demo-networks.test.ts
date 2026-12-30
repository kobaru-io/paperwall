// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ARTICLES = join(__dirname, '../../../demo/articles');
const WEBSITE_DEMO = join(__dirname, '../../../website/src/app/[locale]/demo/page.tsx');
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

// This one pays a real wallet that readers never chose to support.
describe('website demo page', () => {
  it('accepts only test networks', () => {
    const page = readFileSync(WEBSITE_DEMO, 'utf-8');
    const accepts = JSON.parse(/data-accepts='([^']*)'/.exec(page)?.[1] ?? '[]') as Array<{ network: string }>;

    expect(page).not.toContain('data-network');
    expect(accepts.map(({ network }) => network).sort()).toEqual([...TESTNETS].sort());
  });
});
