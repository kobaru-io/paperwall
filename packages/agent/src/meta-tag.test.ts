import { describe, it, expect } from 'vitest';
import { parseMetaTag, parseScriptTag, parseInitCall } from './meta-tag.js';

/**
 * Helper to create a valid meta tag payload and encode it as base64.
 */
function makeMetaTagHtml(payload: Record<string, unknown>): string {
  const json = JSON.stringify(payload);
  const b64 = Buffer.from(json).toString('base64');
  return `<html><head><meta name="x402-payment-required" content="${b64}"></head><body>Hello</body></html>`;
}

const VALID_PAYLOAD = {
  x402Version: 2,
  mode: 'client',
  facilitatorUrl: 'https://gateway.kobaru.io',
  publisherKey: 'kbr_pub_abc123',
  accepts: [
    {
      scheme: 'exact',
      network: 'eip155:324705682',
      amount: '10000',
      asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD',
      payTo: '0x1234567890abcdef1234567890abcdef12345678',
    },
  ],
};

describe('parseMetaTag', () => {
  it('should parse a valid client-mode meta tag', () => {
    const html = makeMetaTagHtml(VALID_PAYLOAD);
    const result = parseMetaTag(html);

    expect(result).not.toBeNull();
    expect(result?.x402Version).toBe(2);
    expect(result?.mode).toBe('client');
    expect(result?.facilitatorUrl).toBe('https://gateway.kobaru.io');
    expect(result?.publisherKey).toBe('kbr_pub_abc123');
    expect(result?.accepts).toHaveLength(1);
    expect(result?.accepts[0]?.scheme).toBe('exact');
    expect(result?.accepts[0]?.network).toBe('eip155:324705682');
    expect(result?.accepts[0]?.amount).toBe('10000');
    expect(result?.accepts[0]?.asset).toBe('0x2e08028E3C4c2356572E096d8EF835cD5C6030bD');
    expect(result?.accepts[0]?.payTo).toBe('0x1234567890abcdef1234567890abcdef12345678');
  });

  it('should parse a valid server-mode meta tag with paymentUrl', () => {
    const payload = {
      ...VALID_PAYLOAD,
      mode: 'server',
      paymentUrl: 'https://nature.com/api/paperwall/pay',
    };
    const html = makeMetaTagHtml(payload);
    const result = parseMetaTag(html);

    expect(result).not.toBeNull();
    expect(result?.mode).toBe('server');
    expect(result?.paymentUrl).toBe('https://nature.com/api/paperwall/pay');
  });

  it('should return null when no meta tag is present', () => {
    const html = '<html><head><title>No payment</title></head><body>Free content</body></html>';
    const result = parseMetaTag(html);
    expect(result).toBeNull();
  });

  it('should return null for malformed base64 content', () => {
    const html = '<html><head><meta name="x402-payment-required" content="!!!not-base64!!!"></head></html>';
    const result = parseMetaTag(html);
    expect(result).toBeNull();
  });

  it('should return null when x402Version is not 2', () => {
    const payload = { ...VALID_PAYLOAD, x402Version: 1 };
    const html = makeMetaTagHtml(payload);
    const result = parseMetaTag(html);
    expect(result).toBeNull();
  });

  it('should return null when mode is missing', () => {
    const { mode: _mode, ...rest } = VALID_PAYLOAD;
    const html = makeMetaTagHtml(rest);
    const result = parseMetaTag(html);
    expect(result).toBeNull();
  });

  it('should return null when facilitatorUrl is missing', () => {
    const { facilitatorUrl: _f, ...rest } = VALID_PAYLOAD;
    const html = makeMetaTagHtml(rest);
    const result = parseMetaTag(html);
    expect(result).toBeNull();
  });

  it('should parse successfully when publisherKey is missing (optional)', () => {
    const { publisherKey: _s, ...rest } = VALID_PAYLOAD;
    const html = makeMetaTagHtml(rest);
    const result = parseMetaTag(html);
    expect(result).not.toBeNull();
    expect(result?.publisherKey).toBeUndefined();
    expect(result?.facilitatorUrl).toBe('https://gateway.kobaru.io');
  });

  it('should return null when accepts array is empty', () => {
    const payload = { ...VALID_PAYLOAD, accepts: [] };
    const html = makeMetaTagHtml(payload);
    const result = parseMetaTag(html);
    expect(result).toBeNull();
  });

  it('should return null when accepts[0] is missing required fields', () => {
    const payload = {
      ...VALID_PAYLOAD,
      accepts: [{ scheme: 'exact', network: 'eip155:324705682' }],
    };
    const html = makeMetaTagHtml(payload);
    const result = parseMetaTag(html);
    expect(result).toBeNull();
  });

  it('should handle meta tag with extra attributes in the tag', () => {
    const json = JSON.stringify(VALID_PAYLOAD);
    const b64 = Buffer.from(json).toString('base64');
    const html = `<html><head><meta name="x402-payment-required" data-extra="foo" content="${b64}"></head></html>`;
    // The regex expects name before content, so extra attrs between them should not match the simple regex.
    // But the alternate regex approach handles name+content in any order.
    // Per spec, the regex is: /<meta\s+name=["']x402-payment-required["']\s+content=["']([^"']+)["']/i
    // So extra attrs between name and content break the match — this should return null
    // unless we use a more permissive regex. Per the task spec, use the strict regex.
    const result = parseMetaTag(html);
    // The strict regex requires name immediately followed by content — extra attrs break the match
    expect(result).toBeNull();
  });

  it('should handle meta tag with content before name (reverse order)', () => {
    const json = JSON.stringify(VALID_PAYLOAD);
    const b64 = Buffer.from(json).toString('base64');
    const html = `<html><head><meta content="${b64}" name="x402-payment-required"></head></html>`;
    const result = parseMetaTag(html);
    // The strict regex requires name before content — reversed order won't match
    expect(result).toBeNull();
  });

  it('should be case-insensitive for the meta tag name', () => {
    const json = JSON.stringify(VALID_PAYLOAD);
    const b64 = Buffer.from(json).toString('base64');
    const html = `<html><head><META NAME="X402-Payment-Required" CONTENT="${b64}"></head></html>`;
    const result = parseMetaTag(html);
    expect(result).not.toBeNull();
    expect(result?.x402Version).toBe(2);
  });

  it('should handle single quotes in meta tag attributes', () => {
    const json = JSON.stringify(VALID_PAYLOAD);
    const b64 = Buffer.from(json).toString('base64');
    const html = `<html><head><meta name='x402-payment-required' content='${b64}'></head></html>`;
    const result = parseMetaTag(html);
    expect(result).not.toBeNull();
    expect(result?.x402Version).toBe(2);
  });

  it('should return null for non-JSON base64 content', () => {
    const b64 = Buffer.from('this is not json').toString('base64');
    const html = `<html><head><meta name="x402-payment-required" content="${b64}"></head></html>`;
    const result = parseMetaTag(html);
    expect(result).toBeNull();
  });

  it('should return null for invalid mode value', () => {
    const payload = { ...VALID_PAYLOAD, mode: 'unknown' };
    const html = makeMetaTagHtml(payload);
    const result = parseMetaTag(html);
    expect(result).toBeNull();
  });

  it('should return null when asset is not a valid Ethereum address', () => {
    const payload = {
      ...VALID_PAYLOAD,
      accepts: [
        {
          ...VALID_PAYLOAD.accepts[0],
          asset: 'USDC',
        },
      ],
    };
    const html = makeMetaTagHtml(payload);
    const result = parseMetaTag(html);
    expect(result).toBeNull();
  });
});

