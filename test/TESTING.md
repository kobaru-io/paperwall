# Paperwall Testing Strategy

Comprehensive testing across all 5 components to ensure system reliability.

## Testing Pyramid

```
                    ▲
                   ╱ ╲
                  ╱ E2E╲           6 tests (end-to-end scenarios)
                 ╱━━━━━━━╲
                ╱         ╲
               ╱Integration╲       60+ tests (component interactions)
              ╱━━━━━━━━━━━━━╲
             ╱               ╲
            ╱   Unit Tests    ╲    300+ tests (individual functions)
           ╱━━━━━━━━━━━━━━━━━━━╲
          ╱                     ╲
         ╱_______________________╲
```

## Test Structure

```
vitest.config.mts                     # Temporary home for `npx vitest run <file>` from the repo root
test/
├── temp-home.ts                      # Gives each test file a temporary home
├── temp-home-root.ts                 # Makes the folder of those homes and removes it after the run
├── integration/                      # Integration tests (NEW)
│   ├── setup.ts                      # Shared test environment
│   ├── 01-sdk-extension.test.ts      # SDK ↔ Extension
│   ├── 02-agent-cli-demo.test.ts     # Agent CLI ↔ Demo
│   ├── 03-a2a-server.test.ts         # A2A Server
│   ├── 04-extension-payment-flow.test.ts  # Extension flow
│   ├── 05-end-to-end.test.ts         # All 5 components
│   ├── 06-realistic-user-flow.test.ts     # User scenarios
│   ├── home-isolation.test.ts        # Fails if the tests would use your real home
│   ├── package.json                  # Integration test config
│   ├── vitest.config.ts              # Vitest settings
│   └── README.md                     # Integration test docs
│
packages/
├── sdk/__tests__/                    # SDK unit tests
│   ├── signal.test.ts
│   ├── badge.test.ts
│   ├── messaging.test.ts
│   ├── config.test.ts
│   └── index.test.ts
│
├── extension/__tests__/              # Extension unit tests
│   ├── key-manager.test.ts
│   ├── signer.test.ts
│   ├── facilitator.test.ts
│   ├── balance.test.ts
│   ├── detector.test.ts
│   ├── bridge.test.ts
│   ├── payment-flow.test.ts
│   ├── message-router.test.ts
│   └── history.test.ts
│
└── agent/src/                        # Agent unit tests
    ├── wallet.test.ts
    ├── budget.test.ts
    ├── signer.test.ts
    ├── facilitator.test.ts
    ├── payment-engine.test.ts
    ├── cli.test.ts
    ├── balance.test.ts
    ├── history.test.ts
    └── (more...)
```

## Component Test Coverage

### 1. SDK (`packages/sdk`)

**Unit Tests (5 files, ~40 tests)**
- ✅ Config parsing and validation
- ✅ Signal emission (x402 meta tag)
- ✅ Badge rendering and styling
- ✅ postMessage communication
- ✅ Extension detection (ping/pong)

**Integration Tests**
- ✅ SDK → Extension messaging
- ✅ Payment result handling
- ✅ Error propagation

### 2. Extension (`packages/extension`)

**Unit Tests (9 files, ~80 tests)**
- ✅ Wallet creation and encryption
- ✅ EIP-712 signature generation
- ✅ Payment flow orchestration
- ✅ Facilitator API calls
- ✅ Balance checking and caching
- ✅ History tracking (1000 record limit)
- ✅ Content script detection
- ✅ Bridge origin validation
- ✅ Message routing

**Integration Tests**
- ✅ Complete payment lifecycle
- ✅ SSRF protection
- ✅ Concurrent payment prevention
- ✅ Password strength enforcement

### 3. Agent CLI (`packages/agent`)

**Unit Tests (13 files, ~120 tests)**
- ✅ Wallet management
- ✅ Budget enforcement (BigInt arithmetic)
- ✅ Payment engine (3 modes)
- ✅ CLI commands
- ✅ HTTP 402 handling
- ✅ Signer and facilitator clients
- ✅ History tracking (JSONL)
- ✅ Network configuration

**Integration Tests**
- ✅ Fetch from demo site
- ✅ Budget limits respected
- ✅ History recording
- ✅ Error handling (exit codes)

### 4. A2A Server (`packages/agent/src/server`)

**Unit Tests (included in agent tests)**
- ✅ Agent card generation
- ✅ JSON-RPC 2.0 handling
- ✅ Receipt management (JSONL)
- ✅ Access control (timing-safe)
- ✅ Config resolution

