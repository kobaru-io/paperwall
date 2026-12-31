# Developer guide

This guide covers everything you need to understand, build, test, and contribute to Paperwall. It assumes familiarity with TypeScript, Node.js, and browser extension development.

---

## Architecture overview

Paperwall is a micropayment system with four components and an A2A server mode:

```mermaid
graph LR
    subgraph "Publisher's Page"
        SDK["SDK (IIFE)<br/>emits signal<br/>via &lt;meta&gt;"]
    end

    subgraph "Reader's Browser"
        CS["Content Script<br/>detects signal,<br/>bridges messages"]
        SW["Service Worker<br/>(background.js)<br/>wallet, signing,<br/>payment flow"]
        Popup["Popup UI<br/>dashboard, setup,<br/>payment approval"]

        CS -->|chrome.runtime.sendMessage| SW
        SW --> Popup
    end

    subgraph "Agent"
        CLI["Agent CLI<br/>headless payments,<br/>wallet, budget"]
        A2A["A2A Server<br/>JSON-RPC 2.0,<br/>AP2 receipts"]
        CLI --- A2A
    end

    subgraph "External Services"
        Fac["Facilitator<br/>Service<br/>/supported<br/>/settle"]
        BC["SKALE / Base<br/>(blockchain)"]

        Fac --> BC
    end

    SDK <--> CS
    SW --> Fac
    CLI --> Fac
    OtherAgents["Other AI Agents"] -->|A2A protocol| A2A

    classDef publisher fill:#e1f5ff
    classDef browser fill:#ffe1f5
    classDef external fill:#f5ffe1
    classDef agent fill:#fff5e1

    class SDK publisher
    class CS,SW,Popup browser
    class Fac,BC external
    class CLI,A2A agent
```

**SDK** (publisher side): Emits an `x402-payment-required` meta tag and a `PAPERWALL_PAYMENT_REQUIRED` postMessage signal. Tiny IIFE bundle (~5 KB) with zero runtime dependencies.

**Content Script**: Detects the meta tag via DOM scanning and MutationObserver. Bridges postMessage events from the page to the service worker via `chrome.runtime.sendMessage`.

**Service Worker** (background.js): The core of the extension. Manages the encrypted wallet, handles message routing, creates signed payment payloads via the x402 library (`@x402/evm`), communicates with the facilitator service, and tracks payment history.

**Popup UI**: Renders screens based on wallet state -- data consent and setup (create wallet), onboarding (spending limits), unlock (enter password), or the main tabbed shell. The tabbed shell has five tabs: Home (dashboard with balance, address, recent history), History (full payment list with domain filter and date buckets), Budget (auto-pay limits, trusted sites, denylist), Stats (spending charts and top sites), and Settings (export/import key, create new wallet, payment history controls, about). A payment prompt (Pay & Auto-approve / Pay once / Reject / Block) takes priority over the tabs when a payment signal is detected. An "Open in Tab" button lets you expand the popup into a full browser tab.

**Facilitator Service**: External service at `https://gateway.kobaru.io`. Provides EIP-712 domain info (`/supported`), verifies signatures (`/verify`), and submits on-chain transactions (`/settle`). Not part of this repo.

**Agent CLI**: Standalone Node.js CLI that replicates the extension's payment flow for programmatic/headless use. Includes wallet management, budget controls, payment history, and an A2A (Agent-to-Agent) server mode that exposes the payment engine to other AI agents via the A2A protocol (JSON-RPC 2.0).

For a detailed architecture deep dive, see [architecture.md](architecture.md).

---

## Repository structure

