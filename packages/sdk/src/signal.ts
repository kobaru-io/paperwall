import type { PaperwallConfig, PaymentOption, PaymentRequiredSignal } from './types';

const META_NAME = 'x402-payment-required';

/**
 * Builds a PaymentRequiredSignal from the SDK config.
 *
 * Supports two modes:
 * - Single-network: uses config.network (backwards compatible)
 * - Multi-network: uses config.accepts[] entries
 *
 * An option without a wallet has no payTo: the client resolves it from the publisher key.
 */
function buildSignal(config: PaperwallConfig): PaymentRequiredSignal {
  let accepts: PaymentOption[];

  if (config.accepts && config.accepts.length > 0) {
    // Multi-network mode: one entry per accepts[] entry
    accepts = config.accepts.map((entry) => {
      const payTo = entry.payTo ?? config.payTo;
      const option: PaymentOption = {
        scheme: 'exact',
        network: entry.network,
        amount: config.price,
        ...(entry.asset !== undefined ? { asset: entry.asset } : {}),
        ...(payTo ? { payTo } : {}),
      };
      return option;
    });
  } else {
    // Single-network mode (backwards compatible)
    const option: PaymentOption = {
      scheme: 'exact',
      network: config.network as string,
      amount: config.price,
      ...(config.asset !== undefined ? { asset: config.asset } : {}),
      ...(config.payTo ? { payTo: config.payTo } : {}),
    };
    accepts = [option];
  }

  return {
    x402Version: 2,
    resource: {
      url: window.location.href,
      description: '',
      mimeType: '',
    },
    accepts,
  };
}

/**
 * Emits a <meta name="x402-payment-required"> tag in the document head.
 * If a tag already exists, it is replaced (not duplicated).
 *
 * `requestId` goes into the tag so the extension can answer with the same ID
 * the SDK is listening for.
 */
export function emitSignal(config: PaperwallConfig, requestId?: string): void {
  removeSignal();

  const signal = buildSignal(config);
  const encoded = btoa(JSON.stringify(signal));

  const meta = document.createElement('meta');
  meta.name = META_NAME;
  meta.content = encoded;
  meta.setAttribute('data-facilitator-url', config.facilitatorUrl);
  meta.setAttribute('data-mode', config.mode);

  if (requestId) {
    meta.setAttribute('data-request-id', requestId);
  }

  // The old site key name is also sent, here and in the payment message, because
  // already installed extensions read only that one
  if (config.publisherKey) {
    meta.setAttribute('data-publisher-key', config.publisherKey);
    meta.setAttribute('data-site-key', config.publisherKey);
  }

  // Optimistic defaults to true; emit as data attribute for extension/agent to read
  const optimistic = config.optimistic !== false;
  meta.setAttribute('data-optimistic', String(optimistic));

  document.head.appendChild(meta);
}

/**
 * Removes the x402-payment-required meta tag from the document head.
 */
export function removeSignal(): void {
  const existing = document.querySelector(`meta[name="${META_NAME}"]`);
  if (existing) {
    existing.remove();
  }
}