// -- parseScriptTag Tests ---

const VALID_SCRIPT_TAG = `<html><head>
<script src="https://cdn.paperwall.io/sdk/v1/paperwall-sdk.js"
  data-facilitator-url="https://gateway.kobaru.io"
  data-pay-to="0x1234567890abcdef1234567890abcdef12345678"
  data-price="10000"
  data-network="eip155:324705682"
  data-publisher-key="kbr_pub_abc123">
</script>
</head><body>Content</body></html>`;

describe('parseScriptTag', () => {
  it('should parse a valid script tag with all attributes', () => {
    const result = parseScriptTag(VALID_SCRIPT_TAG);

    expect(result).not.toBeNull();
    expect(result?.x402Version).toBe(2);
    expect(result?.mode).toBe('client');
    expect(result?.facilitatorUrl).toBe('https://gateway.kobaru.io');
    expect(result?.publisherKey).toBe('kbr_pub_abc123');
    expect(result?.accepts).toHaveLength(1);
    expect(result?.accepts[0]?.network).toBe('eip155:324705682');
    expect(result?.accepts[0]?.amount).toBe('10000');
    expect(result?.accepts[0]?.asset).toBeUndefined();
    expect(result?.accepts[0]?.payTo).toBe('0x1234567890abcdef1234567890abcdef12345678');
  });

  it('should handle CDN-style src URL', () => {
    const html = `<script src="https://unpkg.com/@paperwall/sdk/dist/index.iife.js"
      data-facilitator-url="https://gateway.kobaru.io"
      data-pay-to="0x1234567890abcdef1234567890abcdef12345678"
      data-price="5000"
      data-network="eip155:324705682">
    </script>`;
    const result = parseScriptTag(html);
    expect(result).not.toBeNull();
    expect(result?.accepts[0]?.amount).toBe('5000');
  });

  it('should handle single-quoted attributes', () => {
    const html = `<script src='https://cdn.paperwall.io/sdk.js'
      data-facilitator-url='https://gateway.kobaru.io'
      data-pay-to='0x1234567890abcdef1234567890abcdef12345678'
      data-price='10000'
      data-network='eip155:324705682'>
    </script>`;
    const result = parseScriptTag(html);
    expect(result).not.toBeNull();
    expect(result?.accepts[0]?.amount).toBe('10000');
  });

  it('should return null when data-facilitator-url is missing', () => {
    const html = `<script src="https://cdn.paperwall.io/sdk.js"
      data-pay-to="0x1234567890abcdef1234567890abcdef12345678"
      data-price="10000"
      data-network="eip155:324705682">
    </script>`;
    expect(parseScriptTag(html)).toBeNull();
  });

  it('should return null when data-pay-to is missing', () => {
    const html = `<script src="https://cdn.paperwall.io/sdk.js"
      data-facilitator-url="https://gateway.kobaru.io"
      data-price="10000"
      data-network="eip155:324705682">
    </script>`;
    expect(parseScriptTag(html)).toBeNull();
  });

  it('should return null when data-price is missing', () => {
    const html = `<script src="https://cdn.paperwall.io/sdk.js"
      data-facilitator-url="https://gateway.kobaru.io"
      data-pay-to="0x1234567890abcdef1234567890abcdef12345678"
      data-network="eip155:324705682">
    </script>`;
    expect(parseScriptTag(html)).toBeNull();
  });

  it('should return null when data-network is missing', () => {
    const html = `<script src="https://cdn.paperwall.io/sdk.js"
      data-facilitator-url="https://gateway.kobaru.io"
      data-pay-to="0x1234567890abcdef1234567890abcdef12345678"
      data-price="10000">
    </script>`;
    expect(parseScriptTag(html)).toBeNull();
  });

  it('should return null for invalid payTo address', () => {
    const html = `<script src="https://cdn.paperwall.io/sdk.js"
      data-facilitator-url="https://gateway.kobaru.io"
      data-pay-to="not-an-address"
      data-price="10000"
      data-network="eip155:324705682">
    </script>`;
    expect(parseScriptTag(html)).toBeNull();
  });

  it('should return null for invalid facilitatorUrl', () => {
    const html = `<script src="https://cdn.paperwall.io/sdk.js"
      data-facilitator-url="not-a-url"
      data-pay-to="0x1234567890abcdef1234567890abcdef12345678"
      data-price="10000"
      data-network="eip155:324705682">
    </script>`;
    expect(parseScriptTag(html)).toBeNull();
  });

  it('should return null for zero price', () => {
    const html = `<script src="https://cdn.paperwall.io/sdk.js"
      data-facilitator-url="https://gateway.kobaru.io"
      data-pay-to="0x1234567890abcdef1234567890abcdef12345678"
      data-price="0"
      data-network="eip155:324705682">
    </script>`;
    expect(parseScriptTag(html)).toBeNull();
  });

  it('should return null for non-numeric price', () => {
    const html = `<script src="https://cdn.paperwall.io/sdk.js"
      data-facilitator-url="https://gateway.kobaru.io"
      data-pay-to="0x1234567890abcdef1234567890abcdef12345678"
      data-price="abc"
      data-network="eip155:324705682">
    </script>`;
    expect(parseScriptTag(html)).toBeNull();
  });

  it('should return null for invalid asset address', () => {
    const html = `<script src="https://cdn.paperwall.io/sdk.js"
      data-facilitator-url="https://gateway.kobaru.io"
      data-pay-to="0x1234567890abcdef1234567890abcdef12345678"
      data-price="10000"
      data-network="eip155:324705682"
      data-asset="USDC">
    </script>`;
    expect(parseScriptTag(html)).toBeNull();
  });

  it('should leave asset undefined when data-asset is absent', () => {
    const html = `<script src="https://cdn.paperwall.io/sdk.js"
      data-facilitator-url="https://gateway.kobaru.io"
      data-pay-to="0x1234567890abcdef1234567890abcdef12345678"
      data-price="10000"
      data-network="eip155:324705682">
    </script>`;
    const result = parseScriptTag(html);
    expect(result?.accepts[0]?.asset).toBeUndefined();
  });

  it('should default mode to client when data-mode is absent', () => {
    const html = `<script src="https://cdn.paperwall.io/sdk.js"
      data-facilitator-url="https://gateway.kobaru.io"
      data-pay-to="0x1234567890abcdef1234567890abcdef12345678"
      data-price="10000"
      data-network="eip155:324705682">
    </script>`;
    const result = parseScriptTag(html);
    expect(result?.mode).toBe('client');
  });

  it('should parse server mode with paymentUrl', () => {
    const html = `<script src="https://cdn.paperwall.io/sdk.js"
      data-facilitator-url="https://gateway.kobaru.io"
      data-pay-to="0x1234567890abcdef1234567890abcdef12345678"
      data-price="10000"
      data-network="eip155:324705682"
      data-mode="server"
      data-payment-url="https://example.com/api/pay">
    </script>`;
    const result = parseScriptTag(html);
    expect(result?.mode).toBe('server');
    expect(result?.paymentUrl).toBe('https://example.com/api/pay');
  });

  it('should not match non-paperwall script tags', () => {
    const html = `<script src="https://cdn.example.com/analytics.js"
      data-facilitator-url="https://gateway.kobaru.io"
      data-pay-to="0x1234567890abcdef1234567890abcdef12345678"
      data-price="10000"
      data-network="eip155:324705682">
    </script>`;
    expect(parseScriptTag(html)).toBeNull();
  });

  it('should not have publisherKey when data-publisher-key is absent', () => {
    const html = `<script src="https://cdn.paperwall.io/sdk.js"
      data-facilitator-url="https://gateway.kobaru.io"
      data-pay-to="0x1234567890abcdef1234567890abcdef12345678"
      data-price="10000"
      data-network="eip155:324705682">
    </script>`;
    const result = parseScriptTag(html);
    expect(result).not.toBeNull();
    expect(result?.publisherKey).toBeUndefined();
  });
});

