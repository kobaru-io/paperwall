// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { renderHistoryFull } from '../screens/history-full.js';
import type { PaymentRecord } from '../../background/history.js';

function makeRecord(overrides: Partial<PaymentRecord> = {}): PaymentRecord {
  return {
    requestId: 'req-1',
    origin: 'example.com',
    url: 'https://example.com/article',
    amount: '50000',
    formattedAmount: '0.05',
    network: 'eip155:324705682',
    asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD',
    from: '0xABC',
    to: '0xDEF',
    txHash: '0x123abc',
    status: 'confirmed',
    timestamp: Date.now(),
    ...overrides,
  };
}

describe('renderHistoryFull', () => {
  let container: HTMLElement;

  beforeEach(() => {
    container = document.createElement('div');
  });

  it('shows empty state when records array is empty', () => {
    renderHistoryFull(container, []);
    expect(container.querySelector('.history-empty-state')).not.toBeNull();
  });

  it('renders one row per record', () => {
    const records = [makeRecord({ requestId: '1' }), makeRecord({ requestId: '2' })];
    renderHistoryFull(container, records);
    expect(container.querySelectorAll('.history-row')).toHaveLength(2);
  });

  it('displays origin and formatted amount', () => {
    renderHistoryFull(container, [makeRecord()]);
    expect(container.textContent).toContain('example.com');
    expect(container.textContent).toContain('0.05');
  });

  it('filters records by domain on filter input', () => {
    const records = [
      makeRecord({ requestId: '1', origin: 'news.com' }),
      makeRecord({ requestId: '2', origin: 'blog.org' }),
    ];
    renderHistoryFull(container, records);
    const input = container.querySelector('input[type="search"]') as HTMLInputElement;
    input.value = 'news';
    input.dispatchEvent(new Event('input'));
    expect(container.querySelectorAll('.history-row')).toHaveLength(1);
  });

  it('shows empty state when filter matches nothing', () => {
    renderHistoryFull(container, [makeRecord()]);
    const input = container.querySelector('input[type="search"]') as HTMLInputElement;
    input.value = 'zzznomatch';
    input.dispatchEvent(new Event('input'));
    expect(container.querySelector('.history-empty-state')).not.toBeNull();
  });

  it('groups records under Today header when timestamp is recent', () => {
    const record = makeRecord({ timestamp: Date.now() - 1000 });
    renderHistoryFull(container, [record]);
    expect(container.textContent).toContain('Today');
  });

  it('clicking a row expands to show tx hash', () => {
    renderHistoryFull(container, [makeRecord({ txHash: '0xdeadbeef' })]);
    (container.querySelector('.history-row-summary') as HTMLElement).click();
    expect(container.querySelector('.history-row-detail')).not.toBeNull();
    expect(container.textContent).toContain('0xdeadbeef');
  });

  it('clicking expanded row again collapses it', () => {
    renderHistoryFull(container, [makeRecord()]);
    const summary = (): HTMLElement => container.querySelector('.history-row-summary') as HTMLElement;
    summary().click();
    summary().click();
    expect(container.querySelector('.history-row-detail')).toBeNull();
  });

  it('opens from the keyboard and keeps focus on the payment', () => {
    document.body.appendChild(container);
    renderHistoryFull(container, [makeRecord({ requestId: 'a"b' }), makeRecord({ requestId: '2' })]);

    const summary = container.querySelector('.history-row-summary') as HTMLButtonElement;
    expect(summary.tagName).toBe('BUTTON');
    summary.click();

    expect(document.activeElement).toBe(container.querySelector('.history-row-summary'));
    expect(document.activeElement?.getAttribute('aria-expanded')).toBe('true');
    container.remove();
  });

  it.each([
    ['failed', 'Failed'],
    ['pending', 'Pending'],
  ] as const)('labels a %s payment', (status, label) => {
    renderHistoryFull(container, [makeRecord({ status })]);
    expect(container.querySelector('.payment-state')?.textContent).toBe(label);
  });

  it('does not label a confirmed payment', () => {
    renderHistoryFull(container, [makeRecord()]);
    expect(container.querySelector('.payment-state')).toBeNull();
  });

  it('shows why a payment failed and no empty transaction', () => {
    renderHistoryFull(container, [makeRecord({ status: 'failed', txHash: '', error: 'Settlement rejected' })]);
    (container.querySelector('.history-row-summary') as HTMLElement).click();

    const detail = container.querySelector('.history-row-detail')?.textContent;
    expect(detail).toContain('Settlement rejected');
    expect(detail).not.toContain('Tx Hash');
  });
});
