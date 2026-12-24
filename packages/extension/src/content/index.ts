import { scanForPaperwall, observeForPaperwall } from './detector.js';
import { initBridge, destroyBridge } from './bridge.js';
import type { DetectedPage } from './detector.js';

// ── Content Script Entry Point ───────────────────────────────────

// Identifies this document to the service worker. A reload or a navigation runs
// the script again and gets a new ID.
const pageId = crypto.randomUUID();

let stopObserving: (() => void) | null = null;
let lastDetected: DetectedPage | null = null;
let paidUrl: string | null = null;

function handleDetection(detected: DetectedPage): void {
  if (window.location.protocol !== 'https:') return;

  // Extract first offer — skip if accepts is empty (no valid payment options)
  const offer = detected.signal.accepts[0];
  if (!offer) return;

  lastDetected = detected;

  const price = offer.amount;
  const network = offer.network;

  // Notify the service worker about the detected Paperwall page
  chrome.runtime.sendMessage(
    {
      type: 'PAGE_HAS_PAPERWALL',
      pageId,
      requestId: detected.requestId,
      paid: paidUrl !== null && paidUrl === currentUrl(),
      facilitatorUrl: detected.facilitatorUrl,
      mode: detected.mode,
      siteKey: detected.siteKey,
      optimistic: detected.optimistic,
      signal: detected.signal,
      price, // Include price at top level
      network, // Include network at top level
      origin: window.location.origin,
      url: window.location.href,
    },
    (response: Record<string, unknown> | undefined) => {
      if (!response) return;

      if (response['blocked']) {
        // Site is denylisted: tear down bridge and stop observing.
        // Act as if the extension is not present.
        destroyBridge();
        if (stopObserving) {
          stopObserving();
          stopObserving = null;
        }
        lastDetected = null;
        return;
      }

      // If autoPaid, the service worker already handled payment and sent
      // PAYMENT_OPTIMISTIC to unlock content. No further action needed.
    },
  );
}

async function handleLeave(): Promise<void> {
  if (!lastDetected) return;
  try {
    await chrome.runtime.sendMessage({ type: 'PAGE_LEFT', pageId });
  } catch {
    // The extension was reloaded or updated: there is no one left to tell
  }
}

function currentUrl(): string {
  return window.location.href.split('#')[0] ?? '';
}

function trackPayment(message: unknown): void {
  const type = (message as { type?: unknown } | null)?.type;
  const success = (message as { success?: unknown } | null)?.success;
  if (type === 'PAYMENT_OPTIMISTIC' || (type === 'PAYMENT_COMPLETE' && success === true)) {
    paidUrl = currentUrl();
  } else if (type === 'PAYMENT_SETTLE_FAILED') {
    paidUrl = null;
  }
}

// Skip initialization entirely on non-HTTPS pages
if (window.location.protocol === 'https:') {
  // Initialize bridge for SDK <-> SW messaging
  initBridge();

  // Scan immediately for existing meta tags
  const existing = scanForPaperwall();
  if (existing) {
    handleDetection(existing);
  }

  // Observe for dynamically added and removed meta tags
  stopObserving = observeForPaperwall(handleDetection, () => {
    void handleLeave();
    lastDetected = null;
  });

  chrome.runtime.onMessage.addListener(trackPayment);

  window.addEventListener('pagehide', () => void handleLeave());
  // Going back can restore this document from memory without running the script
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && lastDetected) handleDetection(lastDetected);
  });
}