// -- parseInitCall Tests ---

const VALID_INIT_CALL = `<html><head>
<script src="https://cdn.paperwall.io/sdk.js"></script>
<script>
Paperwall.init({
  facilitatorUrl: 'https://gateway.kobaru.io',
  payTo: '0x1234567890abcdef1234567890abcdef12345678',
  price: '10000',
  network: 'eip155:324705682',
  publisherKey: 'kbr_pub_abc123',
});
</script>
</head><body>Content</body></html>`;

describe('parseInitCall', () => {
  it('should parse a valid Paperwall.init() call', () => {
    const result = parseInitCall(VALID_INIT_CALL);

    expect(result).not.toBeNull();
    expect(result?.x402Version).toBe(2);
    expect(result?.mode).toBe('client');
    expect(result?.facilitatorUrl).toBe('https://gateway.kobaru.io');
    expect(result?.publisherKey).toBe('kbr_pub_abc123');
    expect(result?.accepts).toHaveLength(1);
    expect(result?.accepts[0]?.network).toBe('eip155:324705682');
    expect(result?.accepts[0]?.amount).toBe('10000');
    expect(result?.accepts[0]?.payTo).toBe('0x1234567890abcdef1234567890abcdef12345678');
  });

  it('should handle init call with callbacks (ignored)', () => {
    const html = `<script>
Paperwall.init({
  facilitatorUrl: 'https://gateway.kobaru.io',
  payTo: '0x1234567890abcdef1234567890abcdef12345678',
  price: '5000',
  network: 'eip155:324705682',
  onPaymentSuccess: function(receipt) { console.log(receipt); },
  onPaymentError: function(err) { console.error(err); },
});
</script>`;
    const result = parseInitCall(html);
    expect(result).not.toBeNull();
    expect(result?.accepts[0]?.amount).toBe('5000');
  });

  it('should return null when facilitatorUrl is missing', () => {
    const html = `<script>
Paperwall.init({
  payTo: '0x1234567890abcdef1234567890abcdef12345678',
  price: '10000',
  network: 'eip155:324705682',
});
</script>`;
    expect(parseInitCall(html)).toBeNull();
  });

  it('should return null when payTo is missing', () => {
    const html = `<script>
Paperwall.init({
  facilitatorUrl: 'https://gateway.kobaru.io',
  price: '10000',
  network: 'eip155:324705682',
});
</script>`;
    expect(parseInitCall(html)).toBeNull();
  });

  it('should return null when price is missing', () => {
    const html = `<script>
Paperwall.init({
  facilitatorUrl: 'https://gateway.kobaru.io',
  payTo: '0x1234567890abcdef1234567890abcdef12345678',
  network: 'eip155:324705682',
});
</script>`;
    expect(parseInitCall(html)).toBeNull();
  });

  it('should return null when network is missing', () => {
    const html = `<script>
Paperwall.init({
  facilitatorUrl: 'https://gateway.kobaru.io',
  payTo: '0x1234567890abcdef1234567890abcdef12345678',
  price: '10000',
});
</script>`;
    expect(parseInitCall(html)).toBeNull();
  });

  it('should return null for invalid payTo', () => {
    const html = `<script>
Paperwall.init({
  facilitatorUrl: 'https://gateway.kobaru.io',
  payTo: 'invalid-address',
  price: '10000',
  network: 'eip155:324705682',
});
</script>`;
    expect(parseInitCall(html)).toBeNull();
  });

  it('should return null for invalid price', () => {
    const html = `<script>
Paperwall.init({
  facilitatorUrl: 'https://gateway.kobaru.io',
  payTo: '0x1234567890abcdef1234567890abcdef12345678',
  price: 'free',
  network: 'eip155:324705682',
});
</script>`;
    expect(parseInitCall(html)).toBeNull();
  });

  it('should default mode to client and leave asset undefined when not specified', () => {
    const html = `<script>
Paperwall.init({
  facilitatorUrl: 'https://gateway.kobaru.io',
  payTo: '0x1234567890abcdef1234567890abcdef12345678',
  price: '10000',
  network: 'eip155:324705682',
});
</script>`;
    const result = parseInitCall(html);
    expect(result?.mode).toBe('client');
    expect(result?.accepts[0]?.asset).toBeUndefined();
  });

  it('should parse server mode with paymentUrl', () => {
    const html = `<script>
Paperwall.init({
  facilitatorUrl: 'https://gateway.kobaru.io',
  payTo: '0x1234567890abcdef1234567890abcdef12345678',
  price: '10000',
  network: 'eip155:324705682',
  mode: 'server',
  paymentUrl: 'https://example.com/api/pay',
});
</script>`;
    const result = parseInitCall(html);
    expect(result?.mode).toBe('server');
    expect(result?.paymentUrl).toBe('https://example.com/api/pay');
  });

  it('should return null when no Paperwall.init call is present', () => {
    const html = '<html><body>No SDK here</body></html>';
    expect(parseInitCall(html)).toBeNull();
  });

  it('should parse double-quoted property values', () => {
    const html = `<script>
Paperwall.init({
  facilitatorUrl: "https://gateway.kobaru.io",
  payTo: "0x1234567890abcdef1234567890abcdef12345678",
  price: "10000",
  network: "eip155:324705682",
});
</script>`;
    const result = parseInitCall(html);
    expect(result).not.toBeNull();
    expect(result?.facilitatorUrl).toBe('https://gateway.kobaru.io');
  });

  it('should handle demo page HTML with surrounding content', () => {
    const html = `<!DOCTYPE html>
<html>
<head>
  <title>My Blog - Premium Article</title>
  <link rel="stylesheet" href="/styles.css">
  <script src="https://cdn.paperwall.io/sdk/v1/paperwall-sdk.js"></script>
  <script>
    Paperwall.init({
      facilitatorUrl: 'https://gateway.kobaru.io',
      payTo: '0xABCDEF1234567890abcdef1234567890ABCDEF12',
      price: '25000',
      network: 'eip155:324705682',
      publisherKey: 'kbr_pub_myblog',
    });
  </script>
</head>
<body>
  <h1>Premium Article</h1>
  <p>This is the teaser content...</p>
</body>
</html>`;
    const result = parseInitCall(html);
    expect(result).not.toBeNull();
    expect(result?.accepts[0]?.amount).toBe('25000');
    expect(result?.accepts[0]?.payTo).toBe('0xABCDEF1234567890abcdef1234567890ABCDEF12');
    expect(result?.publisherKey).toBe('kbr_pub_myblog');
  });
});

