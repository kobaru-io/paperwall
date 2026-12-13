import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { orchestrateFetch } from '../server/request-orchestrator.js';
import { setBudget, isValidUsdcAmount, USDC_AMOUNT_FORMAT_HINT, InvalidStoredBudgetError } from '../budget.js';
import type { BudgetConfig } from '../budget.js';
import { log } from '../logger.js';

// -- Types ---

/**
 * Accepted USDC amount format, shown in tool and parameter descriptions.
 * Validation itself is done by isValidUsdcAmount (single source of truth) in
 * the handlers / payment engine, so failures come back as the documented JSON
 * error codes instead of a generic schema-validation error.
 */
const AMOUNT_FORMAT_DOC =
  'Plain decimal USDC string with at most 6 decimal places (e.g. "0.05", "5", "0"). ' +
  'Rejected: signs, spaces, exponents, hex, ".5", "5.", more than 6 decimals.';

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
- no_budget: No budget set and no maxPrice given. Provide maxPrice or ask user to set budget.
- invalid_url: URL is not an absolute http:// or https:// URL. Not retryable; fix the input.
- invalid_max_price: maxPrice is not a valid amount. Not retryable; fix the input.
- invalid_budget: Stored budget (~/.paperwall/budget.json) has a malformed limit, so all payments
  are refused. Not retryable; ask the user to replace it with set_budget or "paperwall budget set".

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

        return {
          isError: true,
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              ok: false,
              error: result.error,
              message: result.message,
              url,
            }),
          }],
        };
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        log(`fetch_url error: ${message}`);

        if (message.includes('No wallet configured')) {
          return {
            isError: true,
            content: [{
              type: 'text' as const,
              text: JSON.stringify({
                ok: false,
                error: 'no_wallet',
                message: 'No wallet configured. Run: paperwall wallet create',
              }),
            }],
          };
        }

        return {
          isError: true,
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              ok: false,
              error: 'network_error',
              message: `Failed to fetch: ${message}`,
              url,
            }),
          }],
        };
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
  include that limit in the call to overwrite it.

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
        const limits: ReadonlyArray<readonly [param: string, key: keyof BudgetConfig, value: string | undefined]> = [
          ['perRequest', 'perRequestMax', perRequest],
          ['daily', 'dailyMax', daily],
          ['total', 'totalMax', total],
        ];
        const partial: Record<string, string> = {};

        // Validate every provided limit before writing anything. An empty string
        // is a provided (invalid) value, not "omitted" — same rule as the CLI.
        for (const [param, key, value] of limits) {
          if (value === undefined) continue;
          if (!isValidUsdcAmount(value)) {
            return toolError('invalid_input', `Invalid ${param} amount ${JSON.stringify(value)}: ${USDC_AMOUNT_FORMAT_HINT}`);
          }
          partial[key] = value;
        }

        if (Object.keys(partial).length === 0) {
          return {
            isError: true,
            content: [{
              type: 'text' as const,
              text: JSON.stringify({
                ok: false,
                error: 'invalid_input',
                message: 'At least one limit must be provided: perRequest, daily, or total',
              }),
            }],
          };
        }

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

        if (error instanceof InvalidStoredBudgetError) {
          return toolError('invalid_budget', message, { invalidKeys: error.invalidKeys });
        }

        return {
          isError: true,
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              ok: false,
              error: 'budget_error',
              message,
            }),
          }],
        };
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
