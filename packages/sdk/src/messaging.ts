import type { PaperwallConfig, PaymentReceipt, PaymentError, OptimisticAccessInfo } from './types';

/** How long to wait for payment result before timing out (ms). */
const PAYMENT_TIMEOUT_MS = 120_000;

/** How long to wait for PONG response to ping (ms). */
const PING_TIMEOUT_MS = 2_000;

/** Active message handler reference for cleanup. */
let activeHandler: ((event: MessageEvent) => void) | null = null;

/** Active payment timeout ID for cleanup. */
let paymentTimeoutId: ReturnType<typeof setTimeout> | null = null;

/**
 * Posts a PAPERWALL_PAYMENT_REQUIRED message to the window and
 * listens for a PAPERWALL_PAYMENT_RESULT response.
 *
 * Fires onPaymentSuccess or onPaymentError callbacks accordingly.
 * Times out after 120 seconds with a TIMEOUT error.
 */
export function initMessaging(
  config: PaperwallConfig,
  requestId: string = crypto.randomUUID(),
): void {
  // Clean up any previous listener
  destroyMessaging();

  // Post payment required message for extension to pick up
  window.postMessage(
    {
      type: 'PAPERWALL_PAYMENT_REQUIRED',
      requestId,
      facilitatorUrl: config.facilitatorUrl,
      ...(config.payTo ? { payTo: config.payTo } : {}),
      price: config.price,
      network: config.network ?? '',
      mode: config.mode,
      publisherKey: config.publisherKey,
      siteKey: config.publisherKey,
    },
    window.location.origin,
  );

  // Listen for payment result or signature from extension
  const handler = (event: MessageEvent): void => {
    const data = event.data;
    if (!data || typeof data !== 'object') return;

    // Handle server mode: extension sends signature for publisher to settle
    if (data.type === 'PAPERWALL_SIGNATURE' && data.requestId === requestId) {
      if (config.mode === 'server' && config.paymentUrl) {
        handleServerModeSignature(config, requestId, data);
      }
      return;
    }

    if (data.type !== 'PAPERWALL_PAYMENT_RESULT') return;
    if (data.requestId !== requestId) return;

    // Optimistic result: fire callback but keep listening for confirmation
    if (data.optimistic && data.success) {
      if (config.onOptimisticAccess) {
        config.onOptimisticAccess({
          url: window.location.href,
          amount: (data.receipt as Record<string, unknown>)?.['amount'] as string ?? config.price,
          requestId,
        });
      }
      // Do NOT clear timeout or remove handler — wait for confirmed/failed
      return;
    }

    // Final result (confirmed or failed): clear timeout
    if (paymentTimeoutId !== null) {
      clearTimeout(paymentTimeoutId);
      paymentTimeoutId = null;
    }

    // After a failure the reader can pay again, so keep listening
    if (data.success && activeHandler) {
      window.removeEventListener('message', activeHandler);
      activeHandler = null;
    }

    if (data.success && config.onPaymentSuccess) {
      const raw = data.receipt as Record<string, unknown>;
      const receipt: PaymentReceipt = {
        requestId: (raw.requestId as string) ?? requestId,
        txHash: (raw.txHash as string) ?? '',
        network: (raw.network as string) ?? config.network ?? '',
        amount: (raw.amount as string) ?? config.price,
        from: (raw.from as string) ?? '',
        to: (raw.to as string) ?? config.payTo ?? '',
        settledAt: (raw.settledAt as string) ?? new Date().toISOString(),
        success: true,
        payer: (raw.from as string) ?? '',
        payTo: (raw.to as string) ?? config.payTo ?? '',
        resource: window.location.href,
      };
      config.onPaymentSuccess(receipt);
    } else if (!data.success && config.onPaymentError) {
      config.onPaymentError(toPaymentError(data.error, requestId));
    }
  };

  activeHandler = handler;
  window.addEventListener('message', handler);

  // Set payment timeout
  paymentTimeoutId = setTimeout(() => {
    if (config.onPaymentError) {
      config.onPaymentError({
        code: 'TIMEOUT',
        message: 'Payment timed out after 120 seconds',
        requestId,
      });
    }
  }, PAYMENT_TIMEOUT_MS);
}

/**
 * The extension reports failures as plain strings; callers get a PaymentError.
 */
function toPaymentError(error: unknown, requestId: string): PaymentError {
  if (error && typeof error === 'object') return error as PaymentError;
  return {
    code: 'UNKNOWN',
    message: typeof error === 'string' && error ? error : 'Payment failed',
    requestId,
  };
}

/**
 * Sends a PAPERWALL_PING message and returns a promise that resolves
 * to true if the extension responds with PAPERWALL_PONG within 2 seconds,
 * or false on timeout.
 */
export function sendPing(): Promise<boolean> {
  window.postMessage({ type: 'PAPERWALL_PING' }, window.location.origin);

  return new Promise<boolean>((resolve) => {
    let resolved = false;

    const handler = (event: MessageEvent): void => {
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      if (data.type !== 'PAPERWALL_PONG') return;

      if (!resolved) {
        resolved = true;
        window.removeEventListener('message', handler);
        clearTimeout(timeoutId);
        resolve(true);
      }
    };

    window.addEventListener('message', handler);

    const timeoutId = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        window.removeEventListener('message', handler);
        resolve(false);
      }
    }, PING_TIMEOUT_MS);
  });
}

/**
 * Handles server-mode signature from extension.
 * Forwards signature + authorization to the publisher's paymentUrl.
 */
async function handleServerModeSignature(
  config: PaperwallConfig,
  requestId: string,
  data: Record<string, unknown>,
): Promise<void> {
  const payload = data.payload as Record<string, unknown> | undefined;
  if (!payload || !config.paymentUrl) return;

  try {
    const response = await fetch(config.paymentUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        signature: payload.signature,
        authorization: payload.authorization,
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      if (config.onPaymentError) {
        config.onPaymentError({
          code: 'FACILITATOR_ERROR',
          message: `Server-mode payment failed: ${body}`,
          requestId,
        });
      }
      return;
    }

    const result = (await response.json()) as Record<string, unknown>;
    if (config.onPaymentSuccess) {
      config.onPaymentSuccess({
        requestId,
        txHash: (result.txHash as string) ?? '',
        network: config.network ?? '',
        amount: config.price,
        from: (payload.from as string) ?? '',
        to: config.payTo ?? '',
        settledAt: (result.settledAt as string) ?? new Date().toISOString(),
        success: true,
        payer: (payload.from as string) ?? '',
        payTo: config.payTo ?? '',
        resource: window.location.href,
      });
    }
  } catch (err) {
    if (config.onPaymentError) {
      config.onPaymentError({
        code: 'NETWORK_ERROR',
        message: err instanceof Error ? err.message : 'Server-mode payment failed',
        requestId,
      });
    }
  }
}

/**
 * Removes the active message listener and clears any pending timeouts.
 */
export function destroyMessaging(): void {
  if (activeHandler) {
    window.removeEventListener('message', activeHandler);
    activeHandler = null;
  }

  if (paymentTimeoutId !== null) {
    clearTimeout(paymentTimeoutId);
    paymentTimeoutId = null;
  }
}