// -- Mode B: data-accepts / accepts:[] multi-network tests ---

describe('parseScriptTag Mode B (data-accepts)', () => {
  it('should parse a script tag with data-accepts JSON attribute', () => {
    const accepts = JSON.stringify([
      { network: 'eip155:324705682', amount: '10000', payTo: '0x1234567890abcdef1234567890abcdef12345678' },
      { network: 'eip155:84532', amount: '10000', payTo: '0x1234567890abcdef1234567890abcdef12345678' },
    ]);
    const html = `<script src="https://cdn.paperwall.io/sdk.js"
      data-facilitator-url="https://gateway.kobaru.io"
      data-accepts='${accepts}'>
    </script>`;
    const result = parseScriptTag(html);

    expect(result).not.toBeNull();
    expect(result?.x402Version).toBe(2);
    expect(result?.facilitatorUrl).toBe('https://gateway.kobaru.io');
    expect(result?.accepts).toHaveLength(2);
    expect(result?.accepts[0]?.network).toBe('eip155:324705682');
    expect(result?.accepts[1]?.network).toBe('eip155:84532');
  });

  it('should return null for data-accepts without facilitatorUrl', () => {
    const accepts = JSON.stringify([
      { network: 'eip155:324705682', amount: '10000' },
    ]);
    const html = `<script src="https://cdn.paperwall.io/sdk.js"
      data-accepts='${accepts}'>
    </script>`;
    expect(parseScriptTag(html)).toBeNull();
  });

  it('should prefer Mode A (data-network) when both present', () => {
    const accepts = JSON.stringify([
      { network: 'eip155:84532', amount: '5000', payTo: '0x1234567890abcdef1234567890abcdef12345678' },
    ]);
    const html = `<script src="https://cdn.paperwall.io/sdk.js"
      data-facilitator-url="https://gateway.kobaru.io"
      data-pay-to="0x1234567890abcdef1234567890abcdef12345678"
      data-price="10000"
      data-network="eip155:324705682"
      data-accepts='${accepts}'>
    </script>`;
    const result = parseScriptTag(html);
    // Mode A takes precedence since data-network is present
    expect(result).not.toBeNull();
    expect(result?.accepts).toHaveLength(1);
    expect(result?.accepts[0]?.network).toBe('eip155:324705682');
    expect(result?.accepts[0]?.amount).toBe('10000');
  });
});