```
paperwall/
  package.json              # Workspace root, npm workspaces config
  packages/
    sdk/                    # Publisher SDK
      src/
        index.ts            # Entry point, Paperwall.init() and autoInit()
        config.ts           # Config parsing and validation
        signal.ts           # <meta> tag emission (x402-payment-required)
        messaging.ts        # postMessage bridge (SDK <-> content script)
        badge.ts            # Visual badge (bottom-right corner)
        types.ts            # TypeScript interfaces
      __tests__/            # Vitest unit tests
      tsup.config.ts        # Builds ESM, CJS, and IIFE bundles
      dist/
        index.iife.js       # IIFE bundle for <script> tag usage (~5 KB)
        index.js             # ESM bundle
        index.cjs            # CJS bundle

    extension/              # Chrome Extension (MV3)
      manifest.json         # Extension manifest
      build.ts              # esbuild-based build script
      src/
        background/         # Service worker
          index.ts          # Entry point, registers message router
          message-router.ts # Central message handler (all types)
          key-manager.ts    # Key generation, PBKDF2+AES-256-GCM encryption
          payment-client.ts # x402 client wrapper (EIP-712 signing via @x402/evm)
          facilitator.ts    # HTTP client for facilitator service
          balance.ts        # On-chain USDC balance queries (with cache)
          history.ts        # Payment history (chrome.storage.local)
          auto-pay-storage.ts # Auto-pay rules CRUD, atomic checkAndDeduct, budget tracking
          auto-pay-rules.ts   # 11-step decision engine for auto-pay eligibility
          held-spending.ts    # Budget of refused real payments, until the chain shows they weren't charged
        content/            # Content script
          index.ts          # Entry point, scans and observes for meta tags
          detector.ts       # DOM scanning + MutationObserver
          bridge.ts         # postMessage <-> chrome.runtime bridge
        popup/              # Extension popup UI
          index.html        # Popup HTML shell
          index.ts          # Popup router + tabbed shell (renderMainShell, switchTab)
          tab-content.ts    # createTabContentRenderer: renders one tab, resets History/Stats records after a clear
          styles.css         # Popup styles
          history-cache.ts  # Singleton cache for history records (shared by History + Stats)
          components/
            tab-bar.ts      # Tab bar with Home/History/Stats/Budget/Settings + Open in Tab
            action-button.ts # Action button builder used by the Settings screens
          screens/
            consent.ts      # Data consent, before the first wallet
            setup.ts        # Wallet creation screen
            onboarding.ts   # First-run spending limits setup
            unlock.ts       # Password entry screen
            dashboard.ts    # Home tab: balance, address, recent history
            payment.ts      # Payment approval/rejection screen
            history-full.ts # History tab: domain filter, date buckets, expandable rows
            stats.ts        # Stats tab: time range selector, sparkline, top sites, bar chart
            settings.ts     # Settings tab: wallet address, export/import key, create wallet, preferred network and payment history sections, about
            settings-history.ts # Payment History section: recording switch, confirmed clear
            settings-network.ts # Preferred network section: Automatic, SKALE or Base, and the fallback switch
            budget.ts       # Budget tab: auto-pay limits, trusted sites, denylist
        shared/             # Shared between background, content, popup
          constants.ts      # Network configs (SKALE testnet/mainnet, Base Sepolia/mainnet)
          format.ts         # USDC formatting (smallest unit -> human-readable, dollarToRaw/rawToDollar)
          auto-pay-types.ts # Shared types (SiteRule, AutoPayRules)
          network-preference.ts # Preferred network: validation, read and write
          origin-security.ts # Shared URL/origin validation (HTTPS enforcement, private IP blocking, normalization)
      __tests__/            # Vitest unit tests
      dist/                 # Built extension (load this in Chrome)

    agent/                  # CLI tool + A2A server
      src/
        cli.ts              # Commander-based CLI (fetch, wallet, budget, network, history, serve, demo)
        payment-engine.ts   # Full x402 payment flow (402, client mode, server mode)
        wallet.ts           # Wallet creation, key resolution, balance checking
        facilitator.ts      # Facilitator HTTP client
        budget.ts           # Spending limits (per-request, daily, total)
        history.ts          # JSONL-based payment history
        meta-tag.ts         # HTML meta tag parser
        publisher-client.ts # Server-mode payment submission
        crypto.ts           # PBKDF2+AES-256-GCM (Node.js crypto)
        storage.ts          # File-based storage (~/.paperwall/)
        networks.ts         # Network configs
        network-selector.ts # Order of the networks and choice for each payment
        network-preference.ts # Preferred network (network.json)
        payment-networks.ts # Networks payments may use now, and why they are refused
        balances.ts         # Balances of several networks
        output.ts           # JSON stdout output helpers
        logger.ts           # stderr logging
        server/
          index.ts            # Express server + A2A protocol wiring
          executor.ts         # AgentExecutor implementation (A2A SDK interface)
          request-orchestrator.ts  # Wraps fetchWithPayment with AP2 receipt creation
          receipt-manager.ts  # JSONL storage, explorer URLs, pagination
          receipt-viewer.ts   # HTML receipt dashboard
          access-gate.ts      # Bearer token auth with HMAC timing-safe comparison
          agent-card.ts       # A2A Agent Card builder (protocol v0.3.0)
          config.ts           # Server config resolution (CLI > env > file > default)
          demo-client.ts      # AP2 lifecycle demo runner
          types.ts            # Receipt, ServerConfig, context interfaces
          __tests__/          # Server unit tests
      CLAUDE.md             # Agent CLI usage guide for AI assistants

  demo/                     # Demo news site with SDK integration
    index.html              # Homepage with article cards
    articles/               # Article pages with Paperwall script tags
    css/                    # Demo site styles
```

---

## Development setup

### Prerequisites

