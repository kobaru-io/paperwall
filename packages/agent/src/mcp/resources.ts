import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAddress } from '../wallet.js';
import { getNetworkBalances } from '../balances.js';
import { readPaymentNetworks } from '../payment-networks.js';
import { readStoredBudget, smallestToUsdc, usdcToSmallest, describeInvalidBudget } from '../budget.js';
import { getTodayTotal, getLifetimeTotal, getRecent } from '../history.js';
import { getNetwork } from '../networks.js';
import { readJsonFile } from '../storage.js';
import { log } from '../logger.js';

import type { WalletFile } from '../wallet.js';

// -- Public API ---

export function registerResources(server: McpServer): void {
  registerWalletInfo(server);
  registerWalletBalance(server);
  registerBudgetStatus(server);
  registerPaymentHistory(server);
}

// -- Internal Helpers ---

function registerWalletInfo(server: McpServer): void {
  server.resource(
    'wallet-info',
    'paperwall://wallet/info',
    {
      description: 'Paperwall wallet address, and the network recorded with it, which does not choose where payments go',
      mimeType: 'application/json',
    },
    async () => {
      try {
        const address = await getAddress();
        const wallet = readJsonFile<WalletFile>('wallet.json');
        const networkId = wallet?.networkId ?? 'eip155:324705682';

        let networkName = networkId;
        try {
          const config = getNetwork(networkId);
          networkName = config.name;
        } catch {
          // Unknown network — use raw ID
        }

        return {
          contents: [{
            uri: 'paperwall://wallet/info',
            mimeType: 'application/json',
            text: JSON.stringify({
              address,
              network: networkId,
              networkName,
            }),
          }],
        };
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        log(`wallet-info error: ${message}`);
        return {
          contents: [{
            uri: 'paperwall://wallet/info',
            mimeType: 'application/json',
            text: JSON.stringify({
              error: 'no_wallet',
              message: message.includes('No wallet')
                ? 'No wallet configured. Run: paperwall wallet create'
                : message,
            }),
          }],
        };
      }
    },
  );
}

function registerWalletBalance(server: McpServer): void {
  server.resource(
    'wallet-balance',
    'paperwall://wallet/balance',
    {
      description: 'Current USDC balance on each network that payments can use, in the order they are tried. '
        + 'A network with "error" did not answer: its balance is unknown, not zero. '
        + '"warning" is present when every payment is refused, and says how to fix it',
      mimeType: 'application/json',
    },
    async () => {
      let warning: string | undefined;
      try {
        // The address comes first, so that a missing wallet is not reported as a network failure
        const address = await getAddress();
        const { order, refusal } = readPaymentNetworks();
        if (refusal) warning = `Every payment is refused now. ${refusal.message}`;
        const balances = await getNetworkBalances(order);

        return {
          contents: [{
            uri: 'paperwall://wallet/balance',
            mimeType: 'application/json',
            text: JSON.stringify({
              address,
              currency: 'USDC',
              networks: balances.map(({ network, name, testnet, ...result }) => ({
                network,
                name,
                testnet,
                ...(result.error ? { error: result.error } : { balance: result.balanceFormatted }),
              })),
              warning,
            }),
          }],
        };
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        const errorCode = message.includes('No wallet') ? 'no_wallet' : 'rpc_error';
        log(`wallet-balance error: ${message}`);
        return {
          contents: [{
            uri: 'paperwall://wallet/balance',
            mimeType: 'application/json',
            text: JSON.stringify({
              error: errorCode,
              message: errorCode === 'no_wallet'
                ? 'No wallet configured. Run: paperwall wallet create'
                : `Failed to query balance: ${message}`,
              warning,
            }),
          }],
        };
      }
    },
  );
}

function registerBudgetStatus(server: McpServer): void {
  server.resource(
    'budget-status',
    'paperwall://budget/status',
    {
      description: 'Current budget limits, daily spending, and lifetime spending',
      mimeType: 'application/json',
    },
    async () => {
      const { budget, invalid } = readStoredBudget();

      if (budget === null && invalid.length === 0) {
        return {
          contents: [{
            uri: 'paperwall://budget/status',
            mimeType: 'application/json',
            text: JSON.stringify({
              configured: false,
              message: 'No budget configured. Use the set_budget tool or run: paperwall budget set',
            }),
          }],
        };
      }

      const todaySmallest = getTodayTotal();
      const lifetimeSmallest = getLifetimeTotal();
      const todayUsdc = smallestToUsdc(todaySmallest);
      const lifetimeUsdc = smallestToUsdc(lifetimeSmallest);

      // budget.json exists but is unreadable, not an object or has a malformed
      // limit: every payment is blocked, so report it, don't compute "remaining"
      if (budget === null) {
        return {
          contents: [{
            uri: 'paperwall://budget/status',
            mimeType: 'application/json',
            text: JSON.stringify({
              configured: true,
              valid: false,
              error: 'invalid_budget',
              message: describeInvalidBudget(invalid),
              invalidKeys: invalid.map((entry) => entry.key),
              spending: {
                today: todayUsdc,
                lifetime: lifetimeUsdc,
              },
            }),
          }],
        };
      }

      const dailyRaw = budget.dailyMax !== undefined
        ? BigInt(usdcToSmallest(budget.dailyMax)) - BigInt(todaySmallest)
        : null;
      const dailyRem = dailyRaw !== null
        ? smallestToUsdc((dailyRaw < 0n ? 0n : dailyRaw).toString())
        : null;

      const totalRaw = budget.totalMax !== undefined
        ? BigInt(usdcToSmallest(budget.totalMax)) - BigInt(lifetimeSmallest)
        : null;
      const totalRem = totalRaw !== null
        ? smallestToUsdc((totalRaw < 0n ? 0n : totalRaw).toString())
        : null;

      return {
        contents: [{
          uri: 'paperwall://budget/status',
          mimeType: 'application/json',
          text: JSON.stringify({
            configured: true,
            limits: {
              perRequest: budget.perRequestMax ?? null,
              daily: budget.dailyMax ?? null,
              total: budget.totalMax ?? null,
            },
            spending: {
              today: todayUsdc,
              lifetime: lifetimeUsdc,
            },
            remaining: {
              daily: dailyRem,
              total: totalRem,
            },
          }),
        }],
      };
    },
  );
}

function registerPaymentHistory(server: McpServer): void {
  server.resource(
    'payment-history',
    'paperwall://history/recent',
    {
      description: 'Last 20 payment transactions',
      mimeType: 'application/json',
    },
    async () => {
      const entries = getRecent(20);

      const formatted = entries.map((entry) => ({
        ts: entry.ts,
        url: entry.url,
        amount: entry.amount,
        amountFormatted: smallestToUsdc(entry.amount),
        asset: entry.asset,
        network: entry.network,
        txHash: entry.txHash,
        mode: entry.mode,
        status: entry.status,
        error: entry.error,
      }));

      return {
        contents: [{
          uri: 'paperwall://history/recent',
          mimeType: 'application/json',
          text: JSON.stringify({
            count: formatted.length,
            entries: formatted,
          }),
        }],
      };
    },
  );
}