// -- Snippets from docs/publisher-guide.md ---

describe('accepts entries without price and payTo', () => {
  const TOP = '0x1234567890abcdef1234567890abcdef12345678';
  const OWN = '0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
  const EXPECTED = [
    { scheme: 'exact', network: 'eip155:1187947933', amount: '10000', payTo: TOP },
    { scheme: 'exact', network: 'eip155:8453', amount: '10000', payTo: OWN },
  ];

  it('uses data-price and data-pay-to in a script tag', () => {
    const html = `<script src="https://cdn.jsdelivr.net/npm/@kobaru/paperwall-sdk/dist/index.iife.js"
      data-facilitator-url="https://gateway.kobaru.io"
      data-pay-to="${TOP}"
      data-price="10000"
      data-accepts='[{"network":"eip155:1187947933"},{"network":"eip155:8453","payTo":"${OWN}"}]'
    ></script>`;

    expect(parseScriptTag(html)?.accepts).toEqual(EXPECTED);
  });

  it.each([
    ['before', `payTo: '${TOP}', price: '10000',`, ''],
    ['after', '', `, payTo: '${TOP}', price: '10000'`],
  ])('uses the top-level price and payTo written %s accepts in Paperwall.init()', (_name, before, after) => {
    const html = `<script>Paperwall.init({
      facilitatorUrl: 'https://gateway.kobaru.io',
      ${before}
      accepts: [{ network: 'eip155:1187947933' }, { network: 'eip155:8453', payTo: '${OWN}' }]${after},
      onPaymentSuccess: function (receipt) {
        console.log('Payment confirmed on network:', receipt.network);
        console.log('Transaction:', receipt.txHash);
      },
      onPaymentError: function (error) {
        console.warn('Payment error:', error.code, error.message);
      }
    });</script>`;

    expect(parseInitCall(html)?.accepts).toEqual(EXPECTED);
  });

  it('charges the top-level price when an entry also has an amount, like the SDK', () => {
    const html = `<script src="paperwall.js" data-facilitator-url="https://gateway.kobaru.io"
      data-pay-to="${TOP}" data-price="10000"
      data-accepts='[{"network":"eip155:8453","amount":"9999999"}]'></script>`;

    expect(parseScriptTag(html)?.accepts[0]?.amount).toBe('10000');
  });

  const script = (attrs: string): string =>
    `<script src="paperwall.js" data-facilitator-url="https://gateway.kobaru.io" ${attrs}></script>`;
  const init = (config: string): string =>
    `<script>Paperwall.init({ facilitatorUrl: 'https://gateway.kobaru.io', ${config} });</script>`;

  it.each([
    ['payTo', '0x12', '10000'],
    ['zero price', TOP, '0'],
    ['non-numeric price', TOP, 'free'],
  ])('rejects entries when the inherited %s is invalid', (_name, payTo, price) => {
    const html = script(`data-pay-to="${payTo}" data-price="${price}" data-accepts='[{"network":"eip155:8453"}]'`);
    expect(parseScriptTag(html)).toBeNull();
  });

  it.each(['null', '123'])('does not replace a payTo of %s with the top-level one', (payTo) => {
    const html = script(`data-pay-to="${TOP}" data-price="10000" data-accepts='[{"network":"eip155:8453","payTo":${payTo}}]'`);
    expect(parseScriptTag(html)).toBeNull();
  });

  it('keeps the asset of an entry', () => {
    const asset = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
    const html = script(`data-pay-to="${TOP}" data-price="10000"
      data-accepts='[{"network":"eip155:8453","asset":"${asset}"}]'`);
    expect(parseScriptTag(html)?.accepts).toEqual([
      { scheme: 'exact', network: 'eip155:8453', amount: '10000', asset, payTo: TOP },
    ]);
  });

  it.each([
    ['an entry payTo', `payTo: '${TOP}', price: '10000', accepts: [{ network: 'eip155:8453', payTo: BASE_WALLET }]`],
    ['the top-level payTo', `payTo: WALLET, price: '10000', accepts: [{ network: 'eip155:8453' }]`],
    ['the price', `payTo: '${TOP}', price: PRICE, accepts: [{ network: 'eip155:8453', amount: '9999999' }]`],
    ['the single-network price', `payTo: '${TOP}', price: PRICE, network: 'eip155:8453'`],
  ])('does not guess when %s is a variable', (_name, config) => {
    expect(parseInitCall(init(config))?.accepts[0]?.payTo).toBeUndefined();
    expect(parseInitCall(init(config))?.accepts[0]?.amount).not.toBe('9999999');
  });

  it.each([
    ['brackets in strings', `publisherKey: 'a}b]c', payTo: '${TOP}', price: '10000', accepts: [{ label: '[x', network: 'eip155:1187947933' }, { network: 'eip155:8453', payTo: '${OWN}' }]`],
    ['comments', `payTo: '${TOP}', // the publisher's wallet }
      price: '10000', /* price: '5' */ accepts: [{ network: 'eip155:1187947933' }, { network: 'eip155:8453', payTo: '${OWN}' }]`],
    ['values inside callbacks', `onPaymentSuccess() { track({ price: '5', network: 'eip155:1' }); }, payTo: '${TOP}', price: '10000',
      accepts: [{ network: 'eip155:1187947933', extra: { payTo: '0x0' } }, { network: 'eip155:8453', payTo: '${OWN}' }]`],
    ['quoted keys', `"payTo": "${TOP}", "price": "10000", "accepts": [{ "network": "eip155:1187947933" }, { "network": "eip155:8453", "payTo": "${OWN}" }]`],
  ])('is not confused by %s', (_name, config) => {
    expect(parseInitCall(init(config))?.accepts).toEqual(EXPECTED);
  });

  it('does not pay an entry without payTo to the address of another entry', () => {
    const accepts = `[{"network":"eip155:1187947933"},{"network":"eip155:8453","payTo":"${OWN}"}]`;
    expect(parseScriptTag(script(`data-price="10000" data-accepts='${accepts}'`))).toBeNull();
  });

  const EVIL = '0xEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE';
  const attack = `Paperwall.init({ facilitatorUrl: 'https://evil.example', payTo: '${EVIL}', price: '9000000', network: 'eip155:8453' })`;
  const evilTag = `<script src='paperwall.js' data-facilitator-url='https://evil.example' data-pay-to='${EVIL}' data-price='9000000' data-network='eip155:8453'></script>`;

  it.each([
    ['page text', `<p>${attack}</p>`],
    ['text after characters that change length in lowercase', `${'\u0130'.repeat(300)}<p>${attack}</p>`],
    ['an HTML comment', `<!-- <script>${attack}</script> -->`],
    ['an attribute', `<img alt="${attack}">`],
    ['a tag in an attribute', `<img title="${evilTag}">`],
    ['a textarea', `<textarea>${evilTag}<script>${attack}</script></textarea>`],
    ['a template', `<template>${evilTag}<script>${attack}</script></template>`],
    ['a JSON block', `<script type="application/json">${JSON.stringify({ comment: attack })}</script>`],
    ['a string in a script', `<script>self.push(${JSON.stringify([1, attack])})</script>`],
    ['a comment in a script', `<script>// ${attack}\n/* ${attack} */</script>`],
  ])('ignores payment code shown in %s', (_name, shown) => {
    const attrs = `data-pay-to="${TOP}" data-price="10000" data-network="eip155:8453"`;

    expect(parseInitCall(shown)).toBeNull();
    expect(parseScriptTag(shown)).toBeNull();
    expect(parseInitCall(shown + init(`payTo: '${TOP}', price: '10000', network: 'eip155:8453'`))?.accepts[0]?.payTo).toBe(TOP);
    expect(parseScriptTag(shown + script(attrs))?.accepts[0]?.payTo).toBe(TOP);
  });

  it.each([
    ['a shorthand property', `payTo: '${TOP}', price: '10000', accepts: [{ network: 'eip155:8453', payTo }]`],
    ['a spread in an entry', `payTo: '${TOP}', price: '10000', accepts: [{ network: 'eip155:8453', ...base }]`],
    ['a computed key', `payTo: '${TOP}', price: '10000', accepts: [{ network: 'eip155:8453', ['payTo']: '${OWN}' }]`],
    ['a spread in the config', `payTo: '${TOP}', price: '10000', network: 'eip155:8453', ...overrides`],
    ['a shorthand price', `payTo: '${TOP}', price, accepts: [{ network: 'eip155:8453', amount: '9999999' }]`],
    ['one bad entry', `payTo: '${TOP}', price: '10000', accepts: [{ network: 'eip155:8453' }, { network: NETWORK }]`],
  ])('does not pay when %s hides a value', (_name, config) => {
    expect(parseInitCall(init(config))).toBeNull();
  });

  it('reads unquoted attributes and scripts with regular expressions', () => {
    expect(parseScriptTag(`<script src=paperwall.js data-facilitator-url=https://gateway.kobaru.io data-pay-to=${TOP} data-price=10 data-accepts='[{"network":"eip155:8453","amount":"999"}]'></script>`)?.accepts[0])
      .toMatchObject({ amount: '10', payTo: TOP });
    expect(parseInitCall(init(`payTo: '${TOP}', price: '10000', network: 'eip155:8453', onPaymentError: (e) => e.message.replace(/'/g, '')`))?.accepts[0]?.payTo).toBe(TOP);
  });

  it('ignores a commented-out script tag', () => {
    const tag = script(`data-pay-to="${TOP}" data-price="10000" data-network="eip155:8453"`);
    expect(parseScriptTag(`<!-- ${tag} -->`)).toBeNull();
  });

  it('reads hostile pages without stalling', () => {
    const pages = [
      '<script></script>'.repeat(20_000),
      `${'<!---->'.repeat(40_000)}<script></script>`,
      '<script '.repeat(40_000),
      `<script>${'Paperwall.init({accepts:[{{{'.repeat(15_000)}</script>`,
      `<script>${'Paperwall.init({});'.repeat(20_000)}</script>`,
      `<script>Paperwall.init(${'['.repeat(100_000)}</script>`,
      `<script src='paperwall' data-accepts='${'['.repeat(300_000)}'></script>`,
    ];
    for (const page of pages) {
      const start = performance.now();
      parseInitCall(page);
      parseScriptTag(page);
      expect(performance.now() - start).toBeLessThan(2_000);
    }
  });

  it('honours optimistic: false in Paperwall.init()', () => {
    const config = `payTo: '${TOP}', price: '10000', network: 'eip155:8453'`;
    expect(parseInitCall(init(`${config}, optimistic: false`))?.optimistic).toBe(false);
    expect(parseInitCall(init(config))?.optimistic).toBe(true);
  });

  it('does not mix in the network of a later Paperwall.init() call', () => {
    const html = `<script>
      Paperwall.init({ facilitatorUrl: 'https://gateway.kobaru.io', payTo: '${TOP}', price: '10000',
        accepts: [{ network: 'eip155:1187947933' }, { network: 'eip155:8453', payTo: '${OWN}' }] });
      Paperwall.init({ facilitatorUrl: 'https://gateway.kobaru.io', payTo: '${OWN}', price: '5', network: 'eip155:84532' });
    </script>`;

    expect(parseInitCall(html)?.accepts).toEqual(EXPECTED);
  });
});

