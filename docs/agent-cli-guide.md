# Agent CLI guide

The Paperwall Agent CLI is a command-line tool that lets AI agents (and humans) pay for access to paywalled web content using cryptocurrency micropayments. It works headlessly -- no browser required.

> **New here?** Read [How Paperwall works](how-it-works.md) for a plain-language overview.
> **Setting up MCP?** See the [MCP server guide](mcp-server-guide.md) for Claude Code, Cursor, Windsurf, Codex, OpenCode, Claude Desktop.
> **Setting up a skill?** See the [AI agent setup guide](ai-agent-setup.md) for Gemini CLI and skill-based integration.
> **Running an A2A server?** See the [A2A server guide](a2a-server-guide.md) for the Agent-to-Agent protocol server.

---

## Table of Contents

- [Prerequisites](#prerequisites)
- [Installation](#installation)
  - [With npx](#with-npx-recommended-zero-install)
  - [Global install](#global-install)
  - [Full guided setup](#full-guided-setup)
  - [From source](#from-source)
  - [With Docker](#with-docker)
- [Quick start](#quick-start)
- [Wallet commands](#wallet-commands)
  - [Create a wallet](#create-a-wallet)
  - [Import an existing key](#import-an-existing-key)
  - [Wallet info](#wallet-info)
  - [Migrate storage backend](#migrate-storage-backend)
  - [Check balance](#check-balance)
  - [Show address](#show-address)
- [Budget commands](#budget-commands)
  - [Set budget limits](#set-budget-limits)
  - [Check budget status](#check-budget-status)
  - [How budget checks work](#how-budget-checks-work)
- [Network commands](#network-commands)
  - [Prefer a network](#prefer-a-network)
  - [Check the network status](#check-the-network-status)
  - [Go back to automatic](#go-back-to-automatic)
  - [How the network is chosen](#how-the-network-is-chosen)
- [Fetch command](#fetch-command)
  - [Successful fetch with payment](#successful-fetch-with-payment)
  - [Successful fetch without payment](#successful-fetch-without-payment)
  - [Payment declined](#payment-declined)
  - [Payment detection](#payment-detection)
- [History command](#history-command)
- [Output format](#output-format)
- [Exit codes](#exit-codes)
- [Environment variables](#environment-variables)
  - [Key resolution priority](#key-resolution-priority)
- [Supported networks](#supported-networks)
- [Data storage](#data-storage)
- [Troubleshooting](#troubleshooting)
- [Security notes](#security-notes)

---

## Prerequisites

- **Node.js 22.13+ or 23.5+** (Node 20 and earlier, and 23.0-23.4, are not supported) -- check with `node --version`. Building the monorepo from source needs Node.js 22 (22.22.2+) or 24 (24.15+); see the [developer guide](developer-guide.md#prerequisites)
- **A terminal** -- any OS (Windows, Mac, Linux)

---

## Installation

### Global install

```bash
npm install -g @kobaru/paperwall   # permission denied? use: sudo npm install -g @kobaru/paperwall
paperwall --help
```

### Full guided setup

After installing, run the interactive setup wizard to configure your wallet, budget, and AI client integration:

```bash
paperwall setup
```

### From source

```bash
git clone https://github.com/kobaru/paperwall.git
cd paperwall
npm install
npm run build
```

After building, the CLI is at `packages/agent/dist/cli.js`. You can run it directly:

```bash
node packages/agent/dist/cli.js --help
```

Or link it globally for convenience:

```bash
npm link --workspace=@kobaru/paperwall
paperwall --help
```

### With Docker

```bash
docker build -f packages/agent/Dockerfile -t paperwall .
docker run paperwall --help
```

See the [A2A server guide](a2a-server-guide.md#docker-deployment) for full Docker production setup including volumes and access control.

---

## Quick start

Set up your wallet, configure a budget, and fetch your first article in under a minute:

```bash
# 1. Create a wallet (setup wizard prompts for storage backend)
paperwall wallet create

# 2. Fund your wallet with USDC on a testnet (SKALE Testnet or Base Sepolia)
#    (copy your address from the output above, then use a faucet or transfer)

# 3. Check your balance
paperwall wallet balance

# 4. Set spending limits
paperwall budget set --per-request 0.10 --daily 5.00 --total 50.00

# 5. Fetch a paywalled article
paperwall fetch https://example.com/article --max-price 0.05
```

---

## Wallet commands

The agent supports two storage backends for private keys:

| Backend | Where key lives | Protection | Best for |
|---------|----------------|------------|----------|
| **Encrypted file** (default) | `~/.paperwall/wallet.json` (0o600) | PBKDF2 + AES-256-GCM | All platforms |
| **OS keychain** | macOS Keychain, GNOME Keyring, Windows Credential Manager | OS-level access control | Desktop machines with native keychain |

When using the encrypted file backend, three encryption modes are supported:

| Mode | When to use | How it works | Key derivation |
|------|-------------|-------------|-----------------|
| **Password** | MCP CLI (interactive) | User enters password on each session. Password is masked via @inquirer/password. Session caching minimizes re-prompts during a CLI session. | Password + 32-byte random salt via PBKDF2 |
| **Environment-injected** | A2A server (containers, K8s) | Encryption key read from `PAPERWALL_WALLET_KEY` environment variable. Enables deterministic key derivation across pod instances without re-entering passwords. | Base64-encoded 32-byte key from env var |
| **Machine-bound** | Backward compatibility (legacy) | No password needed. Wallet auto-decrypts on the same machine for the same user. Breaks when pod restarts (machine identity changes). | Hostname + user ID + fixed salt via PBKDF2 |

The wallet metadata includes `encryptionMode` field. If missing (legacy wallets), the agent auto-detects as `machine-bound`.

### Create a wallet

```bash
paperwall wallet create [--network <caip2>] [--mode <mode>] [--keychain] [--force]
```

Generates a fresh private key dedicated to micropayments. The key is encrypted with the selected mode and stored locally, or stored in the OS keychain.

**Options:**
- `--network <caip2>` -- Network recorded with the wallet, in CAIP-2 format (default: `eip155:324705682`, SKALE Testnet). It does not choose [where payments go](#how-the-network-is-chosen)
- `--mode <mode>` -- Encryption mode: `machine-bound` (default), `password`, or `env-injected`. Cannot be combined with `--keychain`.
- `--keychain` -- Store the private key in the OS keychain instead of an encrypted file. Cannot be combined with `--mode`.
- `--force` -- Overwrite an existing wallet (without this flag, the command refuses to overwrite)

**Examples:**

```bash
# Machine-bound (default, no password needed)
paperwall wallet create

# Store in OS keychain (macOS Keychain, GNOME Keyring, Windows Credential Manager)
paperwall wallet create --keychain

# Password mode (interactive, prompted on first use)
paperwall wallet create --mode password

# Environment-injected (for container deployments)
paperwall wallet create --mode env-injected
```

**Output:**
```json
{
  "ok": true,
  "address": "0xAbCd...1234",
  "network": "eip155:324705682",
  "encryptionMode": "password",
  "storagePath": "/home/you/.paperwall/wallet.json"
}
```

Save your address -- you need it to fund the wallet.

### Import an existing key

```bash
paperwall wallet import --key <hex> [--network <caip2>] [--mode <mode>] [--keychain] [--force]
```

Imports an existing private key and encrypts it with the selected mode, or stores it in the OS keychain. The plaintext key is not stored -- only the encrypted form (or keychain entry) is persisted.

**Warning:** Never import your main wallet. This agent makes automated payments on your behalf -- AI assistants can trigger transactions without manual approval. Always use a dedicated wallet funded with only the amount you intend to spend on micropayments.

**Options:**
- `--key <hex>` -- Private key as hex (with or without `0x` prefix, 64 hex characters). Required.
- `--network <caip2>` -- Network recorded with the wallet (default: `eip155:324705682`). It does not choose [where payments go](#how-the-network-is-chosen)
- `--mode <mode>` -- Encryption mode: `machine-bound` (default), `password`, or `env-injected`. Cannot be combined with `--keychain`.
- `--keychain` -- Store the private key in the OS keychain. Cannot be combined with `--mode`.
- `--force` -- Overwrite an existing wallet

**Examples:**

```bash
# Import with machine-bound encryption
paperwall wallet import --key 0x1234...abcd

# Import into OS keychain
paperwall wallet import --key 0x1234...abcd --keychain

# Import with password encryption (interactive)
paperwall wallet import --key 0x1234...abcd --mode password

# Import with environment-injected encryption
paperwall wallet import --key 0x1234...abcd --mode env-injected
```

**Output:** Same format as `wallet create` with `encryptionMode` and `keyStorage` fields.

### Check balance

```bash
paperwall wallet balance [--network <caip2>] [--json]
```

Queries the blockchain for your current USDC balance.

**Options:**
- `--network <caip2>` -- Query a specific network (default: all supported networks)
- `--json` -- Machine-readable JSON output (default is human-friendly text)

**Default output (human-friendly):**
```
  Wallet: 0xAbCd...1234

  Network              Balance
  ──────────────────────────────────────
  SKALE Testnet        $1.00  [TEST]
  Base Sepolia         $0.00  [TEST]
  SKALE Mainnet        $0.00
  Base Mainnet         $2.50
  ──────────────────────────────────────
  Total                $3.50
```

**JSON output (`--json` flag), with one entry per network:**
```json
{
  "ok": true,
  "address": "0xAbCd...1234",
  "networks": [
    {
      "networkId": "eip155:8453",
      "name": "Base Mainnet",
      "balanceFormatted": "2.50",
      "balance": "2500000",
      "testnet": false
    }
  ]
}
```

A network that does not answer shows `unavailable` instead of an amount, and the total says that it is incomplete. In JSON, its entry has `error` and no balance:

```json
{ "networkId": "eip155:8453", "name": "Base Mainnet", "testnet": false, "error": "unavailable" }
```

If no network answers, the command fails with `balance_error` (exit code 1).

All supported networks are listed, including the ones that payments cannot use because of a [network preference](#network-commands) or `PAPERWALL_NETWORK`.

### Show address

```bash
paperwall wallet address
```

Prints your wallet's public address.

**Output:**
```json
{
  "ok": true,
  "address": "0xAbCd...1234"
}
```

### Wallet info

```bash
paperwall wallet info
```

Shows the current wallet's storage backend and encryption mode.

**Output:**
```json
{
  "ok": true,
  "address": "0xAbCd...1234",
  "keyStorage": "file",
  "encryptionMode": "password"
}
```

The `keyStorage` field is `"file"` (encrypted file) or `"keychain"` (OS keychain). When `keyStorage` is `"keychain"`, the `encryptionMode` is `"none"` (the OS keychain provides its own protection).

### Migrate storage backend

```bash
paperwall wallet migrate to-keychain [--mode <mode>]
paperwall wallet migrate to-file [--mode <mode>]
```

Moves the private key between storage backends. Migration is atomic: the key is written to the new backend, verified, then removed from the old backend. If any step fails, the original is preserved.

**`to-keychain`** -- Moves the key from the encrypted file to the OS keychain. Requires a password if the current encryption mode is `password`.

**`to-file`** -- Moves the key from the OS keychain to an encrypted file.
- `--mode <mode>` -- Encryption mode for the new file: `machine-bound` (default), `password`, or `env-injected`.

**Examples:**

```bash
# Move from encrypted file to OS keychain
paperwall wallet migrate to-keychain

# Move from OS keychain to password-encrypted file
paperwall wallet migrate to-file --mode password
```

**Output:**
```json
{
  "ok": true,
  "from": "file",
  "to": "keychain",
  "address": "0xAbCd...1234"
}
```

---

## Budget commands

The budget system is a hard gate -- the agent declines any payment that exceeds a limit. This replaces the extension's "Approve/Reject" prompt with automated spending controls. Budget config is stored at `~/.paperwall/budget.json`.

### Set budget limits

```bash
paperwall budget set [--per-request <amount>] [--daily <amount>] [--total <amount>]
```

Sets one or more spending limits. All amounts are in USDC. You must provide at least one limit.

**Options:**
- `--per-request <amount>` -- Maximum USDC for a single payment (e.g., `0.10`)
- `--daily <amount>` -- Maximum USDC per UTC calendar day (resets at midnight UTC) (e.g., `5.00`)
- `--total <amount>` -- Lifetime maximum USDC (e.g., `50.00`)

The command merges new limits with your existing config -- you can update one limit without resetting the others.

Amounts must be plain decimals with at most 6 decimal places (USDC precision), such as `0`, `0.05` or `50.00`. Negative numbers, `+` signs, scientific notation (`1e2`), hex (`0x10`), `Infinity`, a missing leading or trailing digit (`.5`, `5.`), surrounding whitespace, empty strings and extra decimals (`0.0000001`) are rejected with an `invalid_args` JSON error and exit code 1, and `budget.json` is left unchanged. A limit of `0` is valid and blocks every paid request for that scope.

If `budget.json` already holds a malformed limit (for example one written by an older version or by hand), `budget set` refuses to keep it: unless the same command replaces that limit, it fails with `invalid_budget` (exit code 2), names the bad key, and writes nothing. Pass the flag for that limit (`--per-request`, `--daily` or `--total`) to overwrite it. If the file itself cannot be parsed or is not a JSON object (`invalidKeys` is `["budget.json"]`), `budget set` also fails with `invalid_budget` and leaves the file untouched: repair or delete `~/.paperwall/budget.json`, then set your limits again.

**Output:**
```json
{
  "ok": true,
  "budget": {
    "perRequestMax": "0.10",
    "dailyMax": "5.00",
    "totalMax": "50.00"
  }
}
```

### Check budget status

```bash
paperwall budget status
```

Shows current limits, spending totals, and remaining budget.

**Output:**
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

If a stored limit is malformed, or `budget.json` cannot be parsed or is not a JSON object (`invalidKeys` is then `["budget.json"]`), the command reports it instead of computing the remaining budget, and exits with code 2:

```json
{
  "ok": false,
  "error": "invalid_budget",
  "message": "Stored budget is invalid (dailyMax=\"0x10\"): expected a non-negative USDC amount with at most 6 decimal places (e.g. 0.05). Replace the invalid limit(s) with \"paperwall budget set\" (or the set_budget MCP tool).",
  "invalidKeys": ["dailyMax"],
  "budget": { "perRequestMax": "0.10", "dailyMax": "0x10" },
  "spent": { "today": "0.00", "total": "0.00", "transactionCount": 0 }
}
```

### How budget checks work

When a payment is requested, the agent first validates the stored limits. If `budget.json` cannot be parsed, or any limit in it is present but not a valid amount string (including numbers such as `0`, empty strings and values like `"0x10"` or `"+1"`), every payment is declined with `invalid_budget` (exit code 2) until you fix it -- even when `--max-price` is given. Replace a malformed limit with `budget set`; repair or delete a file that cannot be parsed or is not a JSON object (`budget set` will not overwrite it). Free pages are still fetched.

Then it checks limits in this order:

1. **Per-request limit** -- Is this single payment within `perRequestMax`?
2. **`--max-price` flag** -- If provided on the `fetch` command, is the amount within that cap?
3. **Daily limit** -- Would today's total since UTC midnight (including this payment) exceed `dailyMax`?
4. **Lifetime limit** -- Would the lifetime total (including this payment) exceed `totalMax`?

If any check fails, the payment is declined with exit code 2. If no budget is configured and no `--max-price` flag is provided, the payment is also declined.

Payments in progress count towards the daily and lifetime limits. So does a payment that was signed but not confirmed, because the site can still collect it.

---

## Network commands

By default, the agent chooses the network of each payment. You can say which network family to try first: `skale` or `base`. This is optional. The preference is stored at `~/.paperwall/network.json`.

If `PAPERWALL_NETWORK` is not a supported network, `prefer`, `status` and `reset` fail with `unsupported_network` (exit code 2) and change nothing.

### Prefer a network

```bash
paperwall network prefer <skale|base> [--no-fallback]
```

**Options:**
- `--no-fallback` -- Use only the preferred family. Without it, the other family is used when the site does not accept the preferred one, or when it does not have enough balance.

Each call replaces the stored preference, so `network prefer base` turns the fallback back on.

> **With `--no-fallback`, a site can be paid with real USDC even if it also accepts a test network.** This happens when the test network is of the other family. For example, with `network prefer base --no-fallback`, a site that accepts SKALE Testnet and Base Mainnet is paid with real USDC on Base Mainnet.

**Output:** Same format as `network status`.

### Check the network status

```bash
paperwall network status
```

Shows the preference and the order in which networks are tried.

**Output:**
```json
{
  "ok": true,
  "preferred": ["base"],
  "fallback": true,
  "required": null,
  "order": ["eip155:84532", "eip155:324705682", "eip155:8453", "eip155:1187947933"]
}
```

Without a preference, `preferred` is `[]` and `fallback` is `true`. When `PAPERWALL_NETWORK` is set, `required` has that network, `order` has only it, and the preference is ignored.

If `network.json` is invalid, the command fails with `invalid_network_preference` (exit code 2). With `PAPERWALL_NETWORK` set, it succeeds and adds a `warning` field instead, because payments still work.

### Go back to automatic

```bash
paperwall network reset
```

Removes the preference. **Output:** Same format as `network status`.

### How the network is chosen

If a network is required (`--network`, `PAPERWALL_NETWORK` or, for the A2A server, `server.json`), only that network is used and the preference is ignored.

Otherwise, the agent tries the networks that the site accepts in this order. Test networks always come before real ones:

| Preference | Order |
|------------|-------|
| none | SKALE Testnet, Base Sepolia, SKALE Mainnet, Base Mainnet |
| `skale` | SKALE Testnet, Base Sepolia, SKALE Mainnet, Base Mainnet |
| `base` | Base Sepolia, SKALE Testnet, Base Mainnet, SKALE Mainnet |
| `skale` with `--no-fallback` | SKALE Testnet, SKALE Mainnet |
| `base` with `--no-fallback` | Base Sepolia, Base Mainnet |

`skale` matches the automatic order today. It stays the same if the automatic order changes.

The agent pays on the first network with enough balance. A balance that cannot be read is not treated as empty: when no network that answered can pay, the agent uses the first one that did not answer.

When no network can be used, nothing is signed:

| Error | Exit code | When |
|-------|-----------|------|
| `unsupported_network` | 2 | The site does not accept the required network or, with `--no-fallback`, the preferred family |
| `no_balance` | 1 | Every network that can be used answered, and none has enough balance |
| `invalid_network_preference` | 2 | `network.json` cannot be read or has an invalid value. Payments are declined until you run `network prefer` or `network reset`. Free pages are still fetched |

The preference is read for every payment, so a running MCP or A2A server follows a change at once.

---

## Fetch command

```bash
paperwall fetch <url> [--max-price <amount>] [--network <caip2>] [--timeout <ms>] [--no-optimistic]
```

Fetches a URL and automatically handles payment if the page is paywalled.

**Arguments:**
- `<url>` -- The URL to fetch (required). Must be an absolute `http://` or `https://` URL; anything else fails with `invalid_url` (exit code 1) without making a request.

**Options:**
- `--max-price <amount>` -- Maximum USDC to pay for this request (e.g., `0.05`). Overrides per-request budget limit if more restrictive. Required if no budget is configured. Uses the same amount format as `budget set`; a malformed value fails with `invalid_max_price` (exit code 1) before any request is made. An empty value (`--max-price ""`) means no cap, as if the flag were omitted.
- `--network <caip2>` -- Pay only on this network. If the site does not accept it, the payment is declined (exit code 2). Without it, the agent [chooses the network](#how-the-network-is-chosen)
- `--timeout <ms>` -- Request timeout in milliseconds (default: `30000`). Must be a positive integer no larger than `2147483647`; anything else fails with `invalid_args` (exit code 1) without making a request.
- `--no-optimistic` -- Wait for on-chain settlement before returning content. By default, content is returned right after signing and settlement finishes in the background (the command still waits for it before exiting).

Optimistic settlement is resolved in this order: `--no-optimistic` flag, then the `PAPERWALL_OPTIMISTIC` environment variable, then the default (enabled). The same environment variable applies to the MCP and A2A servers.

### Successful fetch with payment

```json
{
  "ok": true,
  "url": "https://example.com/article",
  "statusCode": 200,
  "contentType": "text/html",
  "content": "<html>...full article content...</html>",
  "payment": {
    "mode": "client",
    "amount": "10000",
    "amountFormatted": "0.01",
    "asset": "USDC",
    "network": "eip155:324705682",
    "txHash": "0xabc123...",
    "payTo": "0x1234...publisher",
    "payer": "0x5678...your-wallet"
  }
}
```

### Successful fetch without payment

If the page has no paywall, the `payment` field is absent:

```json
{
  "ok": true,
  "url": "https://example.com/free-article",
  "statusCode": 200,
  "contentType": "text/html",
  "content": "<html>...article content...</html>"
}
```

### Payment declined

When the amount exceeds budget limits:

```json
{
  "ok": false,
  "error": "budget_exceeded",
  "message": "Daily budget exceeded: spent 4.80 of 5.00 daily limit",
  "url": "https://example.com/article",
  "requestedAmount": "50000",
  "requestedAmountFormatted": "0.05"
}
```

### Payment detection

The agent detects paywalls in this priority order:

| Priority | Signal | Action |
|----------|--------|--------|
| 1 | HTTP 402 response | Uses `@x402/fetch` library to sign and retry |
| 2 | `<meta>` tag, `mode="client"` | Agent calls facilitator `/supported` then `/settle` |
| 3 | `<meta>` tag, `mode="server"` | Agent signs and POSTs to publisher's payment URL |
| 4 | SDK `<script>` tag with `data-*` attributes, or a `Paperwall.init()` call | Same as the `<meta>` tag, with the mode of the config |
| 5 | No signal | Returns content as-is (no payment) |

The agent reads the page without running it, and only looks inside `<script>` elements. In a `Paperwall.init()` call, the price, the recipient and the networks must be written as plain strings. When one of them is a variable, the agent does not guess it and does not pay.

---

## History command

```bash
paperwall history [--last <count>]
```

Shows recent payment history. History is stored as append-only JSONL at `~/.paperwall/history.jsonl`.

**Options:**
- `--last <count>` -- Number of recent entries to show (default: `20`). Must be a non-negative integer; anything else fails with `invalid_args` (exit code 1).

**Output:**
```json
{
  "ok": true,
  "payments": [
    {
      "timestamp": "2026-02-11T10:30:00.000Z",
      "url": "https://example.com/article",
      "amount": "10000",
      "amountFormatted": "0.01",
      "asset": "USDC",
      "network": "eip155:324705682",
      "txHash": "0xdef456...",
      "mode": "client"
    }
  ],
  "total": 1
}
```

The `mode` field indicates how the payment was processed: `client` (facilitator direct), `server` (publisher endpoint), or `402` (HTTP 402 flow).

Entries can also have `status` (`confirmed` or `failed`) and `error`. A `failed` entry has an empty `txHash`: the payment was signed but not confirmed. It counts as spent, because the site can still collect it.

---

## Output format

The agent follows a strict output convention:

- **stdout** -- Valid JSON only. Every command outputs a single JSON object. Parse with `JSON.parse()`.
- **stderr** -- Human-readable log messages. Safe to ignore in scripts.

Always check the `ok` field in the JSON response before processing results.

---

## Exit codes

| Code | Meaning | Action |
|------|---------|--------|
| 0 | Success | Content fetched and returned |
| 1 | Operational error | Network failure or `facilitator_error` (may be retried); `settle_failed` or `payment_error` (the payment may have gone through -- check the wallet's balance or transactions before paying again); `payment_not_accepted` (the facilitator refused the payment and reported that nothing was charged -- do not retry automatically, a later attempt only helps with a temporary refusal; the reason, supplied by the facilitator, is in stderr); `no_viable_network` (no offered network can be used, or the publisher has no wallet there -- retrying does not help); `no_balance` (not enough USDC on the networks that can be used -- add funds first); or invalid input: `invalid_args`, `invalid_url`, `invalid_max_price` (not retryable -- fix the input first). |
| 2 | Payment declined | `budget_exceeded`, `max_price_exceeded`, `no_budget`, `unsupported_network`, `invalid_network_preference` (invalid `network.json`; run `network prefer` or `network reset`), or `invalid_budget` (malformed `budget.json`; run `budget status` to see the bad key). **Do not retry the same URL.** |
| 3 | No wallet | Run `paperwall wallet create` first |

---

## Environment variables

| Variable | Purpose |
|----------|---------|
| `PAPERWALL_PRIVATE_KEY` | Private key as `0x`-prefixed hex. For automation and CI. Bypasses wallet file entirely. |
| `PAPERWALL_WALLET_KEY` | Base64-encoded 32-byte encryption key for environment-injected wallet mode. For container deployments where wallet is encrypted at rest. |
| `PAPERWALL_NETWORK` | Pay only on this network (CAIP-2). Unset or empty: [chosen for each payment](#how-the-network-is-chosen). `--network` wins |
| `PAPERWALL_OPTIMISTIC` | Set to `false` (or `0`, case-insensitive) to disable optimistic settlement for `fetch`, MCP and A2A. Any other value, or unset, keeps it enabled. The `--no-optimistic` flag always disables it. |

Server-specific variables (`PAPERWALL_PORT`, `PAPERWALL_HOST`, `PAPERWALL_ACCESS_KEYS`) are documented in the [A2A server guide](a2a-server-guide.md#configuration).

### Key resolution priority

When the agent needs your private key (for `fetch` or `serve`), it tries these sources in order:

1. `PAPERWALL_PRIVATE_KEY` environment variable -- direct key, no wallet file needed (highest priority)
2. OS keychain -- if `wallet.json` has `keyStorage: "keychain"`, retrieves from macOS Keychain / GNOME Keyring / Windows Credential Manager
3. Encrypted wallet file at `~/.paperwall/wallet.json` -- auto-decrypts using detected encryption mode:
   - Machine-bound: derives key from hostname+uid
   - Password: prompts user for password (interactive)
   - Environment-injected: requires `PAPERWALL_WALLET_KEY`

**Examples:**

```bash
# Option 1: Direct key (raw private key in env var)
PAPERWALL_PRIVATE_KEY=0x... paperwall fetch https://example.com/article --max-price 0.05

# Option 2: Environment-injected (wallet file encrypted, key in env var)
PAPERWALL_WALLET_KEY=base64-32-bytes paperwall fetch https://example.com/article --max-price 0.05

# Option 3: Machine-bound (wallet auto-unlocks on same machine)
paperwall fetch https://example.com/article --max-price 0.05

# Option 4: Password mode (interactive prompt)
paperwall fetch https://example.com/article --max-price 0.05
# (prompts for password; cached during session)
```

---

## Supported networks

| Network | CAIP-2 ID | Use |
|---------|-----------|-----|
| SKALE Testnet | `eip155:324705682` | Development and testing (default for new wallets) |
| Base Sepolia | `eip155:84532` | Development and testing |
| SKALE Mainnet | `eip155:1187947933` | Production |
| Base Mainnet | `eip155:8453` | Production |

All of them use USDC (6 decimals). The facilitator pays the network fee.

---

## Data storage

All data is stored in `~/.paperwall/` with restrictive file permissions:

| File | Permissions | Format | Purpose |
|------|-------------|--------|---------|
| `wallet.json` | `0o600` | JSON | Wallet metadata (address, network, encryption mode, key storage). When `keyStorage` is `"file"`, also contains the encrypted private key. When `keyStorage` is `"keychain"`, the key lives in the OS credential store. |
| `budget.json` | `0o600` | JSON | Budget limits (per-request, daily, total) |
| `network.json` | `0o600` | JSON | [Preferred network](#network-commands). Missing when there is no preference |
| `reservations/` | `0o700` | Empty files | Payments in progress, counted towards the budget |
| `history.jsonl` | `0o600` | JSONL (append-only) | Payment history |
| `receipts.jsonl` | `0o600` | JSONL (append-only) | A2A server receipts ([AP2](https://ap2-protocol.org/) lifecycle) |
| `server.json` | `0o600` | JSON | Server config (port, host, network, access keys) |

The `~/.paperwall/` directory itself is created with `0o700` permissions (owner only).

---

## Troubleshooting

### "No wallet configured" (exit code 3)

You need to create a wallet first:

```bash
paperwall wallet create
```

### "Budget exceeded" (exit code 2)

The content price exceeds your budget limits. Check your current status:

```bash
paperwall budget status
```

Then either increase limits with `budget set` or use a higher `--max-price` on the `fetch` command.

### "Insufficient balance"

Your wallet does not have enough USDC. Check your balance:

```bash
paperwall wallet balance
```

Fund your wallet by sending USDC to your wallet address on a [supported network](#supported-networks) that the publisher accepts.

If you used `network prefer` with `--no-fallback`, only the preferred family can pay. Check it with `paperwall network status`.

### "Wallet already exists"

When running `paperwall setup` and a wallet already exists, the wizard shows the existing wallet's address and storage backend, then skips wallet creation. To replace your wallet during setup, pass `--force`:

```bash
paperwall setup --force
```

Or replace it directly:

```bash
paperwall wallet create --force
# or
paperwall wallet import --key 0x... --force
```

### Network or facilitator errors

- Check your internet connection
- Run `paperwall wallet balance`: a network that is down shows as `unavailable`. Add `--network eip155:8453` to check only one
- If the facilitator is down, payments will fail but free content still works

> For A2A server troubleshooting (port conflicts, authentication errors, receipt issues), see the [A2A server guide](a2a-server-guide.md#troubleshooting).
> For AI agent skill issues (Gemini CLI not finding the agent), see the [AI agent setup guide](ai-agent-setup.md#troubleshooting).

---

## Security notes

### Encryption modes (detailed)

**Machine-bound encryption** (default, backward compatible):
- Encryption key: `PBKDF2(hostname:uid:salt, 600,000 iterations, SHA-256)` → 32-byte key
- **Pro:** No password needed; wallet auto-unlocks on the same machine for the same user
- **Con:** Breaks when pod restarts (machine identity changes); useless if wallet file is copied elsewhere
- **Use case:** Development, local testing, or machines with stable identity

**Password encryption** (MCP interactive):
- Encryption key: `PBKDF2(password, 600,000 iterations, SHA-256, 32-byte random salt)` → 32-byte key
- **Pro:** Password-protected; portable across machines; explicit user intent per session
- **Con:** Requires user interaction; slower (password hashing) on every session
- **Use case:** MCP CLI usage, interactive terminals, personal machines
- **Session caching:** During a CLI session, the password is cached in memory (cleared on exit or `SIGTERM`) to avoid re-prompting for every command
- **Memory safety:** Password is wiped from memory after key derivation using `buffer.fill(0)` (best-effort; JavaScript GC limitations apply)

**Environment-injected encryption** (A2A containers):
- Encryption key: Base64-encoded 32-byte key from `PAPERWALL_WALLET_KEY` environment variable
- **Pro:** Deterministic key derivation (same key across all pod instances); suitable for containerized deployments (K8s, Docker)
- **Con:** Requires managing secrets in deployment environment; no password fallback
- **Use case:** A2A servers in containers, CI/CD automation, managed deployments
- **Key format:** Base64-encoded exactly 32 bytes (e.g., `openssl rand -base64 32`), no whitespace allowed
- **Multi-instance deployment:** All instances with the same `PAPERWALL_WALLET_KEY` can decrypt the same wallet file, enabling shared wallet access across pod replicas

### OS keychain storage

When using `--keychain`, the private key is stored in the operating system's native credential manager:

- **macOS:** Keychain (via Security framework)
- **Linux:** GNOME Keyring or KWallet (via Secret Service D-Bus API)
- **Windows:** Windows Credential Manager

On Linux, Paperwall only uses a running Secret Service. It never falls back to the kernel keyring, which is cleared on reboot, so without Secret Service the keychain is reported as unavailable and setup offers an encrypted file instead. Keys that earlier versions stored in the kernel keyring are still read: when Secret Service can be read and holds no key yet, Paperwall moves the key there; otherwise it prints a warning to save the key with `paperwall wallet migrate to-file` before the next reboot. When Secret Service can be read, its key always wins over a kernel keyring copy. Storing a new key removes a kernel keyring copy of the same key; a different key found there is left in place, with a note on stderr. Likewise, `paperwall wallet migrate to-file` only deletes keychain copies that hold the migrated key: a different key is kept with a note (for the kernel keyring, a reminder to back it up before it is cleared on reboot), and an entry that cannot be read (for example, a locked keychain) is left in place with a note asking you to remove it after unlocking.

Apart from that move, reading the key never writes to the keychain, so a failed read does not open a second unlock prompt. If the keychain is locked or refuses the read (for example, you dismissed the unlock prompt), Paperwall reports `OS keychain is locked or inaccessible. Unlock it and retry.` instead of a missing key: unlock it and run the command again rather than re-importing. If the keychain cannot be opened at all (for example, no D-Bus session bus on Linux, or the native addon is missing), the error says the keychain is unavailable and gives the reason.

Before using or migrating a key read from the keychain, Paperwall checks that it belongs to the wallet address in `wallet.json`. If it does not, the command stops before using the key or changing `wallet.json`, and the error names the address the key belongs to (when it is a valid key). (A key found in the kernel keyring may already have been moved to Secret Service by then.)

The OS keychain provides its own access control (user login, biometrics, etc.), so no additional encryption mode is applied. The `wallet.json` file still exists but only contains metadata (address, network, `keyStorage: "keychain"`) -- the private key itself is not in the file.

**When to use keychain:**
- Desktop machines where the OS provides strong credential protection
- When you want the key protected by your OS login rather than a separate password
- Machines with biometric authentication (Touch ID, fingerprint readers)

**When NOT to use keychain:**
- Headless servers or containers (no keychain daemon available)
- CI/CD environments (use `PAPERWALL_PRIVATE_KEY` env var instead)
- Shared machines (other users with the same login could access the keychain)

**Availability:** The `@napi-rs/keyring` package is an optional dependency. If the native keychain is unavailable (e.g., no D-Bus on Linux, running in Docker), commands that store a new key in the keychain (`--keychain`, `wallet migrate to-keychain`) fail with a descriptive error. A key that is already stored can still be read and moved out with `paperwall wallet migrate to-file` as long as its store can be read, for example a key left in the Linux kernel keyring.

### Security practices

- **Overwrite protection:** `wallet create` and `wallet import` refuse to overwrite an existing wallet unless you pass `--force`, preventing accidental loss of funds.
- **File permissions:** All your files at `~/.paperwall/` are created with `0o600` (owner read/write only). The directory itself is `0o700` (owner only).
- **Budget gates are hard limits.** The agent cannot bypass them -- it declines payments before any signing occurs.
- **EIP-712 signatures** include a random nonce and a 5-minute validity window to prevent replay attacks.
- **A2A access control** uses HMAC-based timing-safe comparison to prevent timing attacks on Bearer tokens.
- **Never commit `PAPERWALL_PRIVATE_KEY` to version control.** Use environment variables or encrypted wallet files in production.
- **Never commit `PAPERWALL_WALLET_KEY` to version control.** Store it in your secrets manager (K8s Secrets, AWS Secrets Manager, etc.).
- **Never import your main wallet.** The agent makes automated payments -- always use a dedicated micropayment wallet.