**Integration Tests**
- ✅ Agent card discovery
- ✅ RPC endpoint authentication
- ✅ Receipt viewer with filters
- ✅ AP2 lifecycle (intent → settled)
- ✅ Security headers

### 5. Demo (`demo/`)

**Integration Tests Only**
- ✅ SDK initialization
- ✅ Payment signal emission
- ✅ Agent CLI fetching
- ✅ End-to-end flow

## Running Tests

### All Tests

```bash
# Unit + Integration (each suite once). Stops after the unit suites if one fails;
# `npm test` runs the same suites but continues past a failing workspace
npm run test:all

# Unit tests of packages/* only (sdk, extension, agent)
npm run test:unit

# Just integration tests
npm run test:integration
```

### By Component

```bash
# SDK unit tests
npm test --workspace=@kobaru/paperwall-sdk

# Extension unit tests
npm test --workspace=@paperwall/extension

# Agent unit tests
npm test --workspace=@kobaru/paperwall

# Integration tests
npm test --workspace=@paperwall/integration-tests
```

### Specific Test Files

Pass a file name filter. Integration commands must load `test/integration/vitest.config.ts` (one file at a time, timeouts, coverage paths), so run them through the npm script or from inside `test/integration` (the tests also resolve `.env.test` and the built `dist/` files relative to that directory). `npx vitest run test/integration/...` or `--root test/integration` from the repo root does not work:

```bash
# SDK ↔ Extension integration
npm run test:integration -- 01-sdk-extension

# End-to-end flow (equivalent form)
(cd test/integration && npx vitest run 05-end-to-end)

# Realistic user scenarios
npm run test:integration -- 06-realistic-user-flow
```

### Watch Mode

```bash
# Watch one package (each workspace has a test:watch script)
npm run test:watch --workspace=@kobaru/paperwall-sdk

# Watch integration tests
npm run test:watch --workspace=@paperwall/integration-tests

# Watch specific integration file
(cd test/integration && npx vitest 01-sdk-extension)
```

### Coverage

Vitest flags need a second `--` when they go through the root scripts, because the root scripts call `npm run` again:

```bash
# Unit coverage, one report per package (packages/*/coverage/)
npm run test:unit -- -- --coverage

# Integration tests coverage
npm run test:coverage --workspace=@paperwall/integration-tests

# View the integration HTML report
open test/integration/coverage/index.html
```

Integration coverage is low (a few percent) by design: most of the code under test runs in CLI subprocesses (`packages/agent/dist/cli.js`) or as the SDK's IIFE bundle inside JSDOM, which V8 coverage of the test process does not see. Only the modules the tests import from `packages/*/src` directly are measured.

## Integration Test Scenarios

### 01: SDK ↔ Extension
Tests SDK signal emission and extension detection via postMessage and meta tags.

**Key Tests:**
- Meta tag creation with base64-encoded config
- postMessage event firing
- Ping/pong extension detection
- Payment result handling
- Badge rendering
- Config validation

### 02: Agent CLI ↔ Demo
Tests agent CLI fetching content from demo website with budget enforcement.

**Key Tests:**
- Wallet creation
- Budget setting and enforcement
- Free content fetching
- Payment requirement detection
- History tracking
- Exit code handling (0, 1, 2, 3)

### 03: A2A Server
Tests A2A protocol server endpoints and authentication.

**Key Tests:**
- Agent card discovery (public endpoint)
- Health check
- Bearer token authentication
- JSON-RPC 2.0 message/send
- Receipt tracking and filtering
- Security headers (X-Frame-Options, CSP)
- Rejection of a missing or wrong key

### 04: Extension Payment Flow
Tests complete extension payment lifecycle with mocked Chrome APIs.

**Key Tests:**
- Wallet encryption/decryption
- Payment detection
- Origin validation
- Balance checking and caching (30s TTL)
- EIP-712 signing
- Facilitator /supported and /settle calls
- History recording (1000 limit)
- SSRF protection
- Concurrent payment prevention

### 05: End-to-End (Optional, requires credentials in .env.test or the environment)
Tests all 5 components working together with real testnet credentials.

**When to run:**
- Before shipping to production
- During integration test phase (not CI by default)
- When validating against real facilitator

**Prerequisites:**
- `PAPERWALL_PRIVATE_KEY` and `TEST_PAY_TO` in `.env.test` or the environment (testnet-only key)
- Testnet USDC funded in reader wallet (minimum $0.01)
- `npm run build` executed first