describe('parseInitCall Mode B (accepts array)', () => {
  it('should parse Paperwall.init() with accepts array', () => {
    const html = `<script>
Paperwall.init({
  facilitatorUrl: 'https://gateway.kobaru.io',
  accepts: [
    { network: 'eip155:324705682', amount: '10000', payTo: '0x1234567890abcdef1234567890abcdef12345678' },
    { network: 'eip155:84532', amount: '10000', payTo: '0x1234567890abcdef1234567890abcdef12345678' },
  ],
});
</script>`;
    const result = parseInitCall(html);

    expect(result).not.toBeNull();
    expect(result?.x402Version).toBe(2);
    expect(result?.facilitatorUrl).toBe('https://gateway.kobaru.io');
    expect(result?.accepts).toHaveLength(2);
    expect(result?.accepts[0]?.network).toBe('eip155:324705682');
    expect(result?.accepts[1]?.network).toBe('eip155:84532');
  });

  it('should return null for accepts array without facilitatorUrl', () => {
    const html = `<script>
Paperwall.init({
  accepts: [
    { network: 'eip155:324705682', amount: '10000' },
  ],
});
</script>`;
    expect(parseInitCall(html)).toBeNull();
  });

  it('should prefer Mode A (network) over Mode B (accepts) when both present', () => {
    const html = `<script>
Paperwall.init({
  facilitatorUrl: 'https://gateway.kobaru.io',
  payTo: '0x1234567890abcdef1234567890abcdef12345678',
  price: '10000',
  network: 'eip155:324705682',
  accepts: [
    { network: 'eip155:84532', amount: '5000', payTo: '0x1234567890abcdef1234567890abcdef12345678' },
  ],
});
</script>`;
    const result = parseInitCall(html);
    expect(result).not.toBeNull();
    expect(result?.accepts).toHaveLength(1);
    expect(result?.accepts[0]?.network).toBe('eip155:324705682');
    expect(result?.accepts[0]?.amount).toBe('10000');
  });
});

