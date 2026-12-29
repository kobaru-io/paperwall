import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { orchestrateFetch } from '../server/request-orchestrator.js';
import { setBudget, USDC_AMOUNT_FORMAT_HINT, InvalidStoredBudgetError, InvalidBudgetAmountError } from '../budget.js';
import type { BudgetConfig, BudgetLimitKey } from '../budget.js';
import { NETWORK_FAMILIES } from '../networks.js';
import { log } from '../logger.js';

// -- Types ---

/**
 * Accepted USDC amount format, shown in tool and parameter descriptions.
 * Validation itself is done by isValidUsdcAmount (single source of truth) in
 * setBudget / the payment engine, so failures come back as the documented JSON
 * error codes instead of a generic schema-validation error.
 */
const AMOUNT_FORMAT_DOC =
  'Plain decimal USDC string with at most 6 decimal places (e.g. "0.05", "5", "0"). ' +
  'Rejected: signs, spaces, exponents, hex, ".5", "5.", more than 6 decimals.';

/** set_budget parameter for each budget.json limit key, for error messages. */
const SET_BUDGET_PARAMS: Readonly<Record<BudgetLimitKey, string>> = {
  perRequestMax: 'perRequest',
  dailyMax: 'daily',
  totalMax: 'total',
};

// -- Public API ---

export function registerTools(server: McpServer): void {
  registerFetchUrl(server);
  registerSetBudget(server);
}

// -- Internal Helpers ---

