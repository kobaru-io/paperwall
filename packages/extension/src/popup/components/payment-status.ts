// ── Public API ────────────────────────────────────────────────────

/**
 * Label for a payment that is not settled. Returns null for a confirmed one:
 * that is the normal case and needs no label.
 */
export function buildPaymentStatus(status: string): HTMLElement | null {
  if (status !== 'pending' && status !== 'failed') return null;
  const label = document.createElement('span');
  label.className = `payment-state payment-state--${status}`;
  label.textContent = status === 'failed' ? 'Failed' : 'Pending';
  return label;
}