**Key Tests:**
- SDK → Extension → Facilitator flow
- Agent CLI fetches demo content
- A2A server processes requests
- Receipt creation for all payments
- Consistent facilitator usage
- Uniform payment format (EIP-3009)
- Budget enforcement across components
- Error handling consistency

**Automatic skip:**
Tests skip automatically if the credentials are missing from both `.env.test` and the environment, or are placeholders — no failures; Vitest reports the file's tests as skipped.

### 06: Realistic User Flow
Simulates actual user journeys from publisher integration to reader payment.

**Key Tests:**
- Publisher adds SDK script tag
- Reader visits paywalled page
- Extension detects and prompts
- Reader approves payment
- Content unlocked
- AI agent discovers A2A server
- AI agent fetches via RPC
- Receipt tracking
- Error scenarios (insufficient balance, budget exceeded, facilitator down)
- Security validation (address, price, network, URL, origin)

## Test Environment

### Prerequisites

```bash
# Install dependencies
npm install

# Build all packages
npm run build
```

### Environment Variables

#### For Unit & Mocked Integration Tests (always run)

No env vars needed — tests use mocks. Agent and integration tests run with a temporary home folder (`test/temp-home.ts`), so they never touch your `~/.paperwall/`.

#### For E2E Tests (Integration Test 05, optional)

E2E tests require real testnet credentials in `.env.test` at the project root. **This file is gitignored and should never be committed.**

**Setup:**

1. **Copy the template:**
   ```bash
   cp .env.test.example .env.test
   ```

2. **Edit `.env.test` with real testnet credentials:**
   ```bash
   # Reader/client wallet private key (signs payments)
   # ⚠️  TESTNET-ONLY key with small USDC balance on SKALE testnet
   PAPERWALL_PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80

   # Publisher wallet address (receives payments)
   TEST_PAY_TO=0x742d35Cc6634C0532925a3b844Bc9e7595f0bEb7

   # Facilitator URL (default: SKALE testnet gateway)
   TEST_FACILITATOR_URL=https://gateway.kobaru.io

   # CAIP-2 network identifier (default: SKALE testnet)
   TEST_NETWORK=eip155:324705682

   # Price in smallest units (USDC has 6 decimals)
   # 1 = 0.000001 USDC — run unlimited tests with minimal cost
   # Common values:
   #   1      = 0.000001 USDC (unlimited free tests)
   #  10000   = 0.01 USDC (1 penny per test)
   # 100000   = 0.1 USDC (10 cents per test)
   TEST_PRICE=1

   # A2A server access key for test authentication
   TEST_ACCESS_KEY=your-test-key-here
   ```

3. **Fund the reader wallet with testnet USDC:**
   - Get the address derived from `PAPERWALL_PRIVATE_KEY` (tests will print it)
   - Get testnet ETH from a SKALE testnet faucet
   - Bridge USDC to that address (via SKALE Bridge or faucet)
   - Minimum: $0.01 USDC (costs almost nothing on SKALE, gas fee is ~$0)

4. **Run E2E tests:**
   ```bash
   npm run test:integration
   ```
   - Tests will skip automatically if the credentials are missing from both `.env.test` and the environment, or have placeholder values
   - No real USDC is spent unless tests actually trigger payments

**Environment Variable Reference:**

| Variable | Purpose | Example |
|----------|---------|---------|
| `PAPERWALL_PRIVATE_KEY` | Reader's private key (signs payments) | `0xac09...` |
| `TEST_PAY_TO` | Publisher's wallet address (receives USDC) | `0x742d...` |
| `TEST_FACILITATOR_URL` | x402 facilitator service URL | `https://gateway.kobaru.io` |
| `TEST_NETWORK` | Blockchain network (CAIP-2 format) | `eip155:324705682` |
| `TEST_PRICE` | Price in smallest units (6 decimals) | `1` = 0.000001 USDC |
| `TEST_ACCESS_KEY` | Bearer token for A2A server auth | `test-key-xyz` |

**How it works:**
- `.env.test` is loaded at test import time by `test/integration/setup.ts` (zero dependencies, plain fs + string parsing)
- Explicit env vars always take precedence (can override `.env.test` with `export PAPERWALL_PRIVATE_KEY=...`)
- Tests skip gracefully if credentials are missing/invalid — no failure, just skip

**Cost example:**
- At `TEST_PRICE=1` (0.000001 USDC per test):
  - 1 test run = ~0.000001 USDC
  - 1,000 test runs = ~0.001 USDC
  - 1,000,000 test runs = ~$1 USDC
  - SKALE testnet gas = $0 (always)

