import type { PaymentRecord } from '../../background/history.js';
import { formatOrigin, formatRelativeTime } from '../../shared/format.js';
import { getNetwork, isTestnet } from '../../shared/constants.js';
import { buildPaymentStatus } from '../components/payment-status.js';

// ── Types ──────────────────────────────────────────────────────────

type DateBucket = 'Today' | 'Yesterday' | 'This Week' | 'Older';

// ── Public API ────────────────────────────────────────────────────

export function renderHistoryFull(
  container: HTMLElement,
  records: readonly PaymentRecord[],
): void {
  container.innerHTML = '';

  const heading = document.createElement('h2');
  heading.className = 'screen-title';
  heading.textContent = 'Payment History';

  const filterInput = document.createElement('input');
  filterInput.type = 'search';
  filterInput.placeholder = 'Filter by domain…';
  filterInput.className = 'history-filter-input';
  filterInput.setAttribute('aria-label', 'Filter payments by domain');

  const listContainer = document.createElement('div');
  listContainer.className = 'history-full-list';

  container.append(heading, filterInput, listContainer);

  let expandedId: string | null = null;

  function renderList(filter: string): void {
    listContainer.innerHTML = '';
    const filtered = filter.trim()
      ? records.filter((r) => r.origin.toLowerCase().includes(filter.toLowerCase()))
      : records;

    if (filtered.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'history-empty-state';
      empty.textContent = filter ? 'No payments match your filter.' : 'No payments yet.';
      listContainer.appendChild(empty);
      return;
    }

    const buckets = bucketRecords(filtered);
    for (const [bucket, bucketRecords] of buckets) {
      if (bucketRecords.length === 0) continue;

      const header = document.createElement('p');
      header.className = 'history-date-header';
      header.textContent = bucket;
      listContainer.appendChild(header);

      for (const record of bucketRecords) {
        listContainer.appendChild(buildRow(record, filter));
      }
    }
  }

  function buildRow(record: PaymentRecord, filter: string): HTMLElement {
    const expanded = expandedId === record.requestId;

    const row = document.createElement('div');
    row.className = 'history-row';

    const summary = document.createElement('button');
    summary.type = 'button';
    summary.className = 'history-row-summary';
    summary.dataset['requestId'] = record.requestId;
    summary.setAttribute('aria-expanded', String(expanded));

    const origin = document.createElement('span');
    origin.className = 'history-origin';
    origin.textContent = formatOrigin(record.origin);
    origin.title = record.origin;

    const amount = document.createElement('span');
    amount.className = 'history-amount';
    amount.textContent = `$${record.formattedAmount}`;

    const meta = document.createElement('span');
    meta.className = 'history-meta';

    const networkBadge = document.createElement('span');
    networkBadge.className = 'network-badge';
    networkBadge.textContent = formatNetworkName(record.network);

    if (isTestnet(record.network)) {
      const testBadge = document.createElement('span');
      testBadge.className = 'badge-test';
      testBadge.textContent = 'TEST';
      testBadge.setAttribute('aria-label', 'Testnet network');
      networkBadge.appendChild(testBadge);
    }

    const status = buildPaymentStatus(record.status);

    const time = document.createElement('time');
    time.className = 'history-time';
    time.dateTime = new Date(record.timestamp).toISOString();
    time.textContent = formatRelativeTime(record.timestamp);

    meta.append(networkBadge, ...(status ? [status] : []));
    summary.append(origin, amount, meta, time);
    row.appendChild(summary);

    if (expanded) {
      row.appendChild(buildDetail(record));
    }

    summary.addEventListener('click', () => {
      expandedId = expanded ? null : record.requestId;
      renderList(filter);
      // The list was rebuilt, so put keyboard focus back on the same payment
      listContainer
        .querySelector<HTMLElement>(`[data-request-id="${CSS.escape(record.requestId)}"]`)
        ?.focus();
    });

    return row;
  }

  function buildDetail(record: PaymentRecord): HTMLElement {
    const detail = document.createElement('div');
    detail.className = 'history-row-detail';

    const rows: [string, string][] = [
      ['URL', record.url],
      ...(record.error ? [['Error', record.error] as [string, string]] : []),
      // Pending and failed payments may have no transaction
      ...(record.txHash ? [['Tx Hash', record.txHash] as [string, string]] : []),
      ['Network', record.network],
      ['Asset', record.asset],
    ];

    for (const [label, value] of rows) {
      const line = document.createElement('div');
      line.className = 'history-detail-line';

      const labelEl = document.createElement('span');
      labelEl.className = 'history-detail-label';
      labelEl.textContent = label;

      const valueEl = document.createElement('span');
      valueEl.className = 'history-detail-value';
      valueEl.textContent = value;

      if (label === 'Tx Hash') {
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'btn btn-secondary btn-small';
        copyBtn.textContent = 'Copy';
        copyBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          void navigator.clipboard.writeText(value);
        });
        line.append(labelEl, valueEl, copyBtn);
      } else {
        line.append(labelEl, valueEl);
      }

      detail.appendChild(line);
    }

    return detail;
  }

  filterInput.addEventListener('input', () => renderList(filterInput.value));
  renderList('');
}

// ── Internal Helpers ──────────────────────────────────────────────

function formatNetworkName(caip2: string): string {
  try {
    return getNetwork(caip2).name;
  } catch {
    return caip2;
  }
}

function bucketRecords(
  records: readonly PaymentRecord[],
): [DateBucket, PaymentRecord[]][] {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const todayMs = startOfToday.getTime();
  const yesterdayMs = todayMs - 86_400_000;
  const weekMs = todayMs - 6 * 86_400_000;

  const buckets: Map<DateBucket, PaymentRecord[]> = new Map([
    ['Today', []],
    ['Yesterday', []],
    ['This Week', []],
    ['Older', []],
  ]);

  for (const record of records) {
    const ts = record.timestamp;
    if (ts >= todayMs) {
      buckets.get('Today')!.push(record);
    } else if (ts >= yesterdayMs) {
      buckets.get('Yesterday')!.push(record);
    } else if (ts >= weekMs) {
      buckets.get('This Week')!.push(record);
    } else {
      buckets.get('Older')!.push(record);
    }
  }

  return [...buckets.entries()];
}