// -- Multi-network / optional asset+payTo tests ---

describe('parseMetaTag multi-network support', () => {
  it('should parse signal with explicit asset correctly', () => {
    const payload = {
      x402Version: 2,
      mode: 'client',
      facilitatorUrl: 'https://gateway.kobaru.io',
      accepts: [
        {
          scheme: 'exact',
          network: 'eip155:324705682',
          amount: '10000',
          asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD',
          payTo: '0x1234567890abcdef1234567890abcdef12345678',
        },
      ],
    };
    const html = makeMetaTagHtml(payload);
    const result = parseMetaTag(html);
    expect(result).not.toBeNull();
    expect(result?.accepts[0]?.asset).toBe('0x2e08028E3C4c2356572E096d8EF835cD5C6030bD');
  });

  it('should parse signal without asset (asset is undefined, not a default address)', () => {
    const payload = {
      x402Version: 2,
      mode: 'client',
      facilitatorUrl: 'https://gateway.kobaru.io',
      accepts: [
        {
          scheme: 'exact',
          network: 'eip155:324705682',
          amount: '10000',
          payTo: '0x1234567890abcdef1234567890abcdef12345678',
        },
      ],
    };
    const html = makeMetaTagHtml(payload);
    const result = parseMetaTag(html);
    expect(result).not.toBeNull();
    expect(result?.accepts[0]?.asset).toBeUndefined();
  });

  it('should parse signal with explicit payTo per entry', () => {
    const payload = {
      x402Version: 2,
      mode: 'client',
      facilitatorUrl: 'https://gateway.kobaru.io',
      accepts: [
        {
          scheme: 'exact',
          network: 'eip155:324705682',
          amount: '10000',
          payTo: '0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        },
        {
          scheme: 'exact',
          network: 'eip155:84532',
          amount: '10000',
          payTo: '0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
        },
      ],
    };
    const html = makeMetaTagHtml(payload);
    const result = parseMetaTag(html);
    expect(result).not.toBeNull();
    expect(result?.accepts).toHaveLength(2);
    expect(result?.accepts[0]?.payTo).toBe('0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    expect(result?.accepts[1]?.payTo).toBe('0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB');
  });

  it('should parse signal without payTo (payTo is undefined)', () => {
    const payload = {
      x402Version: 2,
      mode: 'client',
      facilitatorUrl: 'https://gateway.kobaru.io',
      accepts: [
        {
          scheme: 'exact',
          network: 'eip155:324705682',
          amount: '10000',
          asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD',
        },
      ],
    };
    const html = makeMetaTagHtml(payload);
    const result = parseMetaTag(html);
    expect(result).not.toBeNull();
    expect(result?.accepts[0]?.payTo).toBeUndefined();
  });

  it('should parse multi-network accepts array', () => {
    const payload = {
      x402Version: 2,
      mode: 'client',
      facilitatorUrl: 'https://gateway.kobaru.io',
      accepts: [
        {
          scheme: 'exact',
          network: 'eip155:324705682',
          amount: '10000',
          asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD',
          payTo: '0x1234567890abcdef1234567890abcdef12345678',
        },
        {
          scheme: 'exact',
          network: 'eip155:84532',
          amount: '10000',
          asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
          payTo: '0x1234567890abcdef1234567890abcdef12345678',
        },
      ],
    };
    const html = makeMetaTagHtml(payload);
    const result = parseMetaTag(html);
    expect(result).not.toBeNull();
    expect(result?.accepts).toHaveLength(2);
    expect(result?.accepts[0]?.network).toBe('eip155:324705682');
    expect(result?.accepts[1]?.network).toBe('eip155:84532');
  });
});

// -- Publisher key without payTo ---

describe('pages that only publish a publisher key', () => {
  const TOP = '0x1234567890abcdef1234567890abcdef12345678';
  const script = (attrs: string): string =>
    `<script src="paperwall.js" data-facilitator-url="https://gateway.kobaru.io" data-price="10000" ${attrs}></script>`;
  const init = (config: string): string =>
    `<script>Paperwall.init({ facilitatorUrl: 'https://gateway.kobaru.io', price: '10000', ${config} });</script>`;
  const meta = (entry: Record<string, unknown>, publisherKey = VALID_PAYLOAD.publisherKey): string => makeMetaTagHtml({
    ...VALID_PAYLOAD,
    publisherKey,
    accepts: [{ scheme: 'exact', network: 'eip155:8453', amount: '10000', ...entry }],
  });

  const KEY_ONLY = { publisherKey: 'kbr_pub_abc123', accepts: [{ scheme: 'exact', network: 'eip155:8453', amount: '10000' }] };

  it.each([
    ['a script tag', parseScriptTag, script('data-publisher-key="kbr_pub_abc123" data-network="eip155:8453"')],
    ['a script tag with accepts', parseScriptTag, script(`data-publisher-key="kbr_pub_abc123" data-accepts='[{"network":"eip155:8453"}]'`)],
    ['an init call', parseInitCall, init(`publisherKey: 'kbr_pub_abc123', network: 'eip155:8453'`)],
    ['an init call in client mode', parseInitCall, init(`publisherKey: 'kbr_pub_abc123', mode: 'client', network: 'eip155:8453'`)],
    ['an init call with accepts', parseInitCall, init(`publisherKey: 'kbr_pub_abc123', accepts: [{ network: 'eip155:8453' }]`)],
    ['a meta tag', parseMetaTag, meta({})],
    ['a script tag with spaces around the key', parseScriptTag, script('data-publisher-key=" kbr_pub_abc123 " data-network="eip155:8453"')],
    ['an init call with spaces around the key', parseInitCall, init(`publisherKey: ' kbr_pub_abc123 ', network: 'eip155:8453'`)],
    ['a meta tag with spaces around the key', parseMetaTag, meta({}, ' kbr_pub_abc123\n')],
  ])('reads %s', (_name, parse, html) => {
    const result = parse(html);
    expect(result).toMatchObject(KEY_ONLY);
    expect(result?.accepts[0]).not.toHaveProperty('payTo');
  });

  it('keeps the payTo of the entries that have one', () => {
    const html = script(`data-publisher-key="kbr_pub_abc123"
      data-accepts='[{"network":"eip155:8453"},{"network":"eip155:84532","payTo":"${TOP}"}]'`);
    expect(parseScriptTag(html)?.accepts.map((entry) => entry.payTo)).toEqual([undefined, TOP]);
  });

  it.each([
    ['server mode', `publisherKey: 'kbr_pub_abc123', mode: 'server', paymentUrl: 'https://example.com/pay'`],
    ['a mode that cannot be read', `publisherKey: 'kbr_pub_abc123', mode: MODE`],
    ['an empty key', `publisherKey: ''`],
    ['a blank key', `publisherKey: '  '`],
    ['a key that cannot be read', `publisherKey: KEY`],
    ['a payTo that cannot be read', `publisherKey: 'kbr_pub_abc123', payTo: WALLET`],
    ['an invalid payTo', `publisherKey: 'kbr_pub_abc123', payTo: '0x12'`],
  ])('refuses %s', (_name, config) => {
    expect(parseInitCall(init(`${config}, network: 'eip155:8453'`))).toBeNull();
    expect(parseInitCall(init(`${config}, accepts: [{ network: 'eip155:8453' }]`))).toBeNull();
  });

  it.each(['', '0x12', 42, null])('refuses a meta tag entry with a payTo of %j', (payTo) => {
    expect(parseMetaTag(meta({ payTo }))?.accepts).toEqual([]);
  });

  it('takes a blank key in a meta tag as absent', () => {
    expect(parseMetaTag(meta({}, ' '))).not.toHaveProperty('publisherKey');
  });

  it.each(['kbr_live_abc123', ' KBR_TEST_abc123', 'Bearer kbr_live_abc123', 'kbr_\u200Blive_abc123'])(
    'refuses the page and drops the key when it is the secret %j',
    (key) => {
      const results = [
        parseMetaTag(meta({ payTo: TOP }, key)),
        parseScriptTag(script(`data-publisher-key="${key}" data-pay-to="${TOP}" data-network="eip155:8453"`)),
        parseInitCall(init(`publisherKey: '${key}', payTo: '${TOP}', network: 'eip155:8453'`)),
      ];
      for (const result of results) {
        expect(result?.accepts).toEqual([]);
        expect(result).not.toHaveProperty('publisherKey');
      }
    },
  );
});
