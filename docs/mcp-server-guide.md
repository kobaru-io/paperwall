# MCP server guide

Paperwall's MCP (Model Context Protocol) server lets AI assistants call Paperwall tools directly -- no shell-outs or skill files needed. The assistant gets native access to fetch paywalled content, manage budgets, and check wallet status through structured tool calls and live resources.

MCP is the recommended integration method for any client that supports it: Claude Code, Cursor, Windsurf, Claude Desktop, OpenCode, Codex, Gemini CLI, Antigravity, and others.

---

## Table of Contents

- [How it works](#how-it-works)
- [MCP vs skill-based integration](#mcp-vs-skill-based-integration)
- [Getting started](#getting-started)
  - [1. Install the CLI](#1-install-the-cli)
  - [2. Create a wallet](#2-create-a-wallet)
  - [3. Set spending limits](#3-set-spending-limits)
  - [4. Configure your MCP client](#4-configure-your-mcp-client)
- [Client configuration](#client-configuration)
  - [Claude Code](#claude-code)
  - [Cursor](#cursor)
  - [Windsurf](#windsurf)
  - [Codex](#codex)
  - [OpenCode](#opencode)
  - [Claude Desktop](#claude-desktop)
  - [Gemini CLI](#gemini-cli)
  - [Antigravity](#antigravity)
  - [Other MCP clients](#other-mcp-clients)
- [Usage](#usage)
  - [Example prompts](#example-prompts)
  - [Verifying the connection](#verifying-the-connection)
- [Tools reference](#tools-reference)
  - [`fetch_url`](#fetch_url)
  - [`set_budget`](#set_budget)
- [Resources reference](#resources-reference)
  - [`paperwall://wallet/info`](#paperwallwalletinfo)
  - [`paperwall://wallet/balance`](#paperwallwalletbalance)
  - [`paperwall://budget/status`](#paperwallbudgetstatus)
  - [`paperwall://history/recent`](#paperwallhistoryrecent)
- [Error codes](#error-codes)
- [CLI reference](#cli-reference)
- [Automated install](#automated-install)
- [Troubleshooting](#troubleshooting)
- [Related documentation](#related-documentation)

---

## How it works

The MCP server runs as a subprocess of your AI assistant, communicating over stdio (standard input/output). The assistant sends JSON-RPC 2.0 requests, and the server responds with tool results or resource data.

1. **Startup** -- Your MCP client launches `node /path/to/cli.js mcp` as a child process. The server validates that a wallet exists, registers its tools and resources, and begins listening on stdin.

2. **Discovery** -- The client queries the server for available tools and resources. Paperwall exposes 2 tools (`fetch_url`, `set_budget`) and 4 resources (wallet info, balance, budget status, payment history).

3. **Tool calls** -- When the AI assistant needs to access paywalled content, it calls `fetch_url` with a URL and optional max price. The server handles payment detection, budget checks, EIP-712 signing, and on-chain settlement automatically.

4. **Resources** -- The assistant can read wallet balance, budget status, and payment history at any time as live context, without requiring a tool call.

The payment settles on a network that the publisher accepts and your wallet has funds on. To try SKALE or Base first, use [`paperwall network prefer`](agent-cli-guide.md#network-commands): a running server follows the change at once. The facilitator pays the network fee, so the reader pays exactly the listed price and the publisher receives all of it.

---

## MCP vs skill-based integration

Paperwall supports two integration methods. MCP is recommended when your client supports it.

| | MCP server | Agent skill |
|---|---|---|
| **How it works** | AI calls tools directly via structured protocol | AI reads a skill file and shells out to CLI |
| **Tools** | `fetch_url`, `set_budget` as native tool calls | `paperwall fetch`, `paperwall budget set` via bash |
| **Live context** | Wallet balance, budget status, payment history as resources | AI must run CLI commands to check status |
| **Error handling** | Structured error codes (`budget_exceeded`, `no_wallet`) | AI parses JSON from stdout + exit codes |
| **Clients** | Claude Code, Cursor, Windsurf, Claude Desktop, Codex, OpenCode, Gemini CLI, Antigravity | Clients without MCP support |

**Use MCP** if your client supports it. **Use the agent skill** for clients without MCP support. See the [AI agent setup guide](ai-agent-setup.md) for skill-based installation.

---

## Getting started

### 1. Install the CLI

**Install from npm (recommended):** Requires Node.js 22.13+ or 23.5+ (see [prerequisites](agent-cli-guide.md#prerequisites)).

```bash
npm install -g @kobaru/paperwall   # permission denied? use: sudo npm install -g @kobaru/paperwall
```

After installing, the CLI is available as `paperwall`. You can verify with `paperwall --help`.

**Or build from source:**

```bash
git clone https://github.com/kobaru/paperwall.git
cd paperwall
npm install
npm run build
```

After building, the CLI is at `packages/agent/dist/cli.js`.

### 2. Create a wallet

```bash
node packages/agent/dist/cli.js wallet create
```

This generates a fresh keypair. The CLI prompts you to choose how the private key should be stored:

- **OS keychain (recommended when available)** -- macOS Keychain, GNOME Keyring, KDE Wallet, or Windows Credential Manager
- **Machine-bound encryption (recommended when keychain unavailable)** -- AES-256-GCM keyed to hostname and user ID; auto-decrypts on the same machine, no password needed
- **Password encryption** -- AES-256-GCM with a user-chosen password; portable across machines

The key is stored at `~/.paperwall/wallet.json` (encrypted file modes) or in the OS credential store (keychain mode).

Fund the wallet by sending USDC to its address on a [supported network](agent-cli-guide.md#supported-networks). The [wallet balance resource](#paperwallwalletbalance) shows the networks that payments can use; `wallet balance` shows every supported network:

```bash
node packages/agent/dist/cli.js wallet address   # get your address
node packages/agent/dist/cli.js wallet balance    # check balance after funding
```

### 3. Set spending limits

```bash
node packages/agent/dist/cli.js budget set --per-request 0.10 --daily 5.00 --total 50.00
```

All limits are optional but recommended. They act as hard gates -- payments that exceed any limit are automatically declined.

### 4. Configure your MCP client

Add Paperwall to your MCP client's configuration. See [client configuration](#client-configuration) below for your specific client, or use the [automated installer](#automated-install).

---

## Client configuration

Each MCP client stores its server configuration in a different location and format. Below are the configurations for supported clients.

In all examples, replace `/absolute/path/to/packages/agent/dist/cli.js` with the actual absolute path to the built CLI on your machine.

### Claude Code

**Config file:** `~/.claude/mcp.json`

```json
{
  "mcpServers": {
    "paperwall": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/packages/agent/dist/cli.js", "mcp"]
    }
  }
}
```

If the file already exists, add the `"paperwall"` entry under `"mcpServers"`.

### Cursor

**Config file:** `~/.cursor/mcp.json`

```json
{
  "mcpServers": {
    "paperwall": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/packages/agent/dist/cli.js", "mcp"]
    }
  }
}
```

### Windsurf

**Config file:** `~/.codeium/windsurf/mcp_config.json`

```json
{
  "mcpServers": {
    "paperwall": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/packages/agent/dist/cli.js", "mcp"]
    }
  }
}
```

### Codex

**Config file:** `~/.codex/config.toml`

Codex uses TOML format:

```toml
[mcp_servers.paperwall]
command = "node"
args = ["/absolute/path/to/packages/agent/dist/cli.js", "mcp"]
```

If the file already exists, append this block at the end.

### OpenCode

**Config file:** `~/.config/opencode/opencode.json`

OpenCode uses a different JSON structure:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "paperwall": {
      "type": "local",
      "command": ["node", "/absolute/path/to/packages/agent/dist/cli.js", "mcp"]
    }
  }
}
```

Note: OpenCode uses `"mcp"` (not `"mcpServers"`) and `"command"` is an array (not a string).

### Claude Desktop

**Config file (macOS):** `~/Library/Application Support/Claude/claude_desktop_config.json`
**Config file (Linux):** `~/.config/Claude/claude_desktop_config.json`
**Config file (Windows):** `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "paperwall": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/packages/agent/dist/cli.js", "mcp"]
    }
  }
}
```

Restart Claude Desktop after editing the config file.

### Gemini CLI

**Config file:** `~/.gemini/settings.json`

```json
{
  "mcpServers": {
    "paperwall": {
      "command": "node",
      "args": ["/absolute/path/to/packages/agent/dist/cli.js", "mcp"]
    }
  }
}
```

If the file already exists, add the `"paperwall"` entry under `"mcpServers"`. Other settings in the file are preserved.

You can also configure it at the project level in `.gemini/settings.json` at the root of your repository.

### Antigravity

**Config file:** `~/.gemini/antigravity/mcp_config.json`

```json
{
  "mcpServers": {
    "paperwall": {
      "command": "node",
      "args": ["/absolute/path/to/packages/agent/dist/cli.js", "mcp"]
    }
  }
}
```

You can also edit this file through the Antigravity UI: open the agent pane, click the ellipsis menu, select "MCP Servers", then "Manage MCP Servers", and click "View raw config".

### Other MCP clients

For any MCP client that supports stdio transport, configure a server with:

- **Command:** `node`
- **Arguments:** `["/absolute/path/to/packages/agent/dist/cli.js", "mcp"]`
- **Transport:** stdio

---

## Usage

After configuring your MCP client, you can ask your AI assistant to fetch paywalled content, manage budgets, and check wallet status using natural language.

### Example prompts

Most AI assistants have a built-in web fetch capability. If you simply ask "read this URL for me", the assistant will likely use its own fetch tool instead of Paperwall's -- and it won't be able to pay for paywalled content. To make sure the assistant uses Paperwall, mention the tool name, the paywall, or Paperwall itself in your prompt.

**Fetching content:**

```
Use the fetch_url tool to read and summarize this article: https://example.com/premium-article
```

```
This article is paywalled. Use Paperwall to fetch it and give me the key points: https://example.com/premium-article
```

```
Fetch https://example.com/premium-article using Paperwall's fetch_url tool. I'm willing to pay up to $0.10.
```

**Managing budgets:**

```
Set my Paperwall budget to $0.10 per request and $5.00 per day.
```

```
Use the set_budget tool to set a total spending limit of $50.
```

**Checking status:**

```
What's my Paperwall wallet balance?
```

```
Show me my recent Paperwall payment history.
```

### Verifying the connection

Before fetching content, confirm that the MCP server is connected by asking your assistant:

```
What Paperwall tools do you have available?
```

The assistant should list `fetch_url` and `set_budget`. If it doesn't recognize them, the MCP server isn't connected -- check the [troubleshooting](#troubleshooting) section.

---

## Tools reference

The MCP server exposes 2 tools.

### `fetch_url`

Fetch web content from a URL, automatically handling payment if the content is paywalled. Supports HTTP 402 (x402 protocol), client-mode (direct facilitator settlement), and server-mode (publisher-mediated settlement).

**Input:**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `url` | string | Yes | The URL to fetch (absolute `http://` or `https://`) |
| `maxPrice` | string | No | Maximum USDC willing to pay (e.g., `"0.10"`). If omitted or empty (`""`), only the stored budget limits apply. Must use the [amount format](#amount-format), otherwise `invalid_max_price`. |

**Annotations:** `destructiveHint: true` (triggers payments), `idempotentHint: false` (each call may make a new payment), `openWorldHint: true` (contacts external servers).

**Success response:**

```json
{
  "ok": true,
  "url": "https://example.com/article",
  "statusCode": 200,
  "contentType": "text/html",
  "content": "<html>...full article content...</html>",
  "payment": {
    "mode": "client",
    "amount": "50000",
    "amountFormatted": "0.05",
    "network": "eip155:324705682",
    "txHash": "0xabc123...",
    "payee": "0xdef456..."
  },
  "receipt": {
    "id": "receipt-uuid",
    "ap2Stage": "settled"
  }
}
```

When the content is free (no paywall), `payment` is `null` and `receipt.ap2Stage` is `"intent"`.

**Error response:**

```json
{
  "ok": false,
  "error": "budget_exceeded",
  "message": "Daily budget exceeded",
  "url": "https://example.com/article"
}
```

Errors set `isError: true` on the MCP result. See [error codes](#error-codes) for the full list.

### `set_budget`

Set spending limits for Paperwall payments. At least one limit must be provided. Limits persist across sessions in `~/.paperwall/budget.json`.

**Input:**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `perRequest` | string | No | Max USDC per single payment (e.g., `"0.10"`) |
| `daily` | string | No | Max USDC per day, resets at midnight UTC (e.g., `"5.00"`) |
| `total` | string | No | Max USDC lifetime, never resets (e.g., `"50.00"`) |

<a id="amount-format"></a>**Amount format** (all three parameters and `fetch_url`'s `maxPrice`): a plain decimal string with at most 6 decimal places, such as `"0"`, `"0.05"` or `"5"`. Signs (`"-1"`, `"+1"`), exponents (`"1e2"`), hex (`"0x10"`), `".5"`, `"5."`, more than 6 decimals, padded values (`" 5"`) and `"Infinity"` are rejected. `"0"` is valid and blocks all paid requests for that scope.

Omit a parameter to keep its current value. An empty string is a provided value and is rejected with `invalid_input`, like the CLI (`paperwall budget set --daily ""`). Validation happens before anything is written: one invalid parameter rejects the whole call.

**Annotations:** `destructiveHint: false`, `idempotentHint: true` (same input produces same config).

**Success response:**

```json
{
  "ok": true,
  "budget": {
    "perRequest": "0.10",
    "daily": "5.00",
    "total": "50.00"
  },
  "message": "Budget updated successfully"
}
```

**Error response** (no limits provided):

```json
{
  "ok": false,
  "error": "invalid_input",
  "message": "At least one limit must be provided: perRequest, daily, or total"
}
```

**Error response** (invalid amount; the message names the parameter):

```json
{
  "ok": false,
  "error": "invalid_input",
  "message": "Invalid daily amount \"0x10\": expected a non-negative USDC amount with at most 6 decimal places (e.g. 0.05)"
}
```

If `budget.json` already holds a malformed limit that the call does not replace, `set_budget` returns `invalid_budget` with `invalidKeys` and writes nothing. Include that limit in the call to overwrite it. If the file itself cannot be parsed or is not a JSON object (`invalidKeys` is `["budget.json"]`), `set_budget` also returns `invalid_budget` and leaves the file untouched: repair or delete `~/.paperwall/budget.json`, then set the limits again.

---

## Resources reference

The MCP server exposes 4 read-only resources. All return JSON.

### `paperwall://wallet/info`

Wallet address, and the network recorded with the wallet. That network does not choose [where payments go](agent-cli-guide.md#how-the-network-is-chosen).

```json
{
  "address": "0x742d35Cc6634C0532925a3b844Bc9e7595f2bD28",
  "network": "eip155:324705682",
  "networkName": "SKALE Testnet"
}
```

Returns `{"error": "no_wallet", "message": "..."}` if no wallet is configured.

### `paperwall://wallet/balance`

Current USDC balance on each network that payments can use. Queries the blockchain in real time.

```json
{
  "address": "0x742d35Cc6634C0532925a3b844Bc9e7595f2bD28",
  "currency": "USDC",
  "networks": [
    { "network": "eip155:324705682", "name": "SKALE Testnet", "testnet": true, "balance": "12.50" },
    { "network": "eip155:84532", "name": "Base Sepolia", "testnet": true, "balance": "0.00" },
    { "network": "eip155:1187947933", "name": "SKALE Mainnet", "testnet": false, "balance": "3.00" },
    { "network": "eip155:8453", "name": "Base Mainnet", "testnet": false, "error": "unavailable" }
  ]
}
```

- **Order:** the one [payments use](agent-cli-guide.md#how-the-network-is-chosen). A payment goes to the first network that the site accepts and that has enough balance.
- **Networks left out:** with `PAPERWALL_NETWORK` or `mcp --network`, the list has only that network. With `paperwall network prefer --no-fallback`, it has only the preferred family.
- **`error` instead of `balance`:** the network did not answer. Its balance is unknown, not zero.
- **`warning`:** present when every payment is refused because `network.json` is invalid. It says how to fix it. The list then has every supported network.

Returns `{"error": "rpc_error", "message": "..."}` if no network answered (with the same `warning` when payments are refused), `{"error": "no_wallet", "message": "..."}` if no wallet.

### `paperwall://budget/status`

Current budget limits, spending totals, and remaining amounts.

```json
{
  "configured": true,
  "limits": {
    "perRequest": "0.10",
    "daily": "5.00",
    "total": "50.00"
  },
  "spending": {
    "today": "2.30",
    "lifetime": "15.75"
  },
  "remaining": {
    "daily": "2.70",
    "total": "34.25"
  }
}
```

Remaining values are clamped to `"0.00"` if spending exceeds the limit. Returns `{"configured": false, "message": "..."}` if no budget is set. If a stored limit is malformed, or `budget.json` cannot be parsed or is not a JSON object (`invalidKeys` is then `["budget.json"]`), returns `{"configured": true, "valid": false, "error": "invalid_budget", "invalidKeys": [...], "message": "...", "spending": {...}}` without `limits` or `remaining`.

### `paperwall://history/recent`

Last 20 payment transactions.

```json
{
  "count": 2,
  "entries": [
    {
      "ts": "2026-02-19T10:30:00Z",
      "url": "https://example.com/article-1",
      "amount": "50000",
      "amountFormatted": "0.05",
      "asset": "USDC",
      "network": "eip155:324705682",
      "txHash": "0xabc123...",
      "mode": "client"
    },
    {
      "ts": "2026-02-19T10:25:00Z",
      "url": "https://example.com/article-2",
      "amount": "100000",
      "amountFormatted": "0.10",
      "asset": "USDC",
      "network": "eip155:324705682",
      "txHash": "0xdef456...",
      "mode": "402"
    }
  ]
}
```

The `mode` field indicates the payment flow: `client` (facilitator direct), `server` (publisher endpoint), or `402` (HTTP 402 flow).

Entries can also have `status` (`confirmed` or `failed`) and `error`. A `failed` entry has an empty `txHash`: the payment was signed but not confirmed. It counts as spent, because the site can still collect it.

---

## Error codes

All tool errors set `isError: true` on the MCP result and return a JSON payload with `ok: false`.

| Code | Meaning | Retryable? | Action |
|------|---------|------------|--------|
| `budget_exceeded` | A spending limit was hit | No | Increase budget with `set_budget` |
| `max_price_exceeded` | URL costs more than `maxPrice` | No | Increase `maxPrice` parameter |
| `no_wallet` | No wallet at `~/.paperwall/wallet.json` | No | Run `paperwall wallet create` |
| `no_budget` | No budget set and no `maxPrice` given | No | Set budget or provide `maxPrice` |
| `payment_error` | Payment signing or submission failed; a signed payment may already have been sent | No | Do not pay again before checking the wallet's balance or transactions |
| `settle_failed` | The facilitator did not confirm the settlement; the payment may have gone through | No | Do not pay again before checking the wallet's balance or transactions |
| `payment_not_accepted` | The facilitator refused the payment and reported that nothing was charged | Not automatically | Read the reason, supplied by the facilitator, in stderr; a later attempt only helps with a temporary refusal |
| `no_viable_network` | No offered network can be used, or the publisher has no wallet there | No | Skip the URL |
| `no_balance` | Not enough USDC on the networks that can be used | No | Add funds |
| `unsupported_network` | The site does not accept the network set with `--network` or `PAPERWALL_NETWORK`, or the family preferred with `--no-fallback` | No | Skip the URL, or change the network setting |
| `invalid_network_preference` | `~/.paperwall/network.json` is unreadable or invalid; every payment is refused | No | Run `paperwall network prefer` or `paperwall network reset` |
| `network_error` | HTTP fetch or RPC failed | Maybe | Check connectivity |
| `invalid_input` | Invalid `set_budget` parameters (missing, or not a valid amount; the message names the parameter) | No | Fix the input |
| `invalid_url` | `fetch_url` URL is not an absolute `http://` or `https://` URL | No | Fix the input |
| `invalid_max_price` | `maxPrice` is not a valid [amount](#amount-format) | No | Fix the input |
| `invalid_budget` | `~/.paperwall/budget.json` is unreadable or holds a malformed limit (`invalidKeys` names it); every payment is refused | No | Fix the config: replace the limit with `set_budget` or `paperwall budget set`; if `invalidKeys` is `["budget.json"]`, repair or delete the file |
| `budget_error` | `set_budget` could not write `budget.json` (e.g. permissions) | No | Fix the file or directory permissions, then retry |

---

## CLI reference

The `paperwall mcp` command starts the MCP server on stdio.

```bash
paperwall mcp [--network <caip2>]
```

**Options:**

| Option | Description | Default |
|--------|-------------|---------|
| `-n, --network <caip2>` | Pay only on this network (CAIP-2) | Automatic |

The command validates that a wallet exists before starting. If no wallet is found, it exits with code 3.

**Environment variables:**

| Variable | Purpose |
|----------|---------|
| `PAPERWALL_PRIVATE_KEY` | Private key (bypasses wallet file, for CI/automation) |
| `PAPERWALL_NETWORK` | Pay only on this network (CAIP-2). Unset or empty: [chosen for each payment](agent-cli-guide.md#how-the-network-is-chosen). `--network` wins |
| `PAPERWALL_OPTIMISTIC` | `"false"` or `"0"` (case-insensitive) makes `fetch_url` wait for on-chain settlement before returning. Any other value, or unset, keeps optimistic settlement (default). |

---

## Automated install

Install the CLI (Node.js 22.13+ or 23.5+) and run the interactive setup wizard:

```bash
npm install -g @kobaru/paperwall   # permission denied? use: sudo npm install -g @kobaru/paperwall
paperwall setup
```

The setup wizard prompts you to choose your AI client (Claude Code, Cursor, Windsurf, Codex, OpenCode, Claude Desktop, Gemini CLI, Antigravity, or print config for other clients). Both MCP and skill-based options are available in a single list.

The wizard:
1. Writes the MCP config to the appropriate file for your client
2. Adds Paperwall instructions to your client's global instructions file (Claude Code: `~/.claude/CLAUDE.md`, Cursor: `~/.cursor/rules/paperwall.mdc`, Windsurf: `~/.windsurf/rules/paperwall.md`, Codex: `~/.codex/AGENTS.md`, Gemini CLI / Antigravity: `~/.gemini/GEMINI.md`). This tells the AI assistant to prefer Paperwall's `fetch_url` tool over any built-in web fetch when accessing URLs.
3. Walks you through wallet creation, prompting you to choose a storage backend (OS keychain, machine-bound encryption, or password encryption)
4. Prompts for spending limits (per-request, daily, total)

For clients with existing config files, the wizard merges the Paperwall entry into the existing JSON config or appends the TOML block (Codex).

**Re-running the installer is safe.** The installer is idempotent -- running it again updates your configuration rather than duplicating it. MCP configs are merged (existing entries are overwritten), and instruction files use `<!-- paperwall-start -->` / `<!-- paperwall-end -->` markers to replace the Paperwall section in place. This means future installs can update the instructions (e.g., when new networks or tokens are supported) without leaving stale content behind.

---

## Troubleshooting

| Problem | Cause | Solution |
|---------|-------|----------|
| MCP server not starting | No wallet configured | Run `paperwall wallet create` |
| MCP server not starting | Wrong path in config | Verify the path in your MCP config points to the actual `dist/cli.js` file |
| MCP server not starting | `PAPERWALL_NETWORK` or `mcp --network` is not a supported network | Use one of the [supported networks](agent-cli-guide.md#supported-networks), or remove the setting |
| Tool not appearing in AI assistant | MCP config not loaded | Restart your MCP client after editing the config file |
| `fetch_url` returns `no_wallet` | Wallet missing or env var not set | Run `paperwall wallet create` or set `PAPERWALL_PRIVATE_KEY` |
| `fetch_url` returns `budget_exceeded` | Spending limit hit | Use `set_budget` tool or run `paperwall budget set` with higher limits |
| `fetch_url` returns `no_budget` | No budget set and no `maxPrice` | Either set a budget first or pass `maxPrice` in the tool call |
| `fetch_url` returns `invalid_budget` | `budget.json` has a malformed limit (e.g. written by an older version), or cannot be parsed | Replace the limit named in `invalidKeys` with `set_budget` or `paperwall budget set`; if `invalidKeys` is `["budget.json"]`, repair or delete the file |
| Balance resource returns `rpc_error`, or a network has `"error": "unavailable"` | RPC node unreachable | Check internet connection; the network's RPC may be temporarily down |
| Codex shows "invalid TOML" | Syntax error in `config.toml` | Check for mismatched quotes or brackets in `~/.codex/config.toml` |
| OpenCode ignores the server | Wrong JSON structure | Ensure you use `"mcp"` key (not `"mcpServers"`) and `"command"` as array |
| Gemini CLI ignores the server | Config not in right file | Ensure `~/.gemini/settings.json` has `"mcpServers"` key (not `"mcp"`) |

---

## Related documentation

- [How Paperwall works](how-it-works.md) -- Plain-language overview of paywalls and payment flow
- [AI agent setup](ai-agent-setup.md) -- Skill-based setup for Gemini CLI and Claude Code
- [Agent CLI guide](agent-cli-guide.md) -- Full CLI reference (wallet, budget, fetch, history commands)
- [A2A server guide](a2a-server-guide.md) -- Run Paperwall as an A2A server for other AI agents
- [Architecture deep dive](architecture.md) -- Full system architecture, payment flows, and security model
