# Architecture

This document gives you a complete understanding of how Paperwall works -- from high-level component roles down to message formats, security boundaries, and on-chain settlement. Use it as a reference when doing code review, security review, or building new features.

## Table of Contents

1. [Overview](#overview)
2. [Trust tiers](#trust-tiers)
3. [Publisher SDK](#publisher-sdk)
4. [Browser extension](#browser-extension)
5. [Agent CLI](#agent-cli)
6. [AI agent skill](#ai-agent-skill)
7. [A2A Server](#a2a-server)
8. [Payment flow](#payment-flow)
9. [Security architecture](#security-architecture)
10. [Protocol details](#protocol-details)
11. [Data flow summary](#data-flow-summary)
12. [Integration testing](#integration-testing)

---

## Overview

Paperwall is a micropayment system that lets readers pay publishers as little as $0.01 USDC to access content. It uses low-fee blockchain networks and EIP-3009 (`TransferWithAuthorization`) so readers never pay gas directly.

The system has five components:

- **Publisher SDK** -- A tiny script tag (~5 KB) that publishers add to their pages. It advertises payment requirements to the reader's browser via a `<meta>` tag and `postMessage` signals.
- **Browser Extension** -- A Chrome MV3 extension that acts as a limited-scope wallet. It detects payment signals, manages an encrypted private key, signs EIP-712 authorizations, and communicates with the facilitator to settle payments on-chain.
- **Agent CLI** -- A headless Node.js tool that replicates the extension's payment flow for programmatic use. It adds budget controls, file-based storage, and support for HTTP 402 responses.
- **AI Agent Skill** -- An installer script and skill definition that integrates the Agent CLI with AI agents like Claude Code and Gemini CLI. It symlinks a skill file into the agent's skill directory and walks the user through wallet and budget setup.
- **A2A Server** -- An Agent-to-Agent protocol server (JSON-RPC 2.0) that wraps the Agent CLI's payment engine. Other AI agents discover it, send fetch requests, and receive content with structured AP2 receipts.

All five components share the same external dependency: a **facilitator service**, which defaults to `https://gateway.kobaru.io`. The facilitator provides EIP-712 domain info, verifies signatures, and submits on-chain transactions.

```mermaid
graph TB
    subgraph "Publisher Website"
        SDK["Paperwall SDK<br/>(IIFE, ~5 KB)<br/>- emits signal<br/>- shows badge<br/>- postMessage"]
    end

    subgraph "Chrome Extension"
        CS["Content Script<br/>- detector.ts<br/>- bridge.ts"]
        SW["Service Worker<br/>- wallet mgmt<br/>- EIP-712 sign<br/>- payment flow<br/>- history"]
        Popup["Popup UI<br/>- setup/unlock<br/>- dashboard<br/>- pay/reject"]

        CS -->|chrome.runtime.sendMessage| SW
        SW --> Popup
    end

    SDK -->|window.postMessage| CS

    Facilitator["Facilitator Service<br/>GET /supported<br/>POST /settle"]
    Blockchain["Blockchain<br/>(SKALE, Base)<br/>USDC transfers"]

    SW <--> Facilitator
    Facilitator --> Blockchain

    subgraph "Agent CLI"
        CLI["Wallet mgmt<br/>Budget controls<br/>Headless payments"]
        A2A["A2A Server<br/>Express + @a2a-js/sdk<br/>JSON-RPC 2.0<br/>AP2 receipts"]

        CLI --- A2A
    end

    Skill["AI Agent Skill<br/>paperwall setup<br/>Claude Code / Gemini CLI"]
    Skill -->|invokes CLI| CLI

    CLI -.->|Same facilitator| Facilitator
    CLI -.->|Same blockchain| Blockchain

    OtherAgents["Other AI Agents"]
    OtherAgents -->|A2A protocol| A2A
    A2A -.->|fetchWithPayment| Facilitator
    A2A -.->|On-chain settlement| Blockchain

    classDef publisher fill:#e1f5ff
    classDef extension fill:#ffe1f5
    classDef external fill:#f5ffe1
    classDef agent fill:#fff5e1
    classDef a2a fill:#e1ffe1
    classDef skill fill:#f5e1ff

    class SDK publisher
    class CS,SW,Popup extension
    class Facilitator,Blockchain external
    class CLI agent
    class A2A a2a
    class OtherAgents a2a
    class Skill skill
```

---

## Trust tiers

Paperwall supports three payment modes with different trust/complexity trade-offs:

| Tier | Who settles | Publisher setup | Backend required | Use case |
|------|-------------|-----------------|------------------|----------|
| **Tier 1: Client mode** | Extension calls facilitator | `<script>` tag only | No | Static sites, micropayments ($0.01-$0.10) |
| **Tier 2: Signed receipts** | Extension + cryptographic proof | `<script>` tag only | No | Medium value ($0.25-$1.00), audit trails |
| **Tier 3: Server mode** | Publisher's server | `<script>` + backend endpoint | Yes | High value ($5+), hard paywalls |

> **Why these tiers exist:** See [design-decisions.md](design-decisions.md) for the rationale behind the client-first architecture and progressive trust model.

---

## Publisher SDK

**Package:** `packages/sdk/` | **Key files:** `index.ts`, `config.ts`, `signal.ts`, `messaging.ts`, `badge.ts`

The SDK is a zero-dependency library that publishers add to their pages with a single `<script>` tag. It advertises payment requirements to the browser extension and handles the payment result callback.

### How the SDK initializes

When the IIFE bundle loads via a `<script>` tag, the entry point (`iife.ts`, which re-exports `index.ts` and exposes `Paperwall.init()` on the global) checks for `document.currentScript` and calls `autoInit()`. This reads `data-*` attributes from the script element and kicks off the full initialization:

1. **Parse config** -- `parseScriptTag()` reads `data-pay-to`, `data-price`, `data-network` or `data-accepts`, `data-facilitator-url`, `data-mode`, `data-asset`, `data-payment-url`, `data-publisher-key`, and `data-optimistic` from the script element. `parseConfig()` validates all fields: URL format, Ethereum address format (0x + 40 hex chars), CAIP-2 network format, and positive integer amounts. In client mode, a publisher key makes the wallet address optional. A Kobaru secret API key in `data-publisher-key` is refused and no signal is emitted.
2. **Emit signal** -- `emitSignal()` creates a `<meta name="x402-payment-required">` tag in `<head>` with a base64-encoded JSON payload. The meta tag also carries `data-facilitator-url`, `data-mode`, `data-publisher-key`, `data-optimistic` and `data-request-id` attributes.
3. **Start messaging** -- `initMessaging()` posts a `PAPERWALL_PAYMENT_REQUIRED` message via `window.postMessage` and registers a listener for `PAPERWALL_PAYMENT_RESULT` responses.
4. **Show badge** -- `showBadge()` inserts a fixed-position visual indicator in the bottom-right corner of the page.

For bundled applications, you can skip the IIFE and call `Paperwall.init()` directly with a config object via the ESM or CJS export.

### Signal format

The `x402-payment-required` meta tag content is a base64-encoded JSON payload:

```json
{
  "x402Version": 2,
  "resource": {
    "url": "https://example.com/article"
  },
  "accepts": [
    {
      "scheme": "exact",
      "payTo": "0x1234...abcd",
      "amount": "10000",
      "network": "eip155:324705682",
      "asset": "0x2e08028E3C4c2356572E096d8EF835cD5C6030bD"
    }
  ]
}
```

The meta tag also carries data attributes:
- `data-facilitator-url` -- facilitator service URL
- `data-mode` -- `"client"` or `"server"`
- `data-publisher-key` -- optional publisher key, sent to the facilitator as `Authorization: Bearer <key>`. The tag repeats the value in `data-site-key`, the old name, so that extensions already installed can read it
- `data-optimistic` -- `"true"` (default) or `"false"`, controls optimistic settlement
- `data-request-id` -- ID the SDK listens for in `PAPERWALL_PAYMENT_RESULT` messages

An offer has no `payTo` when the page only has a publisher key. The client then reads the wallet from the facilitator (see [Facilitator API](#facilitator-api)).

### Extension detection

The SDK provides `sendPing()`, which posts a `PAPERWALL_PING` message and resolves to `true` if the extension responds with `PAPERWALL_PONG` within 2 seconds. This lets publishers detect whether the reader has the extension installed and show appropriate UI (for example, a "Get Paperwall" prompt for readers without the extension).

### Build outputs

| Bundle | Format | Use case |
|--------|--------|----------|
| `index.iife.js` | IIFE | `<script>` tag, self-initializing |
| `index.js` | ESM | `import` in bundled apps |
| `index.cjs` | CJS | `require()` in Node.js |

---

## Browser extension

**Package:** `packages/extension/` | **Key dirs:** `src/background/`, `src/content/`, `src/popup/`, `src/shared/`

The extension is structured as three isolated execution contexts with distinct security boundaries. It is intentionally a **limited-scope wallet** -- it handles payment signing and balance display, but does not support transfers, swaps, or dApp connections. See [Intentionally a Pseudo-Wallet](design-decisions.md#browser-extension-intentionally-a-pseudo-wallet) for the rationale behind this design choice.

### Content script (`src/content/`)

The content script runs in every page (`"matches": ["<all_urls>"]`) at `document_idle`. It bridges the gap between the page's SDK and the extension's service worker.

**Detector** (`detector.ts`):
- `scanForPaperwall()` queries the DOM for `meta[name="x402-payment-required"]` and parses the base64 content plus data attributes (including `data-optimistic`) into a `DetectedPage` object.
- `observeForPaperwall()` watches `<head>` via `MutationObserver` for dynamically added meta tags. This handles single-page apps that add payment signals after initial load.

**Bridge** (`bridge.ts`):
- Listens for `window.postMessage` events with the `PAPERWALL_` prefix.
- Validates `event.origin === window.location.origin` -- rejects cross-origin messages, null origins, empty origins, and `about:` origins (sandboxed iframes).
- Translates `PAPERWALL_PAYMENT_REQUIRED` into `PAGE_HAS_PAPERWALL` and sends it to the service worker via `chrome.runtime.sendMessage`.
- Listens for `PAYMENT_COMPLETE`, `PAYMENT_OPTIMISTIC`, `PAYMENT_CONFIRMED`, and `PAYMENT_SETTLE_FAILED` messages from the service worker (via `chrome.runtime.onMessage`) and relays them back to the page as `PAPERWALL_PAYMENT_RESULT` (with appropriate `status` field).
- Handles `PAPERWALL_PING` directly by responding with `PAPERWALL_PONG` -- no service worker involved.

### Service worker (`src/background/`)

The service worker is the security-critical core. It holds the encrypted wallet, signs transactions, and orchestrates payments.

**Index** (`index.ts`):
- Sets `chrome.storage.session` access level to `TRUSTED_CONTEXTS` (service worker + popup only, not content scripts). This prevents content scripts from reading the decrypted private key.
- Registers the message router.

**Message router** (`message-router.ts`):
Routes all extension message types to their handlers:

| Message type | Source | Handler | Sensitive |
|-------------|--------|---------|-----------|
| `CREATE_WALLET` | Popup | `handleCreateWallet` | Yes |
| `UNLOCK_WALLET` | Popup | `handleUnlockWallet` | Yes |
| `GET_WALLET_STATE` | Popup | `handleGetWalletState` | No |
| `GET_BALANCE` | Popup | `handleGetBalance` | Yes |
| `GET_HISTORY` | Popup | `handleGetHistory` | Yes |
| `GET_HISTORY_SETTINGS` | Popup | `handleGetHistorySettings` | Yes |
| `SET_HISTORY_RECORDING` | Popup | `handleSetHistoryRecording` | Yes |
| `CLEAR_HISTORY` | Popup | `handleClearHistory` | Yes |
| `GET_NETWORK_PREFERENCE` | Popup | `handleGetNetworkPreference` | Yes |
| `SET_NETWORK_PREFERENCE` | Popup | `setNetworkPreference` | Yes |
| `PAGE_HAS_PAPERWALL` | Content script | `handlePageHasPaperwall` | No |
| `PAGE_LEFT` | Content script | `handlePageLeft` | No |
| `GET_PAGE_STATE` | Popup | `handleGetPageState` | Yes |
| `SIGN_AND_PAY` | Popup | `handleSignAndPay` | Yes |
| `GET_AUTO_PAY_RULES` | Popup | `handleGetAutoPayRules` | Yes |
| `AUTO_PAY_TRUST_SITE` | Popup | `handleAutoPayTrustSite` | Yes |
| `AUTO_PAY_REMOVE_SITE` | Popup | `handleAutoPayRemoveSite` | Yes |
| `AUTO_PAY_UPDATE_SITE` | Popup | `handleAutoPayUpdateSite` | Yes |
| `AUTO_PAY_UPDATE_GLOBALS` | Popup | `handleAutoPayUpdateGlobals` | Yes |
| `AUTO_PAY_TOGGLE_PAUSE` | Popup | `handleAutoPayTogglePause` | Yes |
| `AUTO_PAY_ADD_DENYLIST` | Popup | `handleAutoPayAddDenylist` | Yes |
| `AUTO_PAY_REMOVE_DENYLIST` | Popup | `handleAutoPayRemoveDenylist` | Yes |
| `AUTO_PAY_INIT_DEFAULTS` | Popup | `handleAutoPayInitDefaults` | Yes |
| `DISMISS_EXPLAINER` | Popup | `handleDismissExplainer` | Yes |

**Page state.** `page-state.ts` keeps the Paperwall page of each tab and what was paid for in `chrome.storage.session`, so both survive a service worker restart. The content script gives every loaded document a `pageId` and sends `PAGE_LEFT` when the reader navigates away or the page removes its signal.

A payment belongs to one document and URL. While it is `settling` or `paid`, the page is never charged again: `SIGN_AND_PAY` is refused, auto-pay is skipped, and a page that announces itself again gets the earlier result. A reload is a new document and can be charged again.

When the facilitator gives no clear answer (a timeout, a dropped connection, a 409 `settlement_pending`, a 5xx other than 503, or a service worker restart), the payment is `unknown`: it may still settle. The extension does not try another network, keeps the auto-pay budget deducted, never pays again by itself, and warns the reader before a manual retry.

Only offers with the announced price can be paid, one per network. Offers on networks Paperwall does not know are ignored. The popup shows the network that would be charged and sends back the page, price and network the reader approved. An approval that showed a real network covers only that one: see **One approval, one real network** below. An approval that showed a testnet covers the testnets of the page and never a mainnet. The one shown is tried first, and the others follow in priority order if it can't pay or refuses the payment before the page unlocks. The `SIGN_AND_PAY` response has the `network` the payment was signed for, and the popup names it. Auto-pay shows no network, so it always uses the priority order. On a page that takes both, auto-pay only uses testnets and leaves real money to the popup. If the page changed in the meantime, the payment is refused. Results carry the `pageId` and URL, and the content script drops the ones that belong to another page.

**One approval, one real network.** A signed payment stays valid for some minutes (10 at most), even after a refusal. So when the approved real network can't be paid, for any reason, no other network is signed for under that approval.

- If another real network can be paid, `SIGN_AND_PAY` returns `approvalNeeded: true` and the popup shows the prompt for it. Both check the preference, the wallets, the balances and what the facilitator supports. The pay buttons wait 1 second in the new prompt, and after any payment that failed, so that a double click pays only once. If the page or its price changed, there is no new prompt.
- Real networks that refused a signed payment, or where `/verify` answered with an error, are kept in `refusedNetworks` in the page state. A prompt leaves them out only while another real network can be paid. When none can, the list is cleared and all of them can be tried again. A reload also starts clean.
- In the optimistic flow, a refusal arrives after the page unlocked. The prompt for the other network is shown when the popup is opened again.
- Auto-pay skips the real networks that can't be used and signs for one per page at most. `realPaymentSigned` is saved in the page state before the signature, also for a payment approved in the popup, and taken back if signing fails. If the payment is refused, its budget is held (see **Held spending**) and the popup offers the other network. Auto-pay on testnets goes on.
- After a payment was signed for a real network, no message says that the reader was not charged. Every later prompt of the page warns that it may still go through.

**Preferred network.** `shared/network-preference.ts` reads and writes the reader's choice, and `network-selector.ts` applies it to the badge, the popup and every payment. It moves the preferred family (SKALE or Base) to the front of the test networks and of the real ones, so test networks still come first. With `fallback` off, networks of the other family are never used, even if that leaves only a real network on a page that also takes a test one. Auto-pay checks everything the page accepts, so it still doesn't use real money there. The preference is checked again before each signature and before settling: if it no longer allows the network, the payment stops.

`GET_PAGE_STATE` returns the `networkPreference` it used (`null` when automatic) and the popup sends it back in `SIGN_AND_PAY`. If the preference changed in between, the payment is refused and the reader opens Paperwall again. When the preference leaves nothing to pay with, `GET_PAGE_STATE` also returns `networkProblem`: `not_accepted` (the page doesn't take the preferred family) or `invalid_preference` (the stored value can't be read, which blocks payments until the reader chooses again).

When `optimistic` is `true` (default for Tier 1 & 2), the `SIGN_AND_PAY` handler returns an optimistic response immediately after signing and dispatching settlement to the background. The page receives content access before on-chain confirmation. Background settlement then sends `PAYMENT_CONFIRMED` or `PAYMENT_SETTLE_FAILED` via the content script bridge.

Sensitive operations verify that the sender URL starts with `chrome-extension://{extensionId}/`. Content scripts and web pages cannot invoke wallet creation, unlock, page-state, payment, balance, history, history-settings, or network-preference operations.

**Key manager** (`key-manager.ts`):
- `generateKeyPair()` -- generates 32 random bytes via `crypto.getRandomValues` and derives the Ethereum address via viem.
- `encryptKey()` -- PBKDF2 (600k iterations, SHA-256) + AES-256-GCM with a 32-byte random salt and 12-byte random IV.
- `decryptKey()` -- reverses the encryption. Throws on wrong password because the GCM auth tag mismatch causes decryption to fail.

**Payment client** (`payment-client.ts`):
Delegates EIP-712 signing to the `@x402/evm` library (`ExactEvmScheme` via `x402Client.createPaymentPayload()`). The library signs a `TransferWithAuthorization` message (EIP-3009) using the facilitator's domain info:

- `validAfter` = `now - 600` (10-minute past buffer, set by library)
- `validBefore` = `now + 300` seconds (5-minute forward window)
- `nonce` = random 32-byte hex (prevents replay)
- Domain info: `name` and `version` come from `extra` in the facilitator's `GET /supported` response, `chainId` from the network ID, and `verifyingContract` is the USDC contract

> **Note:** The main payment flow uses the x402 library via `payment-client.ts` to ensure wire-format compatibility with the facilitator.

**Facilitator client** (`facilitator.ts`):
- `getSupported(url, publisherKey)` -- `GET /supported`, returns EIP-712 domain info. With a publisher key, also the publisher's wallet per network. When a page has only a publisher key, the popup calls it before any approval, to pick the network it shows. After an approval that can't be paid, it is also read to pick the next one
- `settle(url, publisherKey, payload, requirements)` -- `POST /settle`, submits signed authorization
- `verify(url, publisherKey, payload, requirements)` -- `POST /verify`, verifies a signature
- All requests have a 30-second timeout, except the popup's `getSupported` read, which has 5 seconds
- Redirects are refused
- URL validation: HTTPS only, blocks private IPs (SSRF protection)

**Balance** (`balance.ts`):
- Queries USDC balance via raw `eth_call` to each network's RPC endpoint.
- ABI-encodes `balanceOf(address)` manually (selector `0x70a08231` + padded address).
- 30-second in-memory cache per address+network pair.

**History** (`history.ts`):
- Stores `PaymentRecord` objects in `chrome.storage.local` under `paymentHistory`.
- Most-recent-first ordering, capped at 1,000 records (oldest dropped).
- Records include `status` (`"pending"` | `"confirmed"` | `"failed"`), `settledAt`, and `error` fields to track optimistic payment lifecycle.
- Every write (`addPayment`, `updatePaymentStatus`, `clearHistory`, `setHistoryRecordingEnabled`) runs through one in-module promise queue. A clear or a second payment can't be undone by a read-modify-write that started earlier.
- `addPayment()` skips the write when `historyRecordingEnabled` is `false`. A missing key (or any other value) means recording is on.
- `updatePaymentStatus()` updates a record's status after background settlement completes. It is a no-op when the record no longer exists (cleared or never recorded).
- `clearHistory()` removes only the `paymentHistory` key. The wallet, auto-pay rules, budget counters, and the recording setting are untouched.

**Auto-pay storage** (`auto-pay-storage.ts`):
- Manages the `AutoPayRules` object in `chrome.storage.local`: trusted sites, per-site budgets, global daily/monthly limits, denylist, and onboarding state.
- `checkAndDeduct(origin, amountRaw)` performs an atomic read-modify-write cycle: reads rules, applies lazy period resets, checks all budget limits (site, daily, monthly), deducts the amount, and writes back -- all in a single operation. This prevents race conditions when multiple payments are in flight.
- `refundSpending(origin, amountRaw, deductedAt)` reverses the deduction if a payment fails after the budget was charged. It is only for payments that were not signed for a real network.
- `holdSpending(hold)` and `closeHold(nonce, { refund })` keep the budget of the other ones deducted, and later end the hold. Held payments are in `AutoPayRules.held`, 100 at most. Above that, a refused payment just stays spent.
- Lazy period resets: daily budgets reset after 24 hours of elapsed time, monthly budgets reset when the UTC calendar month changes. Resets happen during reads, not on timers.

**Held spending** (`held-spending.ts`):
- The page chooses the facilitator, so a refusal does not prove that a signed payment won't be charged. The budget of a refused auto-pay with real money stays deducted while the authorization is valid.
- `releaseExpiredHolds()` runs in the background when a page is detected and when the popup reads the limits. 5 minutes after a held payment expired, it reads `authorizationState(from, nonce)` of the USDC contract. If the authorization was never used, the budget is given back. If it was used, the amount stays spent.
- The timestamp of the latest block decides whether the time is over, not the clock of the reader. The 5 minutes are there because the SKALE servers ignore the block asked for in `eth_call`, so one that lags behind could miss a charge made just before the expiry. If the network doesn't answer, the payment stays held until the next check.
- A period (day or month) that started after the deduction is not changed, by these refunds or by the immediate ones.
- A payment without a clear answer (`unknown`) is not held: its budget stays deducted.

**Auto-pay rules engine** (`auto-pay-rules.ts`):
- `checkAutoPayEligibility(origin, priceRaw)` evaluates an 11-step decision chain:
  0. **Origin validation** -- If the origin fails HTTPS/scheme validation or targets a private IP, return `block`. Uses `validatePaymentOrigin()` from `shared/origin-security.ts`.
  1. **Rate limiting** -- If the origin has exceeded 5 auto-payment attempts in the last 60 seconds, return `block`. In-memory tracking with auto-pruning.
  2. **Denylist** -- If the origin is denylisted, return `block`.
  3. **Wallet unlock** -- If the wallet is locked, return `skip`.
  4. **Global enabled** -- If auto-pay is globally disabled, return `prompt`.
  5. **Trusted site** -- If the site is not in the trusted list, return `prompt`.
  6. **Price tier** -- If the price exceeds the site's `maxAmountRaw`, return `prompt-price-increased`.
  7. **Site budget** -- If the site's monthly spending would exceed its budget, return `prompt-budget-exceeded`.
  8. **Daily budget** -- If global daily spending would exceed the limit, return `prompt-budget-exceeded`.
  9. **Monthly budget** -- If global monthly spending would exceed the limit, return `prompt-budget-exceeded`.
  10. **All pass** -- Return `auto-pay`.
- Context-aware prompts: when `prompt-budget-exceeded` or `prompt-price-increased` is returned, the popup payment screen shows an alert banner explaining why auto-pay is paused.

### Popup UI (`src/popup/`)

The popup is a vanilla TypeScript application with no framework. It programmatically creates DOM elements.

**Routing** (`index.ts`):
1. Sends `GET_WALLET_STATE` -- if no wallet exists, renders the data consent and then the setup screen.
2. If a wallet exists but is locked, renders the unlock screen.
3. If unlocked, queries the active tab for `GET_PAGE_STATE`.
4. If a Paperwall page is detected, renders the payment prompt.
5. Otherwise, renders the dashboard.

**Screens:**
- **Data consent** -- shown before Setup when there is no wallet. Without a wallet, the service worker ignores pages.
- **Setup** -- password input (12+ characters, 3-of-4 character categories), confirm, create wallet.
- **Onboarding** -- first-run spending limits setup after wallet creation. Sets daily limit, monthly limit, and default per-site budget.
- **Unlock** -- password input with brute-force counter display.
- **Dashboard** -- balance with refresh, truncated address with copy, recent payments, current page status.
- **Payment** -- site origin, price, network name, prompt (Pay & Auto-approve, Pay once, Reject + Block this site), processing state. Shows alert banner when auto-pay is paused for a trusted site. When a spending limit was reached, Change limits replaces Pay & Auto-approve.
- **Budget** -- third tab. Daily/monthly progress bars, trusted sites list with per-site budget editing, denylist management, global limit configuration.

### Message flow

The full communication chain from page to blockchain:

```mermaid
sequenceDiagram
    participant SDK as SDK (page)
    participant CS as Content Script<br/>(bridge.ts)
    participant SW as Service Worker<br/>(message-router.ts)
    participant Fac as Facilitator

    SDK->>CS: window.postMessage<br/>PAPERWALL_PAYMENT_REQUIRED
    CS->>SW: chrome.runtime.sendMessage<br/>PAGE_HAS_PAPERWALL
    SW->>SW: stores page state in session storage<br/>sets badge

    Note over SDK,Fac: ... user opens popup ...

    opt page has only a publisher key, wallet unlocked
        SW->>Fac: Popup: GET /supported with the publisher key<br/>(5 s limit, before approval)
        Fac->>SW: Publisher's wallet per network
    end

    Note over SDK,Fac: ... user clicks "Approve" ...

    SW->>SW: SIGN_AND_PAY handler
    opt an offer has no payTo
        SW->>Fac: GET /supported with the publisher key
        Fac->>SW: Publisher's wallet per network
    end
    SW->>SW: 1. Pre-flight balance check
    SW->>Fac: 2. GET /supported<br/>(unless read in the step above)
    SW->>SW: 3. x402Client.createPaymentPayload()<br/>(EIP-712 sign)
    SW->>Fac: 4. POST /verify
    SW->>Fac: 5. POST /settle
    SW->>SW: 6. Save PaymentRecord
    SW->>SW: 7. Set badge to checkmark

    SW->>CS: chrome.tabs.sendMessage<br/>PAYMENT_COMPLETE
    CS->>SDK: window.postMessage<br/>PAPERWALL_PAYMENT_RESULT
    SDK->>SDK: onPaymentSuccess callback fires
```

### Extension manifest

```json
{
  "manifest_version": 3,
  "name": "Paperwall",
  "version": "0.1.0",
  "permissions": ["storage"],
  "host_permissions": ["https://gateway.kobaru.io/*", "https://*.skalenodes.com/*", "https://sepolia.base.org/*", "https://mainnet.base.org/*"],
  "background": {
    "service_worker": "background.js",
    "type": "module"
  },
  "content_scripts": [{
    "matches": ["<all_urls>"],
    "js": ["content-script.js"],
    "run_at": "document_idle"
  }],
  "action": {
    "default_popup": "popup.html"
  },
  "content_security_policy": {
    "extension_pages": "script-src 'self'; object-src 'self'"
  }
}
```

**Permissions explained:**

| Permission | Why needed |
|-----------|-----------|
| `storage` | Persist encrypted wallet, payment history and settings in `chrome.storage.local`; store decrypted key in `chrome.storage.session` |
| Host permissions | Service worker calls the default facilitator and the SKALE and Base RPC servers |
| `<all_urls>` (content script) | Any site can support Paperwall, so the content script looks for its meta tag on every page |

---

## Agent CLI

**Package:** `packages/agent/` | **Key files:** `cli.ts`, `payment-engine.ts`, `wallet.ts`, `budget.ts`, `network-selector.ts`, `network-preference.ts`, `payment-networks.ts`, `balances.ts`, `history.ts`, `storage.ts`, `crypto.ts`, `keychain.ts`, `key-cache.ts`

The Agent CLI replicates the extension's payment capabilities as a headless Node.js tool. It adds budget-based automated payment approval, file-based persistent storage, and support for all payment detection modes including HTTP 402.

### How the agent differs from the extension

| Feature | Extension | Agent |
|---------|-----------|-------|
| Wallet storage | `chrome.storage.local` | `~/.paperwall/wallet.json` (0o600) |
| Key resolution | Session storage | Env var > OS keychain > encrypted file (3 encryption modes) |
| Payment approval | User clicks "Approve" in popup | Budget system (automated) |
| History format | `chrome.storage.local` array | `~/.paperwall/history.jsonl` |
| 402 handling | Not supported | `@x402/fetch` integration |
| Config directory | N/A | `~/.paperwall/` with `0o700` permissions |

### Payment engine

The payment engine (`payment-engine.ts`) is the core of the agent. It handles four detection modes in priority order:

1. **HTTP 402** -- The initial fetch returns a 402 status. The engine checks the budget, then uses the `@x402/fetch` library with `ExactEvmScheme`. It intercepts the first fetch to avoid a redundant request and captures payment info via the `onAfterPaymentCreation` hook.

2. **Client mode** (HTTP 200 + meta tag, `mode="client"`) -- The agent calls the facilitator directly: `GET /supported` to get EIP-712 domain info, signs via `x402Client.createPaymentPayload()`, then `POST /settle`. When an offer has no `payTo`, `GET /supported` comes first, with the publisher key, because the wallets are needed before the balances are compared. This replicates the extension's behavior in a headless environment.

3. **Server mode** (HTTP 200 + meta tag, `mode="server"`) -- The agent signs and POSTs the payload to the publisher's `paymentUrl`. The publisher's backend calls the facilitator for settlement and returns the gated content.

4. **No payment** -- The page has no payment signal and returned HTTP 200. Content is returned as-is.

The signal of modes 2 and 3 comes from the `<meta>` tag or, when the page only has the SDK, from its `<script>` tag or `Paperwall.init()` call (`meta-tag.ts`). `accepts` entries inherit the top-level price and `payTo`, as in the SDK. In client mode with a publisher key, `payTo` may be missing.

When no network is required, `network-selector.ts` orders the offers, with the reader's preference from `~/.paperwall/network.json` if there is one. The engine reads that file for every payment and refuses to pay if it is invalid. See the [agent CLI guide](agent-cli-guide.md#how-the-network-is-chosen) for the order and the errors.

In all modes, the engine validates the USDC asset address against the expected address for the network, reserves the amount in the budget before signing, and appends a history record after settlement. A signed payment without confirmation is recorded as `failed` and counts as spent.

### Budget system

The budget system (`budget.ts`) replaces the extension's manual user confirmation. Instead of asking "Approve payment?", the agent automatically approves if all budget constraints pass.

Three configurable limits (all stored in `~/.paperwall/budget.json`):
- **Per-request** -- Maximum amount for a single payment.
- **Daily** -- Rolling 24-hour spending cap. Checked by summing `history.jsonl` entries from the current day, plus payments in progress.
- **Lifetime** -- Total spending cap across all time. Payments in progress count too.

Budget checks are **hard gates**, not advisory. If any limit is exceeded, the payment is declined and the process exits with code 2. The `--max-price` CLI flag acts as an additional per-request cap that overrides the budget's per-request limit when more restrictive. All arithmetic uses `BigInt` to avoid floating-point precision issues.

### Wallet management

The wallet (`wallet.ts`) supports two storage backends:

- **Encrypted file** (default) -- Private key encrypted with PBKDF2 (600k iterations) + AES-256-GCM and stored in `~/.paperwall/wallet.json` (0o600). Three encryption modes: machine-bound (key derived from hostname+uid), password (interactive), or environment-injected (`PAPERWALL_WALLET_KEY` env var).
- **OS keychain** -- Private key stored in the native credential manager (macOS Keychain, GNOME Keyring, Windows Credential Manager) via `@napi-rs/keyring` (optional dependency, dynamic import). The wallet file still contains metadata but not the key.

Key resolution follows a priority chain:
1. `PAPERWALL_PRIVATE_KEY` env var -- direct key for automation/CI/Docker.
2. OS keychain -- if wallet metadata has `keyStorage: "keychain"`.
3. Encrypted wallet file -- auto-decrypts using the detected encryption mode.

Resolved keys are cached in a process-lifetime `KeyCache` with pending-promise deduplication to prevent concurrent resolver invocations (e.g., double password prompts). The cache is wiped on process exit via `SIGINT`/`SIGTERM` handlers.

If none of these paths succeed, the agent exits with code 3.

### File-based storage

All agent data lives in `~/.paperwall/` (created with `0o700` permissions). Files are written with `0o600` permissions (owner read/write only). JSONL files use append-only writes, which makes them safe for concurrent reads and resistant to partial-write corruption. See the [agent CLI guide](agent-cli-guide.md#data-storage) for the full file inventory.

### Output and exit codes

**stdout** is valid JSON only. **stderr** is human-readable logs. Never mix them. Exit code 2 means "payment declined" (by the budget or a network setting) and must not be retried. See the [agent CLI guide](agent-cli-guide.md#exit-codes) for the full table.

---

## AI agent skill

**Package:** `packages/agent/` | **Key files:** `src/setup.ts`, `src/setup/platform.ts`, `src/setup/config-writers.ts`, `skills/paperwall/SKILL.md`, `skills/paperwall/references/cli-reference.md`

The AI agent skill is the integration layer between the Agent CLI and AI coding agents like Claude Code and Gemini CLI. It consists of an interactive setup wizard (`paperwall setup`) and a skill directory that teaches the AI agent how and when to use the `paperwall` CLI.

### How the setup wizard works

The `paperwall setup` command walks you through three steps:

1. **AI client integration** -- Choose your AI client (Claude Code, Cursor, Windsurf, Codex, OpenCode, Claude Desktop, Gemini CLI, Antigravity). The wizard writes the MCP config and instructions file for your chosen client. Skill-based installation is also available for Claude Code and Gemini CLI.
2. **Wallet setup** -- Create a new wallet or import an existing private key.
3. **Budget setup** -- Configure per-request, daily, and lifetime spending limits.

### Skill definition

The skill directory contains `SKILL.md` (the main skill prompt) and a `references/` subdirectory with `cli-reference.md`. The AI agent reads these as context. They describe:

- When to use the tool (paywalled content, HTTP 402 responses, `<meta>` payment tags)
- Available commands (`fetch`, `budget status`, `wallet balance`)
- Output format (JSON on stdout, logs on stderr)
- Exit code semantics (0=success, 1=error, 2=payment declined, 3=no wallet)
- Budget-checking workflow (check budget before fetching)

The AI agent invokes the CLI as a shell command based on these instructions. No special API or SDK integration is required -- the skill is pure documentation that guides the agent's tool use.

For setup instructions, see the [AI agent setup guide](ai-agent-setup.md).

---

## A2A Server

**Package:** `packages/agent/src/server/` | **Key files:** `index.ts`, `executor.ts`, `request-orchestrator.ts`, `receipt-manager.ts`, `access-gate.ts`, `agent-card.ts`

The `paperwall serve` command starts an Agent-to-Agent protocol server built with Express and `@a2a-js/sdk`. It wraps the agent's `fetchWithPayment()` engine behind a standard A2A interface (protocol v0.3.0, JSON-RPC 2.0), allowing other AI agents to discover and pay for paywalled content.

### Endpoints and access control

The server exposes four endpoints: agent card discovery (public), JSON-RPC (`/rpc`, authenticated), receipt viewer (`/receipts`, authenticated), and health check (public). See the [A2A server guide](a2a-server-guide.md#endpoints-reference) for full endpoint documentation.

When `PAPERWALL_ACCESS_KEYS` is set, keys are compared using HMAC-based timing-safe comparison (`access-gate.ts`): both the provided key and each configured key are HMAC'd with SHA-256 using a fixed secret, then compared with `timingSafeEqual`. This prevents timing attacks that could leak key bytes.

### Request lifecycle

When an AI agent sends a `message/send` JSON-RPC request to `/rpc`, the flow is:

1. **Access gate** -- Bearer token is validated against configured keys.
2. **Executor** (`executor.ts`) -- The `PaperwallExecutor` extracts `url`, `maxPrice`, and `agentId` parameters from the message. It looks for a `data` part first (structured input), then falls back to extracting a URL from a `text` part.
3. **Request orchestrator** (`request-orchestrator.ts`) -- Wraps `fetchWithPayment()` with AP2 receipt creation. Builds an authorization context (budget limits, spent amounts), delegates to the payment engine, and creates a receipt based on the outcome.
4. **Receipt creation** (`receipt-manager.ts`) -- Creates a `Receipt` with a UUID, timestamp, authorization context, and settlement or decline context. Appends it to `~/.paperwall/receipts.jsonl`.
5. **Response** -- The executor publishes the result (content + receipt, or error + receipt) via the A2A event bus and signals completion.

### AP2 receipt lifecycle

Each request produces a receipt that tracks a payment through one of three stages: **intent** (request received, authorization context built), **settled** (payment completed on-chain), or **declined** (budget check failed, or a stored setting is invalid). Receipts are stored as append-only JSONL. See the [A2A server guide](a2a-server-guide.md#ap2-receipt-lifecycle) for full stage details and the receipt viewer's filtering options.

The receipt viewer (`receipt-viewer.ts`) sets security headers: `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and a strict Content Security Policy (`default-src 'none'; style-src 'unsafe-inline'`).

### Configuration

Server config follows a precedence chain: CLI flag > env var > `~/.paperwall/server.json` > default. See the [A2A server guide](a2a-server-guide.md#configuration) for the full config table.

### Server files

| File | Purpose |
|------|---------|
| `index.ts` | Express server setup, route wiring, A2A protocol handlers |
| `executor.ts` | `PaperwallExecutor` -- implements `AgentExecutor` interface from A2A SDK |
| `request-orchestrator.ts` | Wraps `fetchWithPayment()` with AP2 receipt creation |
| `receipt-manager.ts` | JSONL storage, block explorer URLs, filtering, pagination |
| `receipt-viewer.ts` | HTML receipt dashboard with summary stats |
| `access-gate.ts` | Bearer token auth with HMAC timing-safe comparison |
| `agent-card.ts` | Agent Card builder (protocol v0.3.0) |
| `config.ts` | Config resolution (CLI flag > env var > file > default) |
| `demo-client.ts` | AP2 lifecycle demo runner |
| `types.ts` | Receipt, ServerConfig, and context interfaces |

For a complete integration guide, see [A2A Server guide](a2a-server-guide.md).

---

## Payment flow

This section documents the payment flow for **Tier 1 (client mode)**, where the extension calls the facilitator directly. For Tier 2 (signed receipts), the flow is identical except the facilitator returns a signed receipt that the SDK verifies. For Tier 3 (server mode), the extension signs but does not call the facilitator -- instead, the SDK forwards the signature to the publisher's backend, which handles verification and settlement.

### Full payment sequence (Tier 1: client mode, extension)

```mermaid
sequenceDiagram
    participant SDK as SDK (page)
    participant CS as Content Script
    participant SW as Service Worker
    participant Fac as Facilitator
    participant BC as Blockchain

    SDK->>SDK: 1. emit <meta><br/>x402-payment-required
    CS->>CS: 2. scanForPaperwall()<br/>or MutationObserver
    CS->>SW: 3. sendMessage<br/>PAGE_HAS_PAPERWALL
    SW->>SW: 4. Store page state in<br/>session storage
    SW->>SW: 5. Set badge "$"

    Note over SW: ... user clicks Paperwall icon ...

    SW->>SW: 6. Popup: GET_PAGE_STATE<br/>→ detected = true
    opt page has only a publisher key, wallet unlocked
        SW->>Fac: Popup: GET /supported with the publisher key<br/>(5 s limit, before approval)
        Fac->>SW: Publisher's wallet per network
    end
    SW->>SW: 7. Render payment prompt<br/>(origin, price, network)

    Note over SW: ... user clicks "Approve Payment" ...

    SW->>SW: 8. SIGN_AND_PAY
    opt an offer has no payTo
        SW->>Fac: GET /supported with the publisher key
        Fac->>SW: Publisher's wallet per network<br/>(offers without one are dropped)
    end
    SW->>SW: 9. fetchBalance()<br/>(pre-flight check)
    SW->>Fac: 10. GET /supported<br/>(unless read in the step above)
    Fac->>SW: 11. Return EIP-712<br/>domain info
    SW->>SW: 12. x402Client.createPaymentPayload()<br/>(EIP-712 via @x402/evm)
    SW->>Fac: 13. POST /settle
    Fac->>BC: 14. Submit<br/>transferWithAuthorization
    BC->>BC: 15. On-chain<br/>USDC transfer
    BC->>Fac: tx confirmed
    Fac->>SW: txHash, settledAt
    SW->>SW: 16. addPayment()<br/>(history record)
    SW->>SW: 17. Set badge checkmark
    SW->>CS: 18. tabs.sendMessage<br/>PAYMENT_COMPLETE
    CS->>SDK: 19. postMessage<br/>PAPERWALL_PAYMENT_RESULT
    SDK->>SDK: 20. onPaymentSuccess<br/>callback fires
```

### Optimistic settlement (Tier 1 & 2 only)

When `data-optimistic="true"` (default), the extension delivers content access **before** on-chain settlement confirms. This dramatically improves perceived speed for micropayments.

```mermaid
sequenceDiagram
    participant SDK as SDK (page)
    participant CS as Content Script
    participant SW as Service Worker
    participant Fac as Facilitator

    Note over SW: Steps 1-12 same as standard flow

    SW->>SW: 12. Sign EIP-712 payload
    SW->>CS: 13. tabs.sendMessage<br/>PAYMENT_OPTIMISTIC
    CS->>SDK: 14. postMessage<br/>PAPERWALL_PAYMENT_RESULT<br/>(status: "optimistic")
    SDK->>SDK: 15. onOptimisticAccess callback<br/>Content unlocked immediately

    Note over SW,Fac: Background settlement continues...

    SW->>Fac: 16. POST /settle
    Fac->>Fac: On-chain settlement

    alt Settlement succeeds
        SW->>SW: 17a. updatePaymentStatus("confirmed")
        SW->>CS: 18a. PAYMENT_CONFIRMED
        CS->>SDK: 19a. PAPERWALL_PAYMENT_RESULT<br/>(status: "confirmed")
        SDK->>SDK: onPaymentSuccess callback
    else Settlement fails
        SW->>SW: 17b. updatePaymentStatus("failed")
        SW->>CS: 18b. PAYMENT_SETTLE_FAILED
        CS->>SDK: 19b. PAPERWALL_PAYMENT_RESULT<br/>(status: "settle_failed")
        SDK->>SDK: onPaymentError callback
    end
```

When `data-optimistic="false"`, the standard sequential flow is used (sign → settle → respond). This is always the case for Tier 3 (server mode), where the publisher controls the flow.

### Error paths

| Step | Failure | Result |
|------|---------|--------|
| Before 9 | No registered wallet on any network of the page, or publisher key refused | Error response, red `!` badge, nothing is signed |
| Before 9 | Preferred network not accepted by the page (`fallback` off), changed since the prompt, or unreadable | Error response, nothing is signed |
| 9 | Insufficient balance | Error response, red `!` badge |
| 10 | Facilitator unreachable | Error response, red `!` badge |
| 12 | Signing fails | Error response, red `!` badge |
| 9 to 13 | The approved real network can't be paid and another one can | `approvalNeeded: true`, and the popup asks to approve the other one. Red `!` badge if a signed payment was refused |
| 13 | Settlement fails | Error response, red `!` badge, failed payment recorded |
| Any | Concurrent payment for same tab | "Payment already in progress" error |

---

## Security architecture

> **Security model context:** Paperwall wallets hold small balances ($5-50) for micropayments only. This allows for a simpler security model (password-based encryption for the extension, machine-bound encryption for the agent, no MFA/passkeys) compared to general-purpose wallets. Users should never use Paperwall as their primary wallet. See [Intentionally a Pseudo-Wallet](design-decisions.md#browser-extension-intentionally-a-pseudo-wallet) for the security-through-segregation rationale.

### Threat model

| Threat | Mitigation |
|--------|-----------|
| Malicious web page reads private key | Private key in `chrome.storage.session` (TRUSTED_CONTEXTS), content scripts cannot access |
| Malicious web page triggers payment | Sensitive message types require `chrome-extension://` sender origin |
| Content script bridge cross-origin attack | Bridge validates `event.origin === pageOrigin`, rejects null/empty/about: origins |
| Facilitator URL SSRF | HTTPS-only + private IP blocklist (10.x, 172.x, 192.168.x, localhost, link-local, fe80, fc00, fd00) |
| Brute-force password guessing | 5-attempt lockout with 5-minute cooldown |
| Weak wallet password | Minimum 12 characters, 3-of-4 character categories required |
| Secret API key pasted in a page | The SDK, the extension and the CLI refuse Kobaru's secret keys as a publisher key and never send them. The key is still in the page's source, so the publisher must revoke it |
| Replay attack on payment | Random 32-byte nonce per transaction, 300-second validity window |
| Wallet file theft (agent) | File permissions 0o600, encryption keyed to machine/password/env var -- wallet is useless without the correct decryption context. Keychain backend delegates protection to the OS credential manager. |

### Key storage lifecycle

```mermaid
graph TD
    subgraph "1. Wallet Creation"
        A[generateKeyPair]
        B[privateKey in memory]
        C[encryptKey password, privateKey]
        D[PBKDF2 password, random_salt, 600k]
        E[derivedKey]
        F[AES-256-GCM derivedKey, random_iv, privateKey]
        G[ciphertext]
        H[store ciphertext, salt, iv<br/>in chrome.storage.local]
        I[store privateKey<br/>in chrome.storage.session<br/>TRUSTED_CONTEXTS]

        A --> B
        B --> C
        B --> I
        C --> D
        D --> E
        E --> F
        F --> G
        G --> H
    end

    subgraph "2. Browser Close"
        J[chrome.storage.session<br/>cleared automatically]
        K[privateKey gone]

        J --> K
    end

    subgraph "3. Wallet Unlock"
        L[decryptKey password, ciphertext, salt, iv]
        M[PBKDF2 password, salt, 600k]
        N[derivedKey]
        O[AES-256-GCM-decrypt<br/>derivedKey, iv, ciphertext]
        P{GCM auth tag<br/>mismatch?}
        Q["Incorrect password"]
        R[privateKey]
        S[store privateKey<br/>in chrome.storage.session]

        L --> M
        M --> N
        N --> O
        O --> P
        P -->|Yes| Q
        P -->|No| R
        R --> S
    end

    classDef creation fill:#e1f5ff
    classDef close fill:#ffe1f5
    classDef unlock fill:#f5ffe1

    class A,B,C,D,E,F,G,H,I creation
    class J,K close
    class L,M,N,O,P,Q,R,S unlock
```

### Content Security Policy

Extension pages use a strict CSP:

```
script-src 'self'; object-src 'self'
```

No inline scripts, no external scripts, no eval. All JavaScript is bundled at build time.

---

## Protocol details

### x402 signal format

The meta tag format and decoded JSON payload are documented in the [Publisher SDK > Signal format](#signal-format) section above.

### EIP-712 signature structure

**Domain:**

```json
{
  "name": "USD Coin",
  "version": "2",
  "chainId": 324705682,
  "verifyingContract": "0x2e08028E3C4c2356572E096d8EF835cD5C6030bD"
}
```

`name` and `version` come from `extra` in the facilitator's `GET /supported` response. `chainId` comes from the network ID, and `verifyingContract` is the USDC contract on that network.

**Message (TransferWithAuthorization):**

```json
{
  "from": "0x<reader_address>",
  "to": "0x<publisher_address>",
  "value": "10000",
  "validAfter": "1739299500",
  "validBefore": "1739300100",
  "nonce": "0x<random_32_bytes>"
}
```

### Facilitator API

**`GET /supported`**

Returns supported payment schemes and EIP-712 domain info.

Response:
```json
{
  "kinds": [
    {
      "x402Version": 2,
      "scheme": "exact",
      "network": "eip155:324705682",
      "extra": {
        "asset": "0x2e08028E3C4c2356572E096d8EF835cD5C6030bD",
        "name": "USD Coin",
        "version": "2",
        "payTo": "0x<publisher_address>"
      }
    }
  ]
}
```

`extra.payTo` is optional. A facilitator that supports publisher keys returns it when the request has a publisher key in `Authorization: Bearer <key>`: it is the publisher's wallet on that network. The client uses it in client mode, for the offers without a `payTo`:

- It pays `extra.payTo` of the entry for the same network. A network without a wallet is never paid, and the wallet of another network is never used.
- It reads the wallets again for each payment, so a change applies without editing the page.

When the page has a `payTo`, the client pays that one. A facilitator that supports publisher keys must also:

- Refuse a payment whose `payTo` isn't the wallet registered for the network.
- Refuse a key that was replaced or paused.

Any facilitator can implement this. Without a publisher key, nothing changes.

**`POST /settle`**

Submits a signed authorization for on-chain settlement.

Request body contains a full x402 `PaymentPayload` envelope:
```json
{
  "paymentPayload": {
    "x402Version": 2,
    "resource": {
      "url": "https://example.com/article",
      "description": "",
      "mimeType": ""
    },
    "accepted": {
      "scheme": "exact",
      "network": "eip155:324705682",
      "asset": "0x2e08028E3C4c2356572E096d8EF835cD5C6030bD",
      "amount": "10000",
      "payTo": "0x<publisher_address>",
      "maxTimeoutSeconds": 300,
      "extra": { "name": "USD Coin", "version": "2" }
    },
    "payload": {
      "signature": "0x<eip712_signature>",
      "authorization": {
        "from": "0x<reader_address>",
        "to": "0x<publisher_address>",
        "value": "10000",
        "validAfter": "1739299500",
        "validBefore": "1739300100",
        "nonce": "0x<random_32_bytes>"
      }
    }
  }
}
```

Response (x402 `SettleResponse`):
```json
{
  "success": true,
  "transaction": "0x<transaction_hash>",
  "network": "eip155:324705682",
  "payer": "0x<reader_address>"
}
```

### Network configuration

| Network | CAIP-2 | Chain ID | RPC URL | USDC Contract |
|---------|--------|----------|---------|---------------|
| SKALE Testnet | `eip155:324705682` | 324705682 | `https://base-sepolia-testnet.skalenodes.com/v1/jubilant-horrible-ancha` | `0x2e08028E3C4c2356572E096d8EF835cD5C6030bD` |
| Base Sepolia | `eip155:84532` | 84532 | `https://sepolia.base.org` | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` |
| SKALE Mainnet | `eip155:1187947933` | 1187947933 | `https://skale-base.skalenodes.com/v1/base` | `0x85889c8c714505E0c94b30fcfcF64fE3Ac8FCb20` |
| Base Mainnet | `eip155:8453` | 8453 | `https://mainnet.base.org` | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` |

---

## Data flow summary

| Data | Where stored | Access |
|------|-------------|--------|
| Encrypted private key | `chrome.storage.local` | Persistent, survives restarts |
| Wallet address | `chrome.storage.local` | Persistent |
| Decrypted private key | `chrome.storage.session` | Service worker + popup only, cleared on browser close |
| Payment history | `chrome.storage.local` | Persistent, max 1000 records; the reader can clear it from Settings |
| History recording setting | `chrome.storage.local` (`historyRecordingEnabled`) | Persistent; absent means recording is on |
| Preferred network | `chrome.storage.local` (`networkPreference`: `{ order, fallback }`) | Persistent, never sent; absent means automatic. Kept when the wallet is replaced or imported |
| Active page state | `chrome.storage.session` (`activePage:<tabId>`) | Survives a service worker restart, removed with the tab |
| Payments per page | `chrome.storage.session` (`pagePayments:<tabId>:<pageId>`) | Survives a service worker restart, removed with the tab |
| Payment-in-progress lock | In-memory `Set<tabId>` | Service worker only, prevents concurrent payments |
| Pending optimistic payments | `chrome.storage.session` | Service worker only, recovered on SW restart via `recoverPendingPayments()` |
| Unlock attempt counter | In-memory variables | Service worker only, reset on restart |
| Auto-pay rules | `chrome.storage.local` | Persistent, includes trusted sites, budgets, denylist |
| Balance cache | In-memory `Map` | Service worker only, 30-second TTL |

---

## Integration testing

Integration tests (`test/integration/`) validate cross-package interactions -- ensuring the SDK, extension logic, agent CLI, and A2A server work together correctly.

**Test pyramid:**
- **Unit tests** (300+) -- each package tested in isolation with mocked dependencies
- **Integration tests** (numbered sequence) -- cross-package flows with real module interactions

**Numbered sequence:** Test files have numeric prefixes (`01-sdk-extension.test.ts`, `02-agent-cli-demo.test.ts`, etc.) that group them by area. The prefix does not set execution order: Vitest schedules files from its results cache (previously failed and slower files first), so each file sets up its own state and does not depend on another file having run.

**Sequential execution:** The integration Vitest config sets `fileParallelism: false`, so only one test file runs at a time. The demo server takes the first free port from 8080, and two files looking for it together could pick the same one. The A2A server takes a free port chosen by the system.

**Build requirement:** Most integration tests use built artifacts (the agent CLI at `packages/agent/dist/cli.js`, the SDK bundle at `packages/sdk/dist/index.iife.js`); `07-optimistic-settlement` and `08-multi-network` also import modules from `packages/*/src` directly. Always run `npm run build` before `npm run test:integration`.

**Graceful skip:** `05-end-to-end`, the only file that settles on-chain through the facilitator at `TEST_FACILITATOR_URL`, is skipped unless `.env.test` or the environment provides testnet credentials (use a testnet-only key: `PAPERWALL_PRIVATE_KEY` is also the agent's real key variable, so an exported funded key would be used). `03-a2a-server` starts its own A2A and demo servers and makes no payment, and `04-extension-payment-flow` mocks `fetch`. The suite therefore runs offline.