### Mock vs Real Services

| Component | Integration Tests | Mocking Strategy |
|-----------|-------------------|------------------|
| SDK | Real JSDOM, real bundle | No mocks |
| Extension | Mock Chrome APIs | Full Chrome API mocks |
| Agent CLI | Real file I/O, real crypto | Mock blockchain RPC |
| A2A Server | Real Express server | Mock wallet operations |
| Facilitator | Real HTTP (05 only, with credentials in `.env.test` or the environment) | 05 skipped without credentials (`.env.test` or environment) |
| Demo | Real HTTP server | Node server (`node demo/server.js`) |

## Running the full suite

There is no CI workflow in this repository (`.github/` only holds the Dependabot config), so run the checks locally before opening a pull request. Use Node.js 22 (22.22.2+) or 24 (24.15+), which the dev toolchain (jsdom 31, tsup 9, Vitest 5) requires; Node 25 and newer are not supported:

```bash
npm ci
npm run build          # integration tests use the built packages
npm run lint           # tsc --noEmit for sdk, extension, agent
npm test               # unit tests of every workspace, then the integration tests
```

`npm test` runs each workspace's `test` script, and `test/integration` is one of the workspaces, so it includes the integration suite. Without extra setup, some integration tests do not exercise live services:

- `05-end-to-end.test.ts` is skipped (`describe.skipIf(!hasE2ECredentials())`) unless `.env.test` at the repo root or the environment provides testnet credentials (see `.env.test.example`). Use a testnet-only key: `PAPERWALL_PRIVATE_KEY` is also the agent's real key variable, so a funded key exported in your shell would be used by test 05. With them, it starts a demo server and an A2A server and settles through the facilitator at `TEST_FACILITATOR_URL`.
- `03-a2a-server.test.ts` starts its own A2A and demo servers and makes no payment.
- `04-extension-payment-flow.test.ts` mocks `fetch`, so it never contacts the facilitator.

## Coverage Goals

| Layer | Target | Current |
|-------|--------|---------|
| Unit Tests | 80%+ | Run `npm run test:unit -- -- --coverage` |
| Integration Tests | 90% critical paths | Run `npm run test:coverage --workspace=@paperwall/integration-tests` |
| E2E Tests | 100% happy paths | Run `npm run test:integration -- 05-end-to-end` (needs credentials in `.env.test` or the environment) |

## Adding New Tests

### Unit Test

```typescript
// packages/sdk/__tests__/new-feature.test.ts
import { describe, it, expect } from 'vitest';
import { newFeature } from '../src/new-feature';

describe('newFeature', () => {
  it('does something', () => {
    const result = newFeature('input');
    expect(result).toBe('expected');
  });
});
```

### Integration Test

```typescript
// test/integration/07-new-integration.test.ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setupTestEnvironment } from './setup';

describe('New Integration', () => {
  let env;

  beforeAll(async () => {
    env = await setupTestEnvironment();
  });

  afterAll(async () => {
    await env.cleanup();
  });

  it('tests component interaction', async () => {
    // Your test here
  });
});
```

## Troubleshooting

### Tests timing out

Increase timeout in `vitest.config.ts`:

```typescript
testTimeout: 60000, // 60 seconds
```

### Port conflicts

The demo server takes the first free port from 8080 and the A2A server a free port chosen by the system, so servers you have running do not get in the way.

### Build errors

Ensure packages are built:

```bash
npm run build --workspaces
```

### Chrome API mocks missing

Add to test file:

```typescript
beforeEach(() => {
  (global as any).chrome = {
    storage: { local: {}, session: {} },
    runtime: { sendMessage: vi.fn() },
    // ...
  };
});
```

## Performance

- **Unit tests**: ~5-10 seconds (300+ tests)
- **Integration tests**: ~30-60 seconds (60+ tests)
- **E2E tests**: ~10-20 seconds (6 tests)
- **Total**: ~1-2 minutes for full suite

Integration test files run one at a time (`fileParallelism: false` in `test/integration/vitest.config.ts`). The demo server takes the first free port from 8080, and two files looking for it together could pick the same one. Vitest picks the file order itself (slowest and previously failed files first), not by the numeric prefix, so each file must set up its own state.

## Resources

- [Vitest Documentation](https://vitest.dev/)
- [JSDOM Documentation](https://github.com/jsdom/jsdom)
- [Testing Best Practices](https://testingjavascript.com/)
- [Integration Test Patterns](https://martinfowler.com/articles/integration-contract-test.html)