- **Node.js 22 (22.22.2+) or 24 (24.15+)** (check with `node --version`). The dev toolchain needs it: jsdom 31, tsup 9 and Vitest 5 do not support older releases, and Node 25 and newer are not supported. Running the published agent CLI needs less; see [Agent CLI guide](agent-cli-guide.md#prerequisites)
- **npm 9+** (included with Node.js 22 and 24)
- **Chrome 120+** (for extension development)
- **Git** (to clone the repository)

### Installation

**For development (full monorepo):**

```bash
git clone https://github.com/kobaru/paperwall.git
cd paperwall
npm install
```

This installs dependencies for all three packages using npm workspaces.

**For agent CLI only** (if you just need to use the CLI, not develop on it):

```bash
npm install -g @kobaru/paperwall   # permission denied? use: sudo npm install -g @kobaru/paperwall
paperwall --help
```

### Building

Build all packages:

```bash
npm run build
```

Or build individual packages:

```bash
npm run build --workspace=packages/sdk
npm run build --workspace=packages/extension
npm run build --workspace=packages/agent
```

**SDK build** uses tsup to produce three bundles: ESM (`index.js`), CJS (`index.cjs`), and IIFE (`index.iife.js`). The IIFE bundle self-initializes from `data-*` attributes on its own `<script>` tag.

**Extension build** uses esbuild to bundle the service worker (ESM), content script (IIFE), and popup (IIFE). Static files (manifest, HTML, CSS, icons) are copied to `dist/`.

**Agent build** uses tsup to produce a single ESM CLI bundle.

### Loading the extension for development

1. Build the extension: `npm run build --workspace=packages/extension`
2. Open `chrome://extensions` in Chrome
3. Enable "Developer mode" (toggle in top-right)
4. Click "Load unpacked"
5. Select the `packages/extension/dist-chrome` directory
6. The extension appears in your toolbar

After making changes, rebuild and click the "Reload" button on `chrome://extensions`.

### Running demos and testing

Paperwall includes multiple demo scenarios to test the full payment workflow. All demos require building the SDK first.

#### Prerequisites

Build all packages before running any demos:

```bash
npm run build
```

This creates the SDK bundle at `packages/sdk/dist/index.iife.js` which is required by the demo site.

---

#### Demo 1: Browser Extension with Demo Site

Test the full user experience with the Chrome extension and a local news site.

**1. Start the demo server:**

```bash
npm run demo
```

Or manually:

```bash
node demo/server.js          # Default port 8080
node demo/server.js 3000     # Custom port
```

**2. Load the extension:**

Follow the [extension loading instructions](#loading-the-extension-for-development) above.

**3. Open the demo site:**

The extension only runs on `https://` pages and never on `localhost`, so start the demo server on a local HTTPS domain as described in the [demo README](../demo/README.md#4-use-a-local-https-domain-to-test-the-browser-extension). Then visit `https://demo.paperwall.test:8080` in Chrome. You'll see "The Daily Paper" homepage with the paywalled articles:

- **Article 1**: "The Rise of Micropayments" ($0.01 USDC)
- **Article 2**: "The Thirty-Cent Problem" ($0.01 USDC)
- **Article 3**: "The Ad-Free Web" ($0.01 USDC)
- **Article 4**: "Multi-Chain Micropayments" ($0.01 USDC)

**4. Test the payment flow:**

- Open the extension, agree to the use of your data and create a wallet (first time), or unlock it with your password
- Click any article to view it, or reload it if it was already open
- The Paperwall extension detects the payment signal
- Extension popup appears: "Pay $0.01 USDC to remove ads?"
- Approve payment → ads are removed and thank-you banner appears
- Decline payment → ads remain, no charge

> **Important:** Do not open `demo/index.html` via `file://` -- browser extensions and `postMessage` origin validation require a web origin, and the extension requires HTTPS.

---

#### Demo 2: Agent CLI Fetch

Test headless payments with the agent CLI tool.

**1. Create a wallet (one-time setup):**

```bash
paperwall wallet create   # prompts for storage backend (keychain / machine-bound / password)
```

**2. Set budget limits:**

```bash
paperwall budget set --per-request 0.10 --daily 5.00 --total 50.00
```

**3. Check your wallet balance:**

```bash
paperwall wallet balance
```

**4. Start the demo server** (if not already running):

```bash
npm run demo
```

**5. Fetch a paywalled article:**

```bash
paperwall fetch http://localhost:8080/articles/article-1.html --max-price 0.05
```

**Expected output (JSON to stdout):**

```json
{
  "ok": true,
  "content": "<!DOCTYPE html>...",
  "payment": {
    "mode": "client",
    "amountFormatted": "0.01",
    "txHash": "0xabc123...",
    "network": "eip155:324705682",
    "token": "0x2e08028E3C4c2356572E096d8EF835cD5C6030bD"
  }
}
```

**6. View payment history:**

```bash
paperwall history
paperwall history --last 5
```

**7. Check remaining budget:**

```bash
paperwall budget status
```

**Exit codes:**
- `0`: Success (content fetched, with or without payment)
- `1`: Operational error (network error, facilitator error, etc.)
- `2`: Payment declined (budget, price or network setting) — **Do not retry**, change the setting first
- `3`: No wallet configured — Run `wallet create` first

---

#### Demo 3: A2A Server Mode

Test the Agent-to-Agent protocol by running Paperwall as a JSON-RPC server.

**1. Start the A2A server:**

```bash
PAPERWALL_ACCESS_KEYS=demo-key-123 paperwall serve --port 4000
```

The server exposes:
- `/.well-known/agent-card.json` — Agent discovery (public)
- `/rpc` — JSON-RPC 2.0 endpoint (requires Bearer token)
- `/receipts` — HTML receipt viewer (requires Bearer token)
- `/health` — Health check (public)

**2. Discover the agent card:**

```bash
curl http://localhost:4000/.well-known/agent-card.json
```

**Response:**

```json
{
  "name": "Paperwall Agent",
  "protocolVersion": "0.3.0",
  "capabilities": ["message/send"],
  "description": "x402 micropayment agent for paywalled web content",
  "url": "http://localhost:4000"
}
```

**3. Send a JSON-RPC payment request:**

Start the demo server first (`npm run demo` in another terminal), then:

```bash
curl -X POST http://localhost:4000/rpc \
  -H "Authorization: Bearer demo-key-123" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "message/send",
    "params": {
      "message": {
        "kind": "message",
        "messageId": "msg-001",
        "role": "user",
        "parts": [{
          "kind": "data",
          "data": {
            "url": "http://localhost:8080/articles/article-1.html",
            "maxPrice": "0.10",
            "agentId": "demo-client"
          }
        }]
      }
    }
  }'
```

**4. View receipts in browser:**

Open `http://localhost:4000/receipts` in your browser (you'll be prompted for the Bearer token).

Filter receipts by stage and date:
- `http://localhost:4000/receipts?stage=settled`
- `http://localhost:4000/receipts?stage=declined`
- `http://localhost:4000/receipts?from=2026-01-01&to=2026-02-01`

---

#### Demo 4: Full AP2 Lifecycle Demo

Run an automated demo that tests the complete Agent Protocol 2 (AP2) payment lifecycle.

**1. Start the A2A server** (in terminal 1):

```bash
PAPERWALL_ACCESS_KEYS=demo-key-123 paperwall serve --port 4000
```

**2. Start the demo site** (in terminal 2):

```bash
npm run demo
```

**3. Run the AP2 demo** (in terminal 3):

```bash
paperwall demo \
  --server http://localhost:4000 \
  --agent-key demo-key-123 \
  --articles \
    http://localhost:8080/articles/article-1.html \
    http://localhost:8080/articles/article-2.html \
    http://localhost:8080/articles/article-3.html \
  --verbose
```

**Expected output (stderr shows progress):**

```
[paperwall demo] Connecting to http://localhost:4000...
[paperwall demo] Discovered: Paperwall Agent (protocol 0.3.0)

[1/3] http://localhost:8080/articles/article-1.html
  ├── Intent: requesting content...
  ├── Authorization: budget check passed
  ├── Settlement: tx 0xabc123def456... on eip155:324705682
  └── Receipt: 12345678... [settled]

[2/3] http://localhost:8080/articles/article-2.html
  ├── Intent: requesting content...
  ├── Authorization: budget check passed
  ├── Settlement: tx 0x789abcdef012... on eip155:324705682
  └── Receipt: 87654321... [settled]

[3/3] http://localhost:8080/articles/article-3.html
  ├── Intent: requesting content...
  ├── Authorization: budget check passed
  ├── Settlement: tx 0x345678abcdef... on eip155:324705682
  └── Receipt: 24681357... [settled]

--- Demo Summary ---
Total requests: 3
Successful: 3
Declined: 0
```

**stdout outputs JSON audit trail:**

```json
{
  "ok": true,
  "summary": {
    "totalRequests": 3,
    "successfulFetches": 3,
    "declinedFetches": 0,
    "explorerLinks": [...]
  },
  "results": [...]
}
```

**What the demo tests:**

- ✅ Agent card discovery via `.well-known/agent-card.json`
- ✅ JSON-RPC message/send method
- ✅ Bearer token authentication
- ✅ Budget enforcement and authorization stage
- ✅ On-chain settlement via facilitator
- ✅ AP2 receipt creation (intent → settled/declined)
- ✅ Receipt persistence to `~/.paperwall/receipts.jsonl`

---

#### Demo Troubleshooting

**Port conflicts:**

If port 8080 or 4000 is already in use:

```bash
node demo/server.js 3000              # Demo site on port 3000
paperwall serve --port 5000     # A2A server on port 5000
```

**Budget exceeded (exit code 2):**

```bash
paperwall budget set --per-request 0.50 --daily 10.00 --total 100.00
```

**No wallet (exit code 3):**

```bash
paperwall wallet create
```

**Insufficient balance:**

Fund your wallet with USDC on a supported testnet (SKALE Testnet or Base Sepolia). See [Network Configuration](#network-configuration) in demo/README.md for faucet links and bridging instructions.

---

## Testing

### Running tests

Run all tests:

```bash
npm test
```

Run tests for a specific package:

```bash
npm test --workspace=packages/sdk
npm test --workspace=packages/extension
npm test --workspace=packages/agent
```

Watch mode:

```bash
npm run test:watch --workspace=packages/sdk
```

### Testing framework

All packages use **Vitest**. Tests are co-located with source files (agent) or in `__tests__/` directories (SDK, extension). 900+ tests across all packages. Agent and integration tests run with a temporary home folder (`test/temp-home.ts`), so they never touch your `~/.paperwall/`.

### Test organization

**SDK tests** (`packages/sdk/__tests__/`):
- `index.test.ts` -- Paperwall.init() and autoInit() behavior
- `config.test.ts` -- Config parsing and validation
- `config-publisher-key.test.ts` -- The publisher key in `parseConfig()`: without a wallet, under its old name `siteKey`, and secret keys
- `messaging.test.ts` -- postMessage handling and timeouts
- `signal.test.ts` -- Meta tag emission and removal
- `badge.test.ts` -- Badge DOM insertion and removal

**Extension tests** -- 1054 tests across 49 files:

Background tests (`packages/extension/__tests__/`):
- `message-router.test.ts` -- All message types, auth checks, error paths
- `message-router-history.test.ts` -- History message handlers (8 tests). Covers `GET_HISTORY_SETTINGS` default, `SET_HISTORY_RECORDING` update and non-boolean rejection, `CLEAR_HISTORY` keeping wallet, trusted sites and budget counters, clear storage failure, and rejecting the three history messages from a web page
- `payment-flow.test.ts` -- Full payment orchestration
- `key-manager.test.ts` -- Key generation, encryption, decryption
- `facilitator.test.ts` -- HTTP client, URL validation, SSRF protection
- `balance.test.ts` -- Balance fetching with caching
- `bridge.test.ts` -- Content script bridge behavior
- `detector.test.ts` -- Meta tag scanning and observation
- `history.test.ts` -- Payment history storage (10 tests). Covers adding, paging, status updates and the 1000-record cap
- `page-state.test.ts` -- Page state and payment records in session storage
- `network-preference.test.ts` -- The stored preferred network: validation, writing, going back to automatic, and the messages for the reader
- `preferred-network.test.ts` -- Paying with a preferred network: its messages, fallback on and off, a preference changed while the prompt is open, auto-pay, and an invalid stored value
- `preferred-network-approval.test.ts` -- What an approval still allows when the preference changes, before or during the payment, or cannot be read
- `second-network-approval.test.ts` -- An approval covers only the real network shown: refusals and skipped networks, the prompt that follows, offering a refused network again, prompts still open, unknown outcomes, storage failures, auto-pay, and the texts
- `repeat-payment.test.ts` -- Never charging a page twice: repeated announcements, unclear answers, storage failures, changed prices, shared budgets, and paying on the network the popup showed
- `publisher-key-wallets.test.ts` -- Pages with only a publisher key: the wallet read from `/supported` for each payment, networks without a wallet, a wallet changed between two payments, unknown networks, and the network shown in the popup
- `publisher-key-refusals.test.ts` -- The neutral message for each facilitator refusal, and the cases that keep their own text (insufficient balance, unknown outcome). Both files, the two `preferred-network` ones and `second-network-approval.test.ts` share `helpers/publisher-key-setup.ts`
- `content-page-lifecycle.test.ts` -- Page ID, the publisher key, leaving and restoring a page, and dropping results that belong to another page
- `history-writes.test.ts` -- Payment history write queue (18 tests). Covers concurrent writes, `clearHistory` racing pending writes, status updates on cleared records, and the history recording setting
- `x402-compliance.test.ts` -- x402 protocol compliance

Auto-pay tests (`packages/extension/__tests__/`):
- `auto-pay-storage.test.ts` -- Storage CRUD, checkAndDeduct atomicity, refundSpending, lazy period resets
- `auto-pay-rules.test.ts` -- 11-step decision chain evaluation
- `held-spending.test.ts` -- Budget of refused payments: held while they can be charged, given back or kept by the state on the chain, period changes, both real networks, and networks that don't answer
- `content-auto-pay.test.ts` -- Content script auto-pay detection integration

Background tests (`packages/extension/src/background/__tests__/`):
- `export-import.test.ts` -- EXPORT_PRIVATE_KEY and IMPORT_PRIVATE_KEY message handlers (17 tests). Covers sender origin validation, password validation, no-wallet errors, correct/wrong password, key format validation (hex chars, length), import with/without 0x prefix, session key cleared after import, overwriting existing wallet

Popup tests (`packages/extension/src/popup/__tests__/`):
- `history-cache.test.ts` -- Singleton history cache with pending-promise deduplication (6 tests). Covers first call sends GET_HISTORY, cached second call, failure returns empty array, re-fetch after clearHistoryCache(), concurrent callers share single in-flight request, sendMessage throws returns empty array
- `settings.test.ts` -- DOM tests for the settings screen (9 tests). Covers address truncation, button rendering, export three-step flow (warning, password input, key reveal), import destructive gate (disabled button, checkbox enable, password mismatch error), about section version
- `settings-history.test.ts` -- DOM tests for the Payment History section of Settings (13 tests). Covers section order and scope copy, switch state from `GET_HISTORY_SETTINGS` (loading, on, off, hidden on load failure), toggle success, failure and retry, clear confirmation, cancel, clear success with cache refresh, and clear failure
- `settings-history-edge-cases.test.ts` -- Edge cases for the same section (15 tests). Covers controls disabled while a request is in flight, unreachable service worker, responses without usable fields, and keyboard focus after each request. Both files and `settings-network.test.ts` share `helpers/settings-history-harness.ts`
- `settings-network.test.ts` -- DOM tests for the Preferred network section of Settings
- `tab-content.test.ts` -- Tab renderer tests (9 tests). Covers clearing the content area, passing records to the History and Stats tabs, emptying them after Settings clears the history, redrawing an open History, Stats or Home tab (but not Settings or Budget) when the clear finishes, and the Home tab's "View all" link
- `stats-aggregations.test.ts` -- Pure function tests for stats helpers (11 tests). Covers filterByDays, sumAmountFormatted, topSites, groupByMonth, groupByDay (bucket count, accumulation, window exclusion)
- `history-full.test.ts` -- Full history screen rendering
- `tab-bar.test.ts` -- Tab bar component behavior
- `index.test.ts` -- Popup start without a wallet: the data consent comes first, and the password fields only after "I agree"

### Extension testing patterns

**Realistic Chrome storage mock.** The export-import tests use a `createStorageMock()` helper that simulates `chrome.storage.local` and `chrome.storage.session` with an in-memory store. This avoids brittle `mockResolvedValue` chains and lets tests exercise the actual read-after-write behavior of the message handlers:

```typescript
function createStorageMock() {
  let store: Record<string, unknown> = {};
  return {
    get: vi.fn(async (keys?: string | string[] | null) => {
      if (!keys || keys === null) return { ...store };
      if (typeof keys === 'string') return keys in store ? { [keys]: store[keys] } : {};
      const result: Record<string, unknown> = {};
      for (const k of keys) { if (k in store) result[k] = store[k]; }
      return result;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => { Object.assign(store, items); }),
    _getStore: () => store,
    _reset: () => { store = {}; },
  };
}
```

Use `_reset()` in `beforeEach` to clear state between tests. Use `_getStore()` to assert on stored values without going through the mock.

**Module isolation with `vi.resetModules()`.** The history-cache tests need a fresh module instance per test because the cache is a module-level singleton. Calling `vi.resetModules()` in `beforeEach` clears the module registry, and each test dynamically imports the module to get a clean cache:

```typescript
beforeEach(() => {
  vi.resetModules();
  (global as any).chrome = { /* ... full mock ... */ };
});

it('returns cached result without re-sending on second call', async () => {
  const { loadHistoryCache, clearHistoryCache } = await import('../history-cache.js');
  clearHistoryCache();
  // ...test logic...
});
```

This pattern is necessary for any module that holds singleton state. Without `vi.resetModules()`, the cached promise from a previous test leaks into the next one.

**DOM tests with jsdom.** The settings and stats-aggregations tests use the `// @vitest-environment jsdom` pragma at the top of the file. This gives tests access to `document`, DOM APIs, and event dispatch without a browser. Tests create a container element, call the render function, and assert on the resulting DOM structure.

**Agent tests** (`packages/agent/src/*.test.ts`):
- `cli.test.ts` -- CLI command parsing and output
- `payment-engine.test.ts` -- Full payment flow (402, client, server modes)
- `payment-engine-publisher-key-wallets.test.ts` -- Pages with only a publisher key: the wallet read from `/supported` for each payment, networks without a wallet, pages where only some offers have one, `--network`, and a wallet changed between two payments
- `payment-engine-publisher-key-refusals.test.ts` -- The neutral message for each facilitator refusal, the cases that keep their own text (other errors, unknown outcome), and secret keys. Both files share `__tests__/helpers/publisher-key-backend.ts`
- `wallet.test.ts` -- Wallet creation, key resolution
- `budget.test.ts` -- Budget checking and enforcement
- `facilitator.test.ts` -- Facilitator client
- `signer.test.ts` -- EIP-712 signing
- `meta-tag.test.ts` -- HTML meta tag parsing
- `meta-tag-publisher-key.test.ts` -- The publisher key and its old name `siteKey` in the meta tag, the script tag and the init call
- `publisher-client.test.ts` -- Server-mode submission
- `crypto.test.ts` -- Encryption/decryption
- `storage.test.ts` -- File storage
- `balance.test.ts` -- Balance query of one network
- `balances.test.ts` -- Balances of several networks, with some or all of them failing
- `payment-networks.test.ts` -- Networks payments may use, and when payments are refused
- `history.test.ts` -- JSONL history
- `networks.test.ts` -- Network config
- `network-preference.test.ts` -- Reading, writing and validating `network.json`
- `preferred-network.test.ts` -- Payments with a preferred network: order, fallback on and off, invalid file
- `network-commands.test.ts` -- `network prefer`, `status` and `reset`: output, exit codes, required network

**A2A Server tests** (`packages/agent/src/server/__tests__/`):
- `server.test.ts` -- Express server setup and route wiring
- `executor.test.ts` -- AgentExecutor message handling
- `request-orchestrator.test.ts` -- Payment orchestration and receipt creation
- `receipt-manager.test.ts` -- JSONL storage and filtering
- `receipt-viewer.test.ts` -- HTML receipt rendering
- `access-gate.test.ts` -- Bearer token auth and timing-safe comparison
- `agent-card.test.ts` -- Agent Card builder
- `config.test.ts` -- Config resolution precedence
- `demo-client.test.ts` -- Demo runner output formatting

### Type checking

```bash
npm run lint
```

This runs `tsc --noEmit` for the SDK and extension packages.

---

## Debugging the extension

The extension logs key events (page detection, payment flow, settlement results) to the **service worker console**, not the regular browser DevTools.

To view the logs:

1. Open `chrome://extensions` in Chrome
2. Make sure **Developer mode** is enabled (toggle in the top-right corner)
3. Find **Paperwall** in the list
4. Click the **"service worker"** link under "Inspect views"
5. A separate DevTools window opens — check the **Console** tab

Log entries are prefixed with `[paperwall <ISO timestamp>]` and include:

- **Page detected** — origin, price, mode, optimistic flag
- **Optimistic/Non-optimistic flow** — which payment path was taken
- **Background settlement started** — request ID
- **Settlement confirmed** — request ID and transaction hash
- **Settlement/Payment failed** — request ID and error message
- **Payment refused** — why the payment was refused; the reader and the page only get a neutral message, except that an insufficient balance is still explained to the reader

The regular browser console (F12 on a page) shows SDK-level messages from the content script, but all wallet and payment logic runs in the service worker.

## Key technical decisions

### Multi-network configuration

Paperwall supports four networks. Publishers can accept payment on any or all of them.

| Network | CAIP-2 | Type |
|---------|--------|------|
| SKALE Testnet | `eip155:324705682` | Testnet |
| Base Sepolia | `eip155:84532` | Testnet |
| SKALE Mainnet | `eip155:1187947933` | Mainnet |
| Base Mainnet | `eip155:8453` | Mainnet |

**Priority order (extension and agent auto-select):** SKALE Testnet → Base Sepolia → SKALE Mainnet → Base Mainnet. The payer's available balance on each network determines which is selected; priority breaks ties. In the agent, `paperwall network prefer` [changes this order](agent-cli-guide.md#how-the-network-is-chosen).

**SDK: `data-accepts` attribute (multi-network)**

```html
<script src="..."
  data-pay-to="0xYOUR_ADDRESS"
  data-price="10000"
  data-accepts='[
    {"network":"eip155:324705682"},
    {"network":"eip155:84532"},
    {"network":"eip155:1187947933"},
    {"network":"eip155:8453"}
  ]'
></script>
```

**SDK: `accepts` JS API (multi-network)**

```typescript
Paperwall.init({
  facilitatorUrl: 'https://gateway.kobaru.io',
  payTo: '0xYOUR_ADDRESS',
  price: '10000',
  accepts: [
    { network: 'eip155:324705682' },
    { network: 'eip155:84532' },
  ],
});
```

`network` and `accepts` are mutually exclusive. `data-network` / `network` (single-network) is still supported for backwards compatibility.

**Extension:** Checks balances on all configured networks and selects the best one automatically. The reader can put SKALE or Base first in Settings (see [Preferred network messages](#preferred-network-messages)). The popup balance display shows balances across all networks. Payments made on a testnet network show a **TEST** badge in the payment history.

**Agent CLI:** `paperwall wallet balance` lists balances on all four networks. `paperwall fetch <url>` auto-selects a network from the publisher's signal. Use `--network eip155:8453` to pay only on that network, or `paperwall network prefer base` to try Base first.

### Why these networks?

A $0.01 payment is worthless if it costs $0.05 in gas, so Paperwall needs networks where a transaction costs a fraction of a cent. SKALE and Base meet that, are EVM-compatible, and have USDC with EIP-3009. The protocol isn't tied to them.

### Why EIP-712 and transferWithAuthorization?

Standard ERC-20 transfers require the sender to submit a transaction and pay gas. `transferWithAuthorization` (EIP-3009) allows a third party (the facilitator) to submit a signed authorization on behalf of the sender. This enables gasless payments: the reader signs, the facilitator submits, and the reader pays zero gas.

The EIP-712 typed data signature includes:
- `from` / `to` addresses
- `value` (payment amount)
- `validAfter` / `validBefore` (time bounds, 300-second window)
- `nonce` (random 32-byte value to prevent replay)

### Why Chrome Extension MV3?

Manifest V3 is required for new Chrome extensions. Paperwall uses:
- **Service worker** (not persistent background page) for wallet operations
- **Session storage** (`chrome.storage.session`) for decrypted private key -- automatically cleared when Chrome closes
- **Content scripts** for page detection
- **Strict CSP** (`script-src 'self'; object-src 'self'`) on extension pages

### Why PBKDF2 + AES-256-GCM?

Wallet encryption uses:
- **PBKDF2** with **600,000 iterations** and SHA-256 for key derivation (OWASP recommendation)
- **AES-256-GCM** for authenticated encryption
- **32-byte random salt** and **12-byte random IV** per encryption
- All cryptographic operations use the Web Crypto API (extension) or Node.js `crypto` module (agent)

### Why IIFE for the SDK?

The SDK must work via a plain `<script>` tag without build tools. The IIFE format:
- Self-executes immediately on load
- Auto-initializes from `data-*` attributes on `document.currentScript`
- Exposes `Paperwall` as a global for JavaScript API usage
- Minified to ~5 KB with zero runtime dependencies

---

## Code patterns

### Message passing

The extension uses a layered message system:

1. **SDK -> Content Script**: `window.postMessage({ type: 'PAPERWALL_PAYMENT_REQUIRED', ... })`
2. **Content Script -> Service Worker**: `chrome.runtime.sendMessage({ type: 'PAGE_HAS_PAPERWALL', ... })`
3. **Service Worker -> Content Script**: `chrome.tabs.sendMessage(tabId, { type: 'PAYMENT_COMPLETE', ... })` (also `PAYMENT_OPTIMISTIC`, `PAYMENT_CONFIRMED`, `PAYMENT_SETTLE_FAILED`)
4. **Content Script -> SDK**: `window.postMessage({ type: 'PAPERWALL_PAYMENT_RESULT', ... })`

The content script bridge (`bridge.ts`) translates between the `PAPERWALL_*` message namespace (page-facing) and internal extension messages. For optimistic settlement, the bridge relays three additional message types: `PAYMENT_OPTIMISTIC` (content unlocked, settlement pending), `PAYMENT_CONFIRMED` (settlement succeeded), and `PAYMENT_SETTLE_FAILED` (settlement failed).

### Sensitive operation authorization

The message router (`message-router.ts`) restricts sensitive operations (wallet creation, unlock, payment, balance, history) to messages originating from the extension's own pages:

```typescript
if (!sender.url?.startsWith(`chrome-extension://${chrome.runtime.id}/`)) {
  sendResponse({ success: false, error: 'Unauthorized sender' });
  return true;
}
```

Content scripts and web pages cannot invoke these operations directly.

### Wallet management messages

The Settings tab uses two additional message types to manage private keys:

**`EXPORT_PRIVATE_KEY`** -- Decrypts and returns the private key.

```typescript
// Request
{ type: 'EXPORT_PRIVATE_KEY', password: string }

// Response (success)
{ success: true, privateKey: string }

// Response (failure)
{ success: false, error: string }
```

**`IMPORT_PRIVATE_KEY`** -- Replaces the current wallet with an imported key. The key is encrypted with the provided password. After import, the wallet is locked and requires unlock.

```typescript
// Request
{ type: 'IMPORT_PRIVATE_KEY', privateKey: string, password: string }

// Response (success)
{ success: true, address: string }

// Response (failure)
{ success: false, error: string }
```

Both message types are restricted to extension-origin senders (popup and options pages only).

### Payment history messages

The Settings tab uses three message types to control local payment history. All three are restricted to extension-origin senders; other senders get `{ success: false, error: 'Unauthorized sender' }`.

**`GET_HISTORY_SETTINGS`** -- Returns whether new payments are recorded.

```typescript
// Request
{ type: 'GET_HISTORY_SETTINGS' }

// Response (success)
{ success: true, recordingEnabled: boolean }

// Response (storage read failed)
{ success: false, error: string }
```

**`SET_HISTORY_RECORDING`** -- Turns recording of future payments on or off. Existing records are kept.

```typescript
// Request
{ type: 'SET_HISTORY_RECORDING', enabled: boolean }

// Response (success)
{ success: true, recordingEnabled: boolean }

// Response (enabled is not a boolean)
{ success: false, error: 'Invalid parameters: enabled (boolean) required' }
```

**`CLEAR_HISTORY`** -- Removes the `paymentHistory` key only. The wallet, auto-pay rules, budget counters, and the recording setting are kept. The write is queued behind any in-flight history write, and a status update for a record that no longer exists is skipped, so a settlement that finishes during the clear cannot bring cleared records back. A payment still in progress when you clear may add its own record once it finishes, if recording is on (the non-optimistic flow calls `addPayment` only after settlement).

```typescript
// Request
{ type: 'CLEAR_HISTORY' }

// Response (success)
{ success: true }

// Response (storage write failed)
{ success: false, error: string }
```

### Preferred network messages

The Settings tab uses two message types for the preferred network. Both are restricted to extension-origin senders. The preference is stored in `chrome.storage.local` under `networkPreference`:

```typescript
interface NetworkPreference {
  order: ('skale' | 'base')[]; // Chosen families, best first
  fallback: boolean;           // Whether families outside `order` may be used
}
```

**`GET_NETWORK_PREFERENCE`** -- Returns the stored preference, or `null` when the choice is automatic.

```typescript
// Request
{ type: 'GET_NETWORK_PREFERENCE' }

// Response (success)
{ success: true, preference: NetworkPreference | null }

// Response (the stored value is invalid; payments are blocked until a new choice)
{ success: true, preference: null, invalid: true }

// Response (storage read failed)
{ success: false, error: string }
```

**`SET_NETWORK_PREFERENCE`** -- Replaces the stored preference. `null` removes it and goes back to automatic.

```typescript
// Request
{ type: 'SET_NETWORK_PREFERENCE', preference: NetworkPreference | null }

// Response (success)
{ success: true, preference: NetworkPreference | null }

// Response (invalid preference, or storage write failed)
{ success: false, error: string }
```

The payment prompt uses the preference too:

- **`GET_PAGE_STATE`** returns `networkPreference` (`NetworkPreference | null`). It adds `networkProblem` (`'not_accepted' | 'invalid_preference'`) when the preference leaves nothing to pay with.
- **`SIGN_AND_PAY`** takes the same `networkPreference` back. A value that differs from the stored one is refused with "This page changed. Open Paperwall again to see what you are paying for." A missing value means automatic. The answer is the same when a preference saved during the payment rules the network out.

An approval for a real network covers only that one (see [Architecture](architecture.md#browser-extension)):

- **`SIGN_AND_PAY`** returns `approvalNeeded: true`, with `success: false`, when the approved real network can't be paid and another one can. Send `GET_PAGE_STATE` with `failedNetwork`, the network just approved, and show the prompt for the network it returns. If it is the same one, show the `error` instead.
- **`GET_PAGE_STATE`** returns `refusedNetworks` (`string[]`), the real networks that refused a signed payment for this page. `network` is one of them only when no other real network can be paid. `realPaymentSigned` (`boolean`) stays true after the list is cleared: the prompt must then warn that an earlier payment may still go through.

### Popup tab shell architecture

The popup uses a tab-based shell rendered by `renderMainShell()` in `popup/index.ts`. Key implementation details:

- **`renderMainShell(app, address, initialTab)`** -- Builds the tab bar and content area. Restores the last active tab from `chrome.storage.session` so tab state persists across popup open/close cycles.
- **`switchTab(tab)`** -- Saves the active tab to session storage, redraws the tab bar, and renders the selected tab with the renderer from `tab-content.ts`.
- **`createTabContentRenderer(content, address, records, onNavigate)`** (`tab-content.ts`) -- Returns the function that clears the content area and renders one tab. It holds the records passed to the History and Stats tabs and gives the Settings screen an `onHistoryCleared` callback (`SettingsOptions`). When a clear succeeds, the callback drops those records; if the reader moved to History, Stats or Home while the clear was in flight, it redraws that tab. Home needs no stored records because it fetches its recent payments with `GET_HISTORY` each time it renders, but that read is not queued behind history writes, so a Home opened while the clear was waiting could show deleted records. Redrawing Home after the clear fetches the history again.
- **`history-cache.ts`** -- A singleton that loads payment history once and shares it between the History and Stats tabs. Call `loadHistoryCache()` to populate and `clearHistoryCache()` to invalidate (for example, after wallet creation or import, or after the reader clears payment history in Settings).
- **Open in Tab** -- The tab bar includes an arrow button that calls `chrome.tabs.create()` with the popup URL and a `#tab=<name>` hash. The popup router reads this hash on init to restore the correct tab.

### Auto-pay system

The extension includes an auto-pay system that lets users trust sites for automatic payment approval within budget limits. It consists of four modules:

**Storage** (`background/auto-pay-storage.ts`):
Manages CRUD operations for auto-pay rules in `chrome.storage.local`. Key operations:
- `getRules()` / `saveRules()` -- Read/write the full `AutoPayRules` object
- `checkAndDeduct(origin, amountRaw)` -- Atomic read-modify-write that checks all budget limits and deducts in a single operation. Prevents race conditions from concurrent payments.
- `refundSpending(origin, amountRaw, deductedAt)` -- Reverses a deduction if payment fails after budget was charged and nothing was signed for a real network.
- `holdSpending(hold)` / `closeHold(nonce, { refund })` -- Keep the budget of a refused real payment deducted, and end the hold later.
- Lazy period resets: daily budget resets after 24 hours have elapsed, monthly budget resets when the UTC calendar month changes. Resets happen on read, not on a timer.

**Held spending** (`background/held-spending.ts`):
`releaseExpiredHolds()` asks the networks whether the held payments were charged after they expired, and gives back the budget of the ones that were not. See **Held spending** in [architecture.md](architecture.md).

**Rules engine** (`background/auto-pay-rules.ts`):
An 11-step decision chain called from the service worker when a page is detected. Returns an `AutoPayDecision` with one of: `auto-pay`, `prompt`, `prompt-budget-exceeded`, `prompt-price-increased`, `block`, or `skip`.

Decision chain (strict order):
0. Origin validation -- block (HTTPS enforcement, private IP blocking via `shared/origin-security.ts`)
1. Rate limiting -- block (max 5 attempts per origin per 60s, in-memory)
2. Denylist check -- block
3. Wallet unlock check -- skip
4. Global enabled check -- prompt
5. Trusted site check -- prompt (if not trusted)
6. Price-tier check -- prompt-price-increased
7. Per-site monthly budget -- prompt-budget-exceeded
8. Global daily budget -- prompt-budget-exceeded
9. Global monthly budget -- prompt-budget-exceeded
10. All pass -- auto-pay

**Types** (`shared/auto-pay-types.ts`):
Shared between background and popup bundles. Defines `SiteRule` (per-site origin, max amount, monthly budget, spending, period start) and `AutoPayRules` (global limits, per-site map, denylist, onboarding state).

**Message types** for auto-pay (10 total, all restricted to extension-origin senders):

| Message type | Purpose |
|-------------|---------|
| `GET_AUTO_PAY_RULES` | Fetch current rules for the Budget tab |
| `AUTO_PAY_TRUST_SITE` | Add a site to the trusted list |
| `AUTO_PAY_REMOVE_SITE` | Remove a site from the trusted list |
| `AUTO_PAY_UPDATE_SITE` | Update a site's budget settings |
| `AUTO_PAY_UPDATE_GLOBALS` | Update global limits (daily, monthly, per-site default) |
| `AUTO_PAY_TOGGLE_PAUSE` | Pause or resume auto-pay globally |
| `AUTO_PAY_ADD_DENYLIST` | Block a site |
| `AUTO_PAY_REMOVE_DENYLIST` | Unblock a site |
| `AUTO_PAY_INIT_DEFAULTS` | Initialize default rules during onboarding |
| `DISMISS_EXPLAINER` | Dismiss the auto-pay explainer banner |

**Budget UI** (`popup/screens/budget.ts`):
The fifth popup tab. Shows daily/monthly progress bars, trusted sites list with per-site budgets, and denylist management.

**Onboarding** (`popup/screens/onboarding.ts`):
First-run screen shown after wallet creation. Lets the user set initial daily, monthly, and per-site spending limits before entering the main dashboard.

**Amount helpers** (`shared/format.ts`):
`dollarToRaw()` and `rawToDollar()` convert between human-readable dollar strings and raw USDC unit strings (6 decimals).

### USDC amount formatting

USDC uses 6 decimal places. Amounts are stored and transmitted as strings of the smallest unit (1 USDC = 1,000,000 smallest units):

| Human-readable | Smallest unit string | BigInt |
|----------------|---------------------|--------|
| $0.01 | `"10000"` | `10000n` |
| $1.00 | `"1000000"` | `1000000n` |
| $1.50 | `"1500000"` | `1500000n` |

The `formatUsdc()` / `formatUsdcFromString()` helpers in `shared/format.ts` convert between these representations.

---

## Security considerations

### Wallet encryption

- Private keys are encrypted at rest using PBKDF2 + AES-256-GCM
- Decrypted keys are stored in `chrome.storage.session` (service worker and popup only, not content scripts)
- Session storage is set to `TRUSTED_CONTEXTS` access level
- Keys are automatically cleared when Chrome closes

### Brute-force protection

- Maximum 5 unlock attempts before 5-minute lockout
- Attempt counter and lockout timer are in-memory (service worker), reset on Chrome restart

### SSRF protection

The facilitator client (`facilitator.ts`) validates URLs before making requests:
- HTTPS only (no HTTP)
- Blocks private/internal IP addresses (10.x, 172.16-31.x, 192.168.x, localhost, link-local)
- Blocks IPv6 private ranges (fe80, fc00, fd00)

### Origin validation

- Content script bridge only accepts postMessage from the same origin (`event.origin === pageOrigin`)
- Rejects `null`, empty, and `about:` origins (sandboxed iframes)
- Service worker restricts sensitive operations to extension-origin senders

### Password requirements

- Minimum 12 characters
- Must include at least 3 of 4 categories: lowercase, uppercase, digits, special characters

---

## Contributing

See [CONTRIBUTING.md](../CONTRIBUTING.md) for the full contribution workflow.

Quick summary:

1. Fork the repository and create a feature branch
2. Make your changes with tests
3. Run `npm test` to verify all tests pass
4. Run `npm run lint` to verify type checking passes
5. Submit a pull request with a clear description

### Good first issues

Look for issues labeled `good-first-issue` on GitHub. These are typically:
- Documentation improvements
- Test coverage additions
- Minor bug fixes
- Code cleanup and refactoring

---

## Useful links

- [Architecture deep dive](architecture.md) -- Payment flow, protocol details, security model
- [Agent CLI reference](../packages/agent/CLAUDE.md) -- CLI commands and integration patterns
- [A2A Server guide](a2a-server-guide.md) -- Running Paperwall as an A2A-compatible service
- [Publisher guide](publisher-guide.md) -- How publishers integrate the SDK
- [User guide](user-guide.md) -- End-user extension installation and usage
- [Releasing the extension](releasing-extension.md) -- Build, store submission and one-time setup
- [Releasing the npm packages](releasing-npm.md) -- SDK and agent, published from a tag
- [CONTRIBUTING.md](../CONTRIBUTING.md) -- Contribution guidelines