function registerFetchUrl(server: McpServer): void {
  server.tool(
    'fetch_url',
    `Fetch web content from a URL, automatically handling payment if the content is paywalled.
Supports three payment modes: HTTP 402 (x402 protocol), client-mode (direct facilitator settlement), and server-mode (publisher-mediated settlement).

Use this tool when:
- You need to access content behind a paywall
- A URL returns HTTP 402 Payment Required
- The user asks you to fetch or read a paid article

Input:
- url (required): The full URL to fetch (http:// or https://)
- maxPrice (optional): Maximum USDC willing to pay (e.g., "0.10" for 10 cents).
  ${AMOUNT_FORMAT_DOC} An empty string means no price cap.

Returns JSON with:
- ok: true/false
- content: The fetched HTML/text content (on success)
- payment: Payment details including amount, txHash, network (if payment was made)
- error: Error code and message (on failure)

Common failures:
- budget_exceeded: Spending limit reached. User needs to increase budget.
- max_price_exceeded: Price is above maxPrice. Do not retry with the same maxPrice.
- no_wallet: No wallet configured. User needs to run "paperwall wallet create".
- no_balance: Not enough USDC on any network that both the site accepts and the user allows. Nothing
  was charged. User needs to add funds or, if the message names a preferred network, may change it.
- no_budget: No budget set and no maxPrice given. Provide maxPrice or ask user to set budget.
- payment_not_accepted: The payment service refused the payment and reported that nothing was
  charged. Do not retry automatically; only a temporary refusal may pass later.
- settle_failed, payment_error: The payment may have gone through. Do not retry; ask the user to
  check the wallet's balance or transactions before paying again.
- no_viable_network: No offered network can be used, or the publisher has no wallet there. Not retryable.
- unsupported_network: The site does not accept the network the user requires (--network or
  PAPERWALL_NETWORK) or the preferred one when it is the only one allowed, or the required network
  is unknown. Do not retry; ask the user to change the setting.
- invalid_network_preference: Stored network preference (~/.paperwall/network.json) is invalid, so all
  payments are refused. Not retryable; ask the user to run "paperwall network prefer <${NETWORK_FAMILIES.join('|')}>"
  or "paperwall network reset".
- invalid_url: URL is not an absolute http:// or https:// URL. Not retryable; fix the input.
- invalid_max_price: maxPrice is not a valid amount. Not retryable; fix the input.
- invalid_budget: Stored budget (~/.paperwall/budget.json) has a malformed limit, so all payments
  are refused. Not retryable; ask the user to replace the limit named in invalidKeys with
  set_budget or "paperwall budget set" (if invalidKeys is ["budget.json"], to repair or delete the file).

Amounts are in USDC (1 USDC = $1 USD). Typical article costs: $0.01 - $0.10.`,
    {
      url: z.string().url().describe(
        'The URL to fetch. Supports HTTP 402, client-mode, and server-mode x402 payment flows.',
      ),
      maxPrice: z.string().optional().describe(
        'Maximum USDC amount willing to pay (e.g., "0.10" for 10 cents). ' +
        `${AMOUNT_FORMAT_DOC} ` +
        'If omitted or empty, only the stored budget limits apply.',
      ),
    },
    {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    async ({ url, maxPrice }): Promise<CallToolResult> => {
      try {
        log(`fetch_url: ${url}${maxPrice ? ` (maxPrice: ${maxPrice})` : ''}`);

        const result = await orchestrateFetch({
          url,
          maxPrice,
          agentId: null,
          requestSource: 'mcp',
          authTtl: 0,
        });

        if (result.ok) {
          return {
            content: [{
              type: 'text' as const,
              text: JSON.stringify({
                ok: true,
                url,
                statusCode: 200,
                contentType: result.contentType,
                content: result.content,
                payment: result.payment,
                receipt: { id: result.receipt.id, ap2Stage: result.receipt.ap2Stage },
              }),
            }],
          };
        }

        // invalidKeys is only set for "invalid_budget" (JSON.stringify drops it otherwise)
        return toolError(result.error, result.message, { url, invalidKeys: result.invalidKeys });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        log(`fetch_url error: ${message}`);

        if (message.includes('No wallet configured')) {
          return toolError('no_wallet', 'No wallet configured. Run: paperwall wallet create');
        }

        return toolError('network_error', `Failed to fetch: ${message}`, { url });
      }
    },
  );
}

function registerSetBudget(server: McpServer): void {
  server.tool(
    'set_budget',
    `Set spending limits for Paperwall payments. At least one limit must be provided.
Limits persist across sessions in ~/.paperwall/budget.json.

Input:
- perRequest (optional): Max USDC per single payment (e.g., "0.10")
- daily (optional): Max USDC per day, resets at midnight UTC (e.g., "5.00")
- total (optional): Max USDC lifetime, never resets (e.g., "50.00")

Amounts: ${AMOUNT_FORMAT_DOC} "0" blocks all paid requests. Omit a parameter to keep
its current value; an empty string is rejected (same as the CLI).

Failures (not retryable, fix the input):
- invalid_input: no limit given, or a limit is not a valid amount (the message names the parameter).
- invalid_budget: the stored budget has a malformed limit this call does not replace;
  include that limit in the call to overwrite it. If invalidKeys is ["budget.json"], the
  file is unreadable: ask the user to repair or delete it.

Use this when the user wants to control spending or before using fetch_url for the first time.`,
    {
      perRequest: z.string().optional().describe(
        'Maximum USDC per single payment (e.g., "0.10"). Prevents any individual payment above this. ' +
        AMOUNT_FORMAT_DOC,
      ),
      daily: z.string().optional().describe(
        'Maximum USDC to spend per day (e.g., "5.00"). Resets at midnight UTC. ' + AMOUNT_FORMAT_DOC,
      ),
      total: z.string().optional().describe(
        'Maximum USDC to spend lifetime (e.g., "50.00"). Never resets. ' + AMOUNT_FORMAT_DOC,
      ),
    },
    {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async ({ perRequest, daily, total }): Promise<CallToolResult> => {
      try {
        // An empty string is a provided (invalid) value, not "omitted" — same rule as the CLI
        const partial: Partial<BudgetConfig> = { perRequestMax: perRequest, dailyMax: daily, totalMax: total };
        if (Object.values(partial).every((value) => value === undefined)) {
          return toolError('invalid_input', 'At least one limit must be provided: perRequest, daily, or total');
        }

        // setBudget validates every provided limit before writing anything
        const result = setBudget(partial);
        log(`set_budget: ${JSON.stringify(result)}`);

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              ok: true,
              budget: {
                perRequest: result.perRequestMax ?? null,
                daily: result.dailyMax ?? null,
                total: result.totalMax ?? null,
              },
              message: 'Budget updated successfully',
            }),
          }],
        };
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        log(`set_budget error: ${message}`);

        if (error instanceof InvalidBudgetAmountError) {
          return toolError(
            'invalid_input',
            `Invalid ${SET_BUDGET_PARAMS[error.key]} amount ${JSON.stringify(error.value)}: ${USDC_AMOUNT_FORMAT_HINT}`,
          );
        }
        if (error instanceof InvalidStoredBudgetError) {
          return toolError('invalid_budget', message, { invalidKeys: error.invalidKeys });
        }

        return toolError('budget_error', message);
      }
    },
  );
}

/**
 * Build an isError tool result carrying the standard JSON error shape.
 */
function toolError(
  error: string,
  message: string,
  extra: Readonly<Record<string, unknown>> = {},
): CallToolResult {
  return {
    isError: true,
    content: [{
      type: 'text' as const,
      text: JSON.stringify({ ok: false, error, message, ...extra }),
    }],
  };
}
