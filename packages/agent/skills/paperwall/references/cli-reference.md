# Paperwall Agent CLI Reference

Complete command reference for `paperwall`.

## fetch

Fetches a URL and automatically handles x402 payment if required.

```bash
paperwall fetch <url> [options]
```

### Arguments

| Argument | Required | Description |
|----------|----------|-------------|
| `<url>` | Yes | The URL to fetch. Must be an absolute `http://` or `https://` URL, otherwise `invalid_url` (exit 1, no request made). |

### Options

| Flag | Default | Description |
|------|---------|-------------|
| `--max-price <amount>` | - | Maximum USDC to pay (e.g., "0.05" for 5 cents). Required if no budget is configured. Same [amount format](#amount-format) as `budget set`; a malformed value fails with `invalid_max_price` (exit 1, no request made). An empty value means no cap. |
| `--no-optimistic` | - | Disable optimistic settlement. By default, the agent returns content immediately after signing, while settlement continues in the background. Use this flag to wait for on-chain confirmation before returning. Overrides `PAPERWALL_OPTIMISTIC`. |
| `--timeout <ms>` | 30000 | Request timeout in milliseconds. Must be a positive integer no larger than 2147483647, otherwise `invalid_args` (exit 1). |

Optimistic settlement precedence: `--no-optimistic` flag > `PAPERWALL_OPTIMISTIC` env (`"false"` or `"0"`, case-insensitive, disables it) > enabled by default.

### Payment Detection Priority

1. **HTTP 402** -- handled by `@x402/fetch` library
2. **HTTP 200 + `<meta>` `mode="client"`** -- agent calls facilitator directly
3. **HTTP 200 + `<meta>` `mode="server"`** -- agent signs and POSTs to publisher
4. **HTTP 200 + no meta** -- returns content as-is (no payment needed)

### Success Response

```json
{
  "ok": true,
  "url": "https://example.com/premium-article",
  "statusCode": 200,
  "contentType": "text/html",
  "content": "<html>...full article content...</html>",
  "payment": {
    "mode": "client",
    "amount": "50000",
    "amountFormatted": "0.05",
    "asset": "USDC",
    "network": "eip155:324705682",
    "txHash": "0xabc123...",
    "payTo": "0x1234...publisher",
    "payer": "0x5678...your-wallet",
    "status": "confirmed"
  }
}
```

If no payment was required, `payment` will be `null`.

### Error Response

```json
{
  "ok": false,
  "error": "budget_exceeded",
  "message": "Payment of 0.50 USDC exceeds daily limit of 5.00 USDC (spent: 4.80)"
}
```

### Error Codes

| Code | Exit | Meaning |
|------|------|---------|
| `budget_exceeded` | 2 | A per-request, daily or total limit would be exceeded. Do not retry. |
| `max_price_exceeded` | 2 | Price is above `--max-price`. Do not retry with the same cap. |
| `no_budget` | 2 | No budget configured and no `--max-price`. |
| `invalid_budget` | 2 | `~/.paperwall/budget.json` is unreadable or holds a malformed limit (`invalidKeys` names it). All payments are refused until it is fixed: replace a malformed limit with `budget set`; if `invalidKeys` is `["budget.json"]`, the file must be repaired or deleted. Do not retry. |
| `unsupported_network` | 2 | The site does not accept the required network or, with `--no-fallback`, the preferred family. Do not retry; ask the user whether to change the setting. |
| `invalid_network_preference` | 2 | `~/.paperwall/network.json` is unreadable or invalid. All payments are refused. Do not retry; ask the user to run `network prefer` or `network reset`. |
| `invalid_url` | 1 | URL is not absolute `http(s)`. Fix the input; retrying unchanged will not help. |
| `invalid_max_price` | 1 | `--max-price` is not a valid amount. Fix the input. |
| `invalid_args` | 1 | Invalid flag value (e.g. `--timeout`). Fix the input. |
| `payment_not_accepted` | 1 | The facilitator refused the payment and reported that nothing was charged. Do not retry automatically; only a temporary refusal may pass later. The reason, supplied by the facilitator, is in stderr. |
| `settle_failed`, `payment_error` | 1 | The payment may have gone through. Do not retry: check the wallet's balance or transactions before paying again. |
| `no_viable_network` | 1 | No offered network can be used, or the publisher has no wallet there. Retrying does not help. |
| `no_balance` | 1 | Not enough USDC on the networks that can be used. Add funds before retrying. |
| `no_wallet` | 3 | Run `paperwall wallet create` first. |

---

## wallet

Manage the encrypted wallet stored at `~/.paperwall/wallet.json`.

### wallet create

Create a new wallet (one-time setup). Uses machine-bound encryption -- the wallet auto-decrypts on the same machine but is useless if copied elsewhere.

```bash
paperwall wallet create
```

### wallet import

Import an existing private key. The key is encrypted with machine-bound encryption and stored in `wallet.json` -- the original plaintext key is not kept.

**Warning:** Never import your main wallet. Always use a dedicated wallet funded with only the amount you intend to spend on micropayments.

```bash
paperwall wallet import --key 0x<private-key-hex>
```

| Flag | Required | Description |
|------|----------|-------------|
| `--key <hex>` | Yes | Private key as 0x-prefixed hex (64 hex chars) |
| `--network <caip2>` | No | Network recorded with the wallet (default: `eip155:324705682`). Does not choose where payments go |

### wallet balance

Check USDC balance on all supported networks. Add `--network <caip2>` to check only one.

```bash
paperwall wallet balance --json
```

Response, with one entry per network:
```json
{
  "ok": true,
  "address": "0x1234...abcd",
  "networks": [
    {
      "networkId": "eip155:8453",
      "name": "Base Mainnet",
      "balanceFormatted": "1.50",
      "balance": "1500000",
      "testnet": false
    }
  ]
}
```

A network that did not answer has `"error": "unavailable"` and no `balance` or `balanceFormatted`: its balance is unknown, not zero. If no network answers, the response is `balance_error` (exit 1).

The list includes networks that payments cannot use because of `network prefer --no-fallback` or `PAPERWALL_NETWORK`. See `order` in `network status`.

### wallet address

Get the wallet's Ethereum address.

```bash
paperwall wallet address
```

Response:
```json
{
  "ok": true,
  "address": "0x1234...abcd"
}
```

---

## budget

Manage spending limits. Budget limits are **hard gates** -- payments exceeding limits fail with exit code 2.

### budget set

```bash
paperwall budget set [options]
```

| Flag | Description |
|------|-------------|
| `--per-request <amount>` | Maximum USDC per single request |
| `--daily <amount>` | Maximum USDC per day |
| `--total <amount>` | Maximum USDC total spend |

Example:
```bash
paperwall budget set --per-request 0.10 --daily 5.00 --total 50.00
```

#### Amount format

Plain decimal with at most 6 decimal places: `0`, `0.05`, `5`, `50.00`. Rejected with `invalid_args` (exit 1, nothing written): signs (`-1`, `+1`), exponents (`1e2`), hex (`0x10`), `.5`, `5.`, more than 6 decimals (`0.0000001`), padded values (`" 5"`), empty strings, `Infinity`. `0` is valid and blocks every paid request for that scope.

If `budget.json` already contains a malformed limit, `budget set` fails with `invalid_budget` (exit 2) unless the same command replaces that limit. If the file cannot be parsed or is not a JSON object (`invalidKeys: ["budget.json"]`), `budget set` fails the same way and leaves it untouched: repair or delete the file first.

### budget status

```bash
paperwall budget status
```

Response:
```json
{
  "ok": true,
  "budget": {
    "perRequestMax": "0.10",
    "dailyMax": "5.00",
    "totalMax": "50.00"
  },
  "spent": {
    "today": "0.25",
    "total": "1.50",
    "transactionCount": 15
  },
  "remaining": {
    "daily": "4.75",
    "total": "48.50"
  }
}
```

If a stored limit is malformed, or `budget.json` cannot be parsed or is not a JSON object (`invalidKeys: ["budget.json"]`), the response is `{"ok": false, "error": "invalid_budget", "invalidKeys": [...], ...}` with exit code 2 instead.

Budget arithmetic uses BigInt internally for precision.

---

## network

Choose which network family payments try first. Optional: without a preference, the choice is automatic. The preference is read for every payment, so a running MCP or A2A server follows a change at once.

Change the preference only when the user asks.

If `PAPERWALL_NETWORK` is not a supported network, `prefer`, `status` and `reset` fail with `unsupported_network` (exit 2) and change nothing.

### network prefer

```bash
paperwall network prefer <skale|base> [--no-fallback]
```

| Flag | Description |
|------|-------------|
| `--no-fallback` | Use only the preferred family. Without it, the other family is used when the site does not accept the preferred one, or when it does not have enough balance. |

With `--no-fallback`, a site that accepts a test network of the other family and a real one of the preferred family is paid with real USDC.

Each call replaces the stored preference, so `network prefer base` turns the fallback back on.

### network status

```bash
paperwall network status
```

Response, the same for `prefer` and `reset`:
```json
{
  "ok": true,
  "preferred": ["base"],
  "fallback": true,
  "required": null,
  "order": ["eip155:84532", "eip155:324705682", "eip155:8453", "eip155:1187947933"]
}
```

Without a preference, `preferred` is `[]` and `fallback` is `true`. With `PAPERWALL_NETWORK` set, `required` has it, `order` has only it, and the preference is ignored.

If `network.json` is invalid, the response is `invalid_network_preference` (exit 2). With `PAPERWALL_NETWORK` set, it is the normal response plus a `warning` field.

### network reset

```bash
paperwall network reset
```

Removes the preference.

### Network order

| Preference | Order |
|------------|-------|
| none, `skale` | SKALE Testnet, Base Sepolia, SKALE Mainnet, Base Mainnet |
| `base` | Base Sepolia, SKALE Testnet, Base Mainnet, SKALE Mainnet |

With `--no-fallback`, the other family is left out. The first network that the site accepts and that has enough balance is used. A balance that cannot be read is not treated as empty: when no network that answered can pay, the first one that did not answer is used.

---

## history

View payment history.

```bash
paperwall history [--last <count>]
```

| Flag | Default | Description |
|------|---------|-------------|
| `--last <count>` | 20 | Number of recent payments to show. Must be a non-negative integer, otherwise `invalid_args` (exit 1). |

Response:
```json
{
  "ok": true,
  "payments": [
    {
      "ts": "2026-02-11T10:30:00.000Z",
      "url": "https://example.com/article",
      "amount": "10000",
      "amountFormatted": "0.01",
      "asset": "USDC",
      "network": "eip155:324705682",
      "txHash": "0xdef456...",
      "mode": "client"
    }
  ],
  "total": {
    "count": 1,
    "amount": "10000",
    "amountFormatted": "0.01"
  }
}
```

Entries can also have `status` (`confirmed` or `failed`) and `error`. A `failed` entry has an empty `txHash`: the payment was signed but not confirmed. It counts as spent, because the site can still collect it.

---

## serve

Start an A2A (Agent-to-Agent) protocol server.

```bash
paperwall serve [options]
```

### Options

| Flag | Env Var | Default | Description |
|------|---------|---------|-------------|
| `-p, --port <number>` | `PAPERWALL_PORT` | 4000 | Listening port |
| `-H, --host <string>` | `PAPERWALL_HOST` | 0.0.0.0 | Listening interface |
| `-n, --network <caip2>` | `PAPERWALL_NETWORK` | automatic | Pay only on this network |

### Config Resolution

Precedence: CLI flag > env var > `~/.paperwall/server.json` > default.

### Access Control

Set `PAPERWALL_ACCESS_KEYS` env var (comma-separated):

```bash
PAPERWALL_ACCESS_KEYS=key1,key2 paperwall serve
```

Uses HMAC-based timing-safe comparison for token validation.

### Endpoints

| Path | Auth | Description |
|------|------|-------------|
| `/.well-known/agent-card.json` | Public | A2A agent discovery (protocol v0.3.0) |
| `/rpc` | Bearer token | A2A JSON-RPC 2.0 endpoint |
| `/receipts` | Bearer token | HTML receipt viewer with filtering |
| `/health` | Public | Health check (`{"status":"ok"}`) |

### Example: Discover and Call

```bash
# Discover agent
curl http://localhost:4000/.well-known/agent-card.json

# Send authenticated RPC request
curl -X POST http://localhost:4000/rpc \
  -H "Authorization: Bearer key1" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "message/send",
    "params": {
      "message": {
        "kind": "message",
        "messageId": "msg-1",
        "role": "user",
        "parts": [{
          "kind": "data",
          "data": {
            "url": "https://example.com/article",
            "maxPrice": "0.10"
          }
        }]
      }
    }
  }'
```

### Receipt Viewer

Filter receipts via query params:
- `?stage=settled` -- filter by AP2 stage (intent, settled, declined)
- `?from=2026-01-01` -- filter from date
- `?to=2026-02-01` -- filter to date

Security headers: `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, strict CSP.

---

## demo

Run an AP2 lifecycle demo against a running A2A server.

```bash
paperwall demo --server <url> [options]
```

### Options

| Flag | Description |
|------|-------------|
| `-s, --server <url>` | Paperwall server URL (required) |
| `-a, --articles <urls...>` | Article URLs to fetch |
| `-k, --agent-key <key>` | Agent authentication key (Bearer token) |
| `-v, --verbose` | Show content preview on stderr and include plain-text content in JSON output |

### Output

- **stderr**: Human-readable progress with AP2 stage tree showing intent (requested amount), authorization context (daily spent/limit), settlement (amount + tx hash), and receipt stage. With `--verbose`, each settled step also shows payer/payee addresses, block explorer URL, and a 200-character plain-text content preview. Summary includes total USDC spent and explorer links.
- **stdout**: JSON audit trail with summary (`totalUsdcSpent`, `explorerLinks` as full URLs) and per-request results. Each result includes `authorization` (limits, spent amounts), `decline` (reason, limit, value), and `verification` (explorer URL) fields -- all null when not applicable. With `--verbose`, each result also includes `content` (plain text, HTML stripped) and `contentType` fields.

---

## Exit Codes

| Code | Meaning | Recommended Action |
|------|---------|-------------------|
| 0 | Success | Parse stdout JSON, use `content` field |
| 1 | Operational error | Check `message` in JSON response. Network failure, insufficient balance, etc. Invalid input (`invalid_args`, `invalid_url`, `invalid_max_price`) must be fixed before retrying. |
| 2 | Payment declined | **Do NOT retry.** Content exceeds budget or max-price, no budget, `invalid_budget` (malformed `budget.json`), `unsupported_network`, or `invalid_network_preference` (invalid `network.json`). Skip URL, ask user to fix the budget or the network setting, or find free alternatives. |
| 3 | No wallet configured | Run `paperwall wallet create` first |

---

## Environment Variables

| Variable | Description |
|----------|-------------|
| `PAPERWALL_PRIVATE_KEY` | Private key as 0x-prefixed hex (for automation/CI, bypasses wallet file) |
| `PAPERWALL_PORT` | A2A server port (default: 4000) |
| `PAPERWALL_HOST` | A2A server bind address (default: 0.0.0.0) |
| `PAPERWALL_NETWORK` | Pay only on this network (CAIP-2). Unset or empty: chosen for each payment, in the [network order](#network-order). `--network` wins |
| `PAPERWALL_ACCESS_KEYS` | Comma-separated Bearer tokens for A2A server authentication |
| `PAPERWALL_OPTIMISTIC` | Set to `"false"` or `"0"` (case-insensitive) to disable optimistic settlement for `fetch`, the MCP server and the A2A server. Any other value, or unset, keeps it enabled. `--no-optimistic` always wins. |

---

## File Storage

All data stored at `~/.paperwall/` with `0o600` permissions:

| File | Description |
|------|-------------|
| `wallet.json` | Machine-bound encrypted wallet (PBKDF2 600k iterations + AES-256-GCM, keyed to hostname+uid) |
| `history.jsonl` | Payment history (append-only) |
| `budget.json` | Budget configuration and spend tracking |
| `network.json` | Preferred network. Missing when there is no preference |
| `reservations/` | Payments in progress, counted towards the budget |
| `receipts.jsonl` | AP2 receipt lifecycle (intent, settled, declined) |
| `server.json` | Server configuration defaults |

---

## Supported networks

| Network | CAIP-2 ID | USDC contract |
|---------|-----------|---------------|
| SKALE Testnet (default) | `eip155:324705682` | `0x2e08028E3C4c2356572E096d8EF835cD5C6030bD` |
| Base Sepolia | `eip155:84532` | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` |
| SKALE Mainnet | `eip155:1187947933` | `0x85889c8c714505E0c94b30fcfcF64fE3Ac8FCb20` |
| Base Mainnet | `eip155:8453` | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` |

USDC has 6 decimals on all of them. The facilitator pays the network fee.

---

## Docker

```bash
# Build
docker build -f packages/agent/Dockerfile -t paperwall .

# Run server
docker run -p 4000:4000 \
  -e PAPERWALL_PRIVATE_KEY=0x... \
  -e PAPERWALL_ACCESS_KEYS=key1,key2 \
  paperwall serve
```

Multi-stage build with `node:24-slim`. Data stored at `/app/.paperwall/` inside the container (mount a volume to persist receipts).

---

## Example: Agent Workflow (Python)

```python
import subprocess
import json

# 1. Check budget first
result = subprocess.run(
    ["paperwall", "budget", "status"],
    capture_output=True, text=True
)
status = json.loads(result.stdout)

if float(status["remaining"]["daily"]) < 0.10:
    print("Insufficient budget remaining")
    exit(0)

# 2. Fetch paywalled content
result = subprocess.run(
    ["paperwall", "fetch", "https://example.com/article", "--max-price", "0.05"],
    capture_output=True, text=True
)

if result.returncode == 2:
    print("Content too expensive, skipping")
    exit(0)

response = json.loads(result.stdout)
if response["ok"]:
    content = response["content"]
    # Process the content...
```

## Example: Agent Workflow (TypeScript)

```typescript
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

async function fetchPaywalledContent(url: string, maxPrice: string) {
  try {
    const { stdout } = await execAsync(
      `paperwall fetch "${url}" --max-price ${maxPrice}`
    );
    const result = JSON.parse(stdout);
    if (result.ok) {
      if (result.payment) {
        console.error(`Paid ${result.payment.amountFormatted} USDC`);
      }
      return result.content;
    } else {
      throw new Error(result.message);
    }
  } catch (error: any) {
    if (error.code === 2) {
      console.error('Content too expensive, skipping');
      return null;
    }
    throw error;
  }
}
```

---

## Troubleshooting

| Error | Exit Code | Solution |
|-------|-----------|----------|
| "No wallet configured" | 3 | Run `wallet create` |
| "Budget exceeded" | 2 | Increase limits with `budget set` or use higher `--max-price` |
| "Insufficient balance" | 1 | Fund wallet with USDC on a network the publisher accepts. With `--no-fallback`, only the preferred family counts |
| "Failed to start server" | 1 | Check port availability, wallet exists, and env vars |
| 401 on `/rpc` or `/receipts` | - | Add `Authorization: Bearer <key>` header matching `PAPERWALL_ACCESS_KEYS` |
| Network errors | 1 | Check internet connection and the network's RPC availability |

## Architecture

```
src/
├── cli.ts                       # Commander.js CLI entry point
├── payment-engine.ts            # Core x402 payment logic (fetchWithPayment)
├── wallet.ts                    # Encrypted wallet management
├── budget.ts                    # Budget enforcement (BigInt arithmetic)
├── history.ts                   # Payment history tracking
├── server/
│   ├── index.ts                 # Express server + A2A protocol
│   ├── executor.ts              # AgentExecutor (A2A SDK interface)
│   ├── request-orchestrator.ts  # fetchWithPayment + AP2 receipts
│   ├── receipt-manager.ts       # JSONL storage, explorer URLs
│   ├── receipt-viewer.ts        # HTML receipt dashboard
│   ├── access-gate.ts           # Bearer token auth (HMAC timing-safe)
│   ├── agent-card.ts            # A2A Agent Card (protocol v0.3.0)
│   ├── config.ts                # Config resolution (CLI > env > file)
│   ├── demo-client.ts           # AP2 lifecycle demo runner
│   └── types.ts                 # Receipt, ServerConfig interfaces
└── ...
```
