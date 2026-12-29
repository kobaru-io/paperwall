// ── Content Script Page Detector ──────────────────────────────────
// Scans the page for Paperwall <meta> tags and observes for dynamically
// added tags via MutationObserver.

import { resolvePublisherKey } from '../shared/publisher-key.js';

const META_NAME = 'x402-payment-required';

/**
 * Parsed signal plus data-attributes from the meta tag.
 */
export interface DetectedPage {
  /** Decoded PaymentRequiredSignal from meta content. */
  signal: {
    x402Version: number;
    resource: { url: string; mimeType?: string };
    accepts: Array<{
      scheme: string;
      network: string;
      amount: string;
      asset: string;
      /** Missing when the page only names a publisher key (`kbr_pub_…`). */
      payTo?: string;
      maxTimeoutSeconds?: number;
      extra?: Record<string, unknown>;
    }>;
    description?: string;
    error?: string;
    extensions?: Record<string, unknown>;
  };
  /** Facilitator service URL from data-facilitator-url attribute. */
  facilitatorUrl: string;
  /** Payment mode from data-mode attribute (defaults to 'client'). */
  mode: string;
  /** Optional publisher key from data-publisher-key (or the deprecated data-site-key). */
  publisherKey?: string;
  /** ID the publisher SDK listens for in payment results. */
  requestId?: string;
  /** Whether optimistic delivery is enabled (defaults to 'true'). */
  optimistic: string;
}

/**
 * Scans the current document for a `<meta name="x402-payment-required">` tag.
 * Returns the decoded signal and data attributes, or null if not found / invalid.
 */
export function scanForPaperwall(): DetectedPage | null {
  const meta = document.querySelector<HTMLMetaElement>(
    `meta[name="${META_NAME}"]`,
  );

  if (!meta) {
    return null;
  }

  return parseMetaTag(meta);
}

/**
 * Observes the document `<head>` for dynamically added Paperwall meta tags.
 * Calls `callback` with the parsed DetectedPage when one appears, and
 * `onRemoved` when the page takes its last Paperwall tag away.
 * Returns a disconnect function to stop observing.
 */
export function observeForPaperwall(
  callback: (detected: DetectedPage) => void,
  onRemoved?: () => void,
): () => void {
  const observer = new MutationObserver((mutations) => {
    const removed = mutations.some((mutation) =>
      [...mutation.removedNodes].some(isPaperwallTag),
    );
    // The SDK replaces its tag by removing and adding it, so look at the result
    if (removed && !document.querySelector(`meta[name="${META_NAME}"]`)) {
      onRemoved?.();
      return;
    }

    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (isPaperwallTag(node)) {
          const detected = parseMetaTag(node);
          if (detected) {
            callback(detected);
          }
        }
      }
    }
  });

  observer.observe(document.head, { childList: true });

  return () => observer.disconnect();
}

// ── Internal ────────────────────────────────────────────────────────

function isPaperwallTag(node: Node): node is HTMLMetaElement {
  return node instanceof HTMLMetaElement && node.name === META_NAME;
}

function parseMetaTag(meta: HTMLMetaElement): DetectedPage | null {
  const content = meta.content;
  if (!content) {
    return null;
  }

  try {
    const json = atob(content);
    const signal = JSON.parse(json) as DetectedPage['signal'] | null;
    if (!Array.isArray(signal?.accepts)) return null;

    const facilitatorUrl =
      meta.getAttribute('data-facilitator-url') ?? '';
    const mode = meta.getAttribute('data-mode') ?? 'client';
    const publisherKey = resolvePublisherKey(
      meta.getAttribute('data-publisher-key'),
      meta.getAttribute('data-site-key'),
    );
    const requestId = meta.getAttribute('data-request-id') ?? undefined;
    const optimistic = meta.getAttribute('data-optimistic') ?? 'true';

    return { signal, facilitatorUrl, mode, publisherKey, requestId, optimistic };
  } catch {
    // Malformed base64 or invalid JSON
    return null;
  }
}
