// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://example.com/article"}
import { describe, it, expect, beforeEach, vi } from 'vitest';

type RuntimeListener = (message: unknown) => void;

const sendMessage = vi.fn();
let runtimeListeners: RuntimeListener[] = [];

function addSignal(requestId = 'sdk-1'): HTMLMetaElement {
  const meta = document.createElement('meta');
  meta.name = 'x402-payment-required';
  meta.content = btoa(JSON.stringify({
    x402Version: 2,
    resource: { url: window.location.href },
    accepts: [{ scheme: 'exact', network: 'eip155:324705682', amount: '10000' }],
  }));
  meta.setAttribute('data-facilitator-url', 'https://gateway.kobaru.io');
  meta.setAttribute('data-request-id', requestId);
  document.head.appendChild(meta);
  return meta;
}

const sentOfType = (type: string) =>
  sendMessage.mock.calls.map((call) => call[0] as Record<string, unknown>).filter((m) => m['type'] === type);

function showFromMemory(): void {
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

// Each test loads a fresh copy of the script, so undo what the last copy left
// on the shared window.
const cleanups: Array<() => void> = [];

describe('content script page lifecycle', () => {
  beforeEach(async () => {
    cleanups.splice(0).forEach((cleanup) => cleanup());
    vi.restoreAllMocks();
    document.head.innerHTML = '';
    const observe = MutationObserver.prototype.observe;
    vi.spyOn(MutationObserver.prototype, 'observe').mockImplementation(function (this: MutationObserver, ...args) {
      cleanups.push(() => this.disconnect());
      observe.apply(this, args);
    });
    const addEventListener = window.addEventListener.bind(window);
    vi.spyOn(window, 'addEventListener').mockImplementation((type: string, listener: unknown) => {
      cleanups.push(() => window.removeEventListener(type, listener as EventListener));
      addEventListener(type, listener as EventListener);
    });
    runtimeListeners = [];
    sendMessage.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage,
        onMessage: { addListener: (l: RuntimeListener) => runtimeListeners.push(l), removeListener: vi.fn() },
      },
    });
    vi.resetModules();
    addSignal();
    await import('../src/content/index.js');
  });

  it('announces the page with its document ID and the request ID of the SDK', () => {
    expect(sentOfType('PAGE_HAS_PAPERWALL')).toHaveLength(1);
    expect(sentOfType('PAGE_HAS_PAPERWALL')[0]).toMatchObject({
      pageId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      requestId: 'sdk-1',
    });
  });

  it.each(['data-publisher-key', 'data-site-key'])('announces the publisher key of %s', async (attribute) => {
    document.querySelector('meta')!.setAttribute(attribute, 'kbr_pub_abc');
    vi.resetModules();
    await import('../src/content/index.js');

    expect(sentOfType('PAGE_HAS_PAPERWALL').at(-1)).toMatchObject({ publisherKey: 'kbr_pub_abc' });
  });

  it('tells the service worker when the reader leaves', () => {
    window.dispatchEvent(new Event('pagehide'));

    const pageId = sentOfType('PAGE_HAS_PAPERWALL')[0]?.['pageId'];
    expect(sentOfType('PAGE_LEFT')).toEqual([{ type: 'PAGE_LEFT', pageId }]);
  });

  it('announces a page restored from memory again, with the same ID', () => {
    showFromMemory();

    const ids = sentOfType('PAGE_HAS_PAPERWALL').map((m) => m['pageId']);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(1);
  });

  it('still shows the result after the page cleaned its own address', async () => {
    const received = vi.fn();
    window.addEventListener('message', (event) => received((event as MessageEvent).data?.type));
    const pageId = sentOfType('PAGE_HAS_PAPERWALL')[0]?.['pageId'];
    history.replaceState({}, '', '/clean');

    runtimeListeners.forEach((listener) =>
      listener({ type: 'PAYMENT_CONFIRMED', success: true, pageId, url: 'https://example.com/article' }));
    await flush();
    history.replaceState({}, '', '/article');

    expect(received).toHaveBeenCalledWith('PAPERWALL_PAYMENT_RESULT');
  });

  it('announces a normal load only once', () => {
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));

    expect(sentOfType('PAGE_HAS_PAPERWALL')).toHaveLength(1);
  });

  it.each([
    ['another document', { pageId: 'other', url: 'https://example.com/article' }],
    ['another URL of this document', { url: 'https://example.com/other' }],
  ])('does not show the page a result that belongs to %s', async (_name, identity) => {
    const received = vi.fn();
    const pageId = sentOfType('PAGE_HAS_PAPERWALL')[0]?.['pageId'];
    window.addEventListener('message', (event) => received((event as MessageEvent).data?.type));
    const deliver = (message: Record<string, unknown>): void =>
      runtimeListeners.forEach((listener) => listener({ type: 'PAYMENT_CONFIRMED', success: true, ...message }));

    deliver({ pageId, ...identity });
    await flush();
    expect(received).not.toHaveBeenCalled();

    deliver({ pageId, url: 'https://example.com/article' });
    await flush();
    expect(received).toHaveBeenCalledWith('PAPERWALL_PAYMENT_RESULT');
  });

  it('reports the page as left when the page removes its signal', async () => {
    document.querySelector('meta')?.remove();
    await flush();

    expect(sentOfType('PAGE_LEFT')).toHaveLength(1);
  });

  it('announces a replaced signal without leaving the page', async () => {
    document.querySelector('meta')?.remove();
    addSignal('sdk-2');
    await flush();

    expect(sentOfType('PAGE_LEFT')).toHaveLength(0);
    expect(sentOfType('PAGE_HAS_PAPERWALL').at(-1)?.['requestId']).toBe('sdk-2');
  });
});
