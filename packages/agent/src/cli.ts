import { Command } from 'commander';
import { createWallet, importWallet, getAddress, getBalance, getKeyStorage, migrateToKeychain, migrateToFile } from './wallet.js';
import { EncryptionModeDetector } from './modes.js';
import type { EncryptionModeName } from './modes.js';
import { setBudget, readStoredBudget, smallestToUsdc, usdcToSmallest, USDC_AMOUNT_FORMAT_HINT, describeInvalidBudget, InvalidStoredBudgetError, InvalidBudgetAmountError } from './budget.js';
import type { BudgetConfig, BudgetLimitKey } from './budget.js';
import { getRecent, getSpendingTotals } from './history.js';
import { readJsonFile } from './storage.js';
import { outputJson, outputError } from './output.js';
import { getNetwork, getAllNetworks, isTestnet, resolveRequiredNetwork, isNetworkFamily, NETWORK_FAMILIES } from './networks.js';
import { readNetworkPreference, setNetworkPreference, clearNetworkPreference, describeInvalidNetworkPreference } from './network-preference.js';
import { orderNetworks } from './network-selector.js';
import { fetchWithPayment, flushPendingSettlements } from './payment-engine.js';
import { VERSION } from './version.js';

import type { WalletFile } from './wallet.js';

// -- Constants ---

/** Largest delay setTimeout honours; above it Node fires the timer after 1 ms. */
const MAX_TIMEOUT_MS = 2_147_483_647;

/** `budget set` flag for each budget.json limit key, for error messages. */
const BUDGET_SET_FLAGS: Readonly<Record<BudgetLimitKey, string>> = {
  perRequestMax: '--per-request',
  dailyMax: '--daily',
  totalMax: '--total',
};

// -- Internal Helpers ---

function handleError(
  error: unknown,
  defaultCode: string,
  exitCode: number,
  walletCheck?: boolean,
): void {
  const message = error instanceof Error ? error.message : String(error);
  if (walletCheck && message.includes('No wallet')) {
    outputError('no_wallet', message, 3);
  } else {
    outputError(defaultCode, message, exitCode);
  }
}

/**
 * Run a `network` command, then print what applies to payments. PAPERWALL_NETWORK
 * is checked first, so that a command that fails never changes the preference.
 */
function runNetworkCommand(failureCode: string, change?: () => void): void {
  let required: string | undefined;
  try {
    required = resolveRequiredNetwork();
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    const message = `PAPERWALL_NETWORK blocks every payment without --network (${reason}). `
      + `Unset it or use one of: ${[...getAllNetworks().keys()].join(', ')}`;
    outputError('unsupported_network', message, getExitCode('unsupported_network'));
    return;
  }

  try {
    change?.();
    outputNetworkStatus(required);
  } catch (error: unknown) {
    handleError(error, failureCode, 1);
  }
}

function outputNetworkStatus(required: string | undefined): void {
  const stored = readNetworkPreference();
  const warning = stored.status === 'invalid' ? describeInvalidNetworkPreference(stored.problem) : undefined;
  // A required network still pays with an invalid preference, because it is not read
  if (warning && !required) {
    outputError('invalid_network_preference', warning, getExitCode('invalid_network_preference'));
    return;
  }

  const preference = stored.status === 'valid' ? stored.preference : undefined;
  outputJson({
    ok: true,
    preferred: preference?.order ?? [],
    fallback: preference?.fallback ?? true,
    required: required ?? null,
    order: required ? [required] : orderNetworks(preference),
    warning,
  });
}

/** Say which networks `serve` pays on now. The preference can change while it runs. */
function describeServedNetwork(required: string | undefined): string {
  if (required) return required;
  const stored = readNetworkPreference();
  if (stored.status === 'absent') return 'automatic';
  if (stored.status === 'invalid') {
    return `none, payments are refused. ${describeInvalidNetworkPreference(stored.problem)}`;
  }
  const { order, fallback } = stored.preference;
  return fallback ? `automatic, ${order.join(', ')} preferred` : `${order.join(', ')} only`;
}

// -- Public API ---

export function buildProgram(): Command {
  const program = new Command();

  program
    .name('paperwall')
    .version(VERSION)
    .description('Paperwall agent CLI — x402 payment wallet for AI agents');

  // ── Wallet commands ──────────────────────────────────────────

  const wallet = program
    .command('wallet')
    .description('Wallet management commands');

  wallet
    .command('create')
    .description('Generate a new encrypted wallet')
    .option('-n, --network <caip2>', 'Default network (CAIP-2)', 'eip155:324705682')
    .option('-f, --force', 'Overwrite existing wallet')
    .option('--keychain', 'Store private key in OS keychain')
    .action(async (options: { network: string; force?: boolean; keychain?: boolean }) => {
      try {
        const result = await createWallet({ network: options.network, force: options.force, keychain: options.keychain });
        const walletFile = readJsonFile<WalletFile>('wallet.json');
        const keyStorage = walletFile ? getKeyStorage(walletFile) : 'file';
        outputJson({
          ok: true,
          address: result.address,
          network: result.network,
          storagePath: result.storagePath,
          keyStorage,
        });
      } catch (error: unknown) {
        handleError(error, 'wallet_create_failed', 1);
      }
    });

  wallet
    .command('import')
    .description('Import an existing private key')
    .requiredOption('-k, --key <hex>', 'Private key (0x-prefixed hex)')
    .option('-n, --network <caip2>', 'Default network (CAIP-2)', 'eip155:324705682')
    .option('-f, --force', 'Overwrite existing wallet')
    .option('--keychain', 'Store private key in OS keychain')
    .action(async (options: { key: string; network: string; force?: boolean; keychain?: boolean }) => {
      try {
        const result = await importWallet(options.key, { network: options.network, force: options.force, keychain: options.keychain });
        const walletFile = readJsonFile<WalletFile>('wallet.json');
        const keyStorage = walletFile ? getKeyStorage(walletFile) : 'file';
        outputJson({
          ok: true,
          address: result.address,
          network: result.network,
          storagePath: result.storagePath,
          keyStorage,
        });
      } catch (error: unknown) {
        handleError(error, 'wallet_import_failed', 1);
      }
    });

  wallet
    .command('balance')
    .description('Show USDC balance across all supported networks')
    .option('-n, --network <caip2>', 'Query specific network only')
    .option('--json', 'Output as JSON')
    .action(async (options: { network?: string; json?: boolean }) => {
      try {
        if (options.network) {
          // Single-network mode (backward compatible)
          const result = await getBalance(options.network);
          const networkConfig = getNetwork(result.network);
          if (options.json) {
            outputJson({
              ok: true,
              address: result.address,
              balanceFormatted: result.balanceFormatted,
              asset: result.asset,
              network: `${networkConfig.name} (${result.network})`,
            });
          } else {
            console.log('');
            console.log(`  Balance:  ${result.balanceFormatted} ${result.asset}`);
            console.log(`  Address:  ${result.address}`);
            console.log(`  Network:  ${networkConfig.name} (${result.network})`);
            console.log('');
          }
          return;
        }

        // Multi-network mode: show balances across all supported networks
        const allNetworks = getAllNetworks();
        const networkIds = [...allNetworks.keys()];

        // Fetch address first
        const address = await getAddress();

        // Fetch balances in parallel
        const balanceResults = await Promise.allSettled(
          networkIds.map((networkId) => getBalance(networkId)),
        );

        interface NetworkBalance {
          readonly networkId: string;
          readonly name: string;
          readonly balanceFormatted: string;
          readonly balance: string;
          readonly isTest: boolean;
        }

        const networkBalances: NetworkBalance[] = [];
        for (let i = 0; i < networkIds.length; i++) {
          const networkId = networkIds[i];
          if (!networkId) continue;
          const result = balanceResults[i];
          const networkConfig = allNetworks.get(networkId);
          if (!networkConfig) continue;

          if (result?.status === 'fulfilled') {
            networkBalances.push({
              networkId,
              name: networkConfig.name,
              balanceFormatted: result.value.balanceFormatted,
              balance: result.value.balance,
              isTest: isTestnet(networkId),
            });
          } else {
            networkBalances.push({
              networkId,
              name: networkConfig.name,
              balanceFormatted: '0.00',
              balance: '0',
              isTest: isTestnet(networkId),
            });
          }
        }

        if (options.json) {
          outputJson({
            ok: true,
            address,
            networks: networkBalances.map((nb) => ({
              networkId: nb.networkId,
              name: nb.name,
              balanceFormatted: nb.balanceFormatted,
              balance: nb.balance,
              testnet: nb.isTest,
            })),
          });
        } else {
          console.log('');
          console.log(`  Wallet: ${address}`);
          console.log('');
          console.log('  Network              Balance');
          console.log('  ' + '\u2500'.repeat(38));
          let totalSmallest = 0n;
          for (const nb of networkBalances) {
            const testTag = nb.isTest ? '  [TEST]' : '';
            const nameCol = nb.name.padEnd(20);
            console.log(`  ${nameCol} $${nb.balanceFormatted}${testTag}`);
            totalSmallest += BigInt(nb.balance);
          }
          console.log('  ' + '\u2500'.repeat(38));
          const totalFormatted = smallestToUsdc(totalSmallest.toString());
          console.log(`  ${'Total'.padEnd(20)} $${totalFormatted}`);
          console.log('');
        }
      } catch (error: unknown) {
        handleError(error, 'balance_error', 1, true);
      }
    });

  wallet
    .command('address')
    .description('Show wallet public address')
    .action(async () => {
      try {
        const address = await getAddress();
        outputJson({ ok: true, address });
      } catch (error: unknown) {
        handleError(error, 'address_error', 1, true);
      }
    });

  wallet
    .command('info')
    .description('Show wallet storage and encryption info')
    .option('--json', 'Output as JSON')
    .action(async (options: { json?: boolean }) => {
      try {
        const walletFile = readJsonFile<WalletFile>('wallet.json');
        if (!walletFile) {
          outputError('no_wallet', 'No wallet configured. Run: paperwall wallet create', 3);
          return;
        }
        const storage = getKeyStorage(walletFile);
        const encryptionMode = storage === 'keychain' ? null : (walletFile.encryptionMode ?? 'machine-bound');
        const networkConfig = getNetwork(walletFile.networkId);
        if (options.json) {
          outputJson({
            ok: true,
            address: walletFile.address,
            network: `${networkConfig.name} (${walletFile.networkId})`,
            keyStorage: storage,
            encryptionMode,
          });
        } else {
          console.log('');
          console.log(`  Address:     ${walletFile.address}`);
          console.log(`  Network:     ${networkConfig.name} (${walletFile.networkId})`);
          console.log(`  Key storage: ${storage === 'keychain' ? 'OS keychain' : 'encrypted file'}`);
          if (encryptionMode) {
            console.log(`  Encryption:  ${encryptionMode}`);
          }
          console.log('');
        }
      } catch (error: unknown) {
        handleError(error, 'wallet_info_failed', 1);
      }
    });

  // ── Wallet migrate commands ────────────────────────────────

  const migrate = wallet
    .command('migrate')
    .description('Migrate wallet between storage backends');

  migrate
    .command('to-keychain')
    .description('Move private key from encrypted file to OS keychain')
    .action(async () => {
      try {
        const result = await migrateToKeychain();
        outputJson({ ok: true, ...result });
      } catch (error: unknown) {
        handleError(error, 'migration_failed', 1);
      }
    });

  migrate
    .command('to-file')
    .description('Move private key from OS keychain to encrypted file')
    .option('--mode <name>', 'Encryption mode for file storage (machine-bound, password)', 'machine-bound')
    .action(async (options: { mode: string }) => {
      try {
        if (!EncryptionModeDetector.isValidMode(options.mode)) {
          outputError('invalid_mode', `Unknown encryption mode: "${options.mode}". Valid modes: machine-bound, password, env-injected`, 1);
          return;
        }
        const result = await migrateToFile(options.mode);
        outputJson({ ok: true, ...result });
      } catch (error: unknown) {
        handleError(error, 'migration_failed', 1);
      }
    });

  // ── Budget commands ──────────────────────────────────────────

  const budget = program
    .command('budget')
    .description('Budget management commands');

  budget
    .command('set')
    .description('Set spending limits')
    .option('--per-request <amount>', 'Max USDC per single payment')
    .option('--daily <amount>', 'Max USDC per UTC calendar day')
    .option('--total <amount>', 'Lifetime max USDC')
    .action((options: { perRequest?: string; daily?: string; total?: string }) => {
      try {
        const partial: Partial<BudgetConfig> = {
          perRequestMax: options.perRequest,
          dailyMax: options.daily,
          totalMax: options.total,
        };
        if (Object.values(partial).every((value) => value === undefined)) {
          outputError('invalid_args', 'At least one limit must be provided: --per-request, --daily, or --total', 1);
          return;
        }

        // setBudget validates every provided limit before writing anything
        const result = setBudget(partial);
        outputJson({ ok: true, budget: result });
      } catch (error: unknown) {
        if (error instanceof InvalidBudgetAmountError) {
          outputError('invalid_args', `Invalid ${BUDGET_SET_FLAGS[error.key]} amount "${error.value}": ${USDC_AMOUNT_FORMAT_HINT}`, 1);
          return;
        }
        if (error instanceof InvalidStoredBudgetError) {
          // Name the CLI flags that replace the malformed limits (the shared message names JSON keys)
          const flags = error.invalidKeys.flatMap((key) =>
            Object.hasOwn(BUDGET_SET_FLAGS, key) ? [BUDGET_SET_FLAGS[key as BudgetLimitKey]] : [],
          );
          const message = flags.length > 0
            ? `${error.message} Pass ${flags.join(', ')} to do so.`
            : error.message;
          outputJson({ ok: false, error: 'invalid_budget', message, invalidKeys: error.invalidKeys });
          process.stderr.write(`[paperwall] Error: ${message}\n`);
          process.exit(getExitCode('invalid_budget'));
          return;
        }
        handleError(error, 'budget_set_failed', 1);
      }
    });

  budget
    .command('status')
    .description('Show budget status and spending summary')
    .action(() => {
      try {
        const { raw, budget: budgetConfig, invalid } = readStoredBudget();

        if (budgetConfig === null && invalid.length === 0) {
          outputJson({
            ok: false,
            error: 'no_budget',
            message: 'No budget configured. Run: paperwall budget set',
          });
          return;
        }

        const totals = getSpendingTotals();

        const todayUsdc = smallestToUsdc(totals.today);
        const totalUsdc = smallestToUsdc(totals.lifetime);

        // budget.json exists but is unreadable, not an object (0, false, "", [] ...)
        // or has a malformed limit: every payment is blocked (fail closed), so
        // report it instead of computing "remaining" from it.
        if (budgetConfig === null) {
          outputJson({
            ok: false,
            error: 'invalid_budget',
            message: describeInvalidBudget(invalid),
            invalidKeys: invalid.map((entry) => entry.key),
            budget: raw,
            spent: {
              today: todayUsdc,
              total: totalUsdc,
              transactionCount: totals.count,
            },
          });
          process.exitCode = getExitCode('invalid_budget');
          return;
        }

        // Compute remaining for daily and total (clamped to 0)
        const dailyRaw = budgetConfig.dailyMax !== undefined
          ? BigInt(usdcToSmallest(budgetConfig.dailyMax)) - BigInt(totals.today)
          : null;
        const dailyRemaining = dailyRaw !== null
          ? smallestToUsdc((dailyRaw < 0n ? 0n : dailyRaw).toString())
          : undefined;

        const totalRaw = budgetConfig.totalMax !== undefined
          ? BigInt(usdcToSmallest(budgetConfig.totalMax)) - BigInt(totals.lifetime)
          : null;
        const totalRemaining = totalRaw !== null
          ? smallestToUsdc((totalRaw < 0n ? 0n : totalRaw).toString())
          : undefined;

        outputJson({
          ok: true,
          budget: budgetConfig,
          spent: {
            today: todayUsdc,
            total: totalUsdc,
            transactionCount: totals.count,
          },
          remaining: {
            daily: dailyRemaining ?? '0.00',
            total: totalRemaining ?? '0.00',
          },
        });
      } catch (error: unknown) {
        handleError(error, 'budget_status_failed', 1);
      }
    });

  // ── Network commands ─────────────────────────────────────────

  const network = program
    .command('network')
    .description('Preferred network commands');

  network
    .command('prefer')
    .description('Pay on a network family first, when the site accepts it and it has balance')
    .argument('<family>', `Network family (${NETWORK_FAMILIES.join(', ')})`)
    .option('--no-fallback', 'Never pay on another family')
    .action((family: string, options: { fallback: boolean }) => {
      if (!isNetworkFamily(family)) {
        outputError('invalid_args', `Unknown network family "${family}": expected one of ${NETWORK_FAMILIES.join(', ')}`, 1);
        return;
      }
      runNetworkCommand('network_prefer_failed', () => {
        setNetworkPreference([family], options.fallback);
      });
    });

  network
    .command('status')
    .description('Show the networks payments may use, best first')
    .action(() => runNetworkCommand('network_status_failed'));

  network
    .command('reset')
    .description('Go back to the automatic choice')
    .action(() => runNetworkCommand('network_reset_failed', clearNetworkPreference));

  // ── History command ──────────────────────────────────────────

  program
    .command('history')
    .description('Show payment history')
    .option('--last <count>', 'Show only last N entries', '20')
    .action((options: { last: string }) => {
      try {
        if (!/^\d+$/.test(options.last)) {
          outputError('invalid_args', `Invalid --last count "${options.last}": expected a non-negative integer`, 1);
          return;
        }
        const count = Number(options.last);
        const totals = getSpendingTotals();
        const entries = getRecent(count);

        const payments = entries.map((entry) => ({
          timestamp: entry.ts,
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

        outputJson({
          ok: true,
          payments,
          total: totals.count,
        });
      } catch (error: unknown) {
        handleError(error, 'history_error', 1);
      }
    });

  // ── Fetch command ───────────────────────────────────────────

  program
    .command('fetch')
    .description('Fetch URL with automatic x402 payment handling')
    .argument('<url>', 'URL to fetch (http:// or https://)')
    .option('-m, --max-price <amount>', 'Maximum USDC to pay per request')
    .option('-n, --network <caip2>', 'Pay only on this network (CAIP-2)')
    .option('-t, --timeout <ms>', 'Request timeout in milliseconds', '30000')
    .option('--no-optimistic', 'Wait for settlement before returning content (overrides PAPERWALL_OPTIMISTIC)')
    .action(async (url: string, options: { maxPrice?: string; network?: string; timeout: string; optimistic: boolean }, command: Command) => {
      try {
        // Commander always sets `optimistic` (true by default), so only forward it
        // when --no-optimistic was actually passed; otherwise fetchWithPayment
        // falls back to PAPERWALL_OPTIMISTIC, then to true.
        const optimisticFromFlag = command.getOptionValueSource('optimistic') === 'cli'
          ? options.optimistic
          : undefined;
        if (!/^\d+$/.test(options.timeout) || Number(options.timeout) <= 0 || Number(options.timeout) > MAX_TIMEOUT_MS) {
          outputError('invalid_args', `Invalid --timeout "${options.timeout}": expected a positive integer number of milliseconds (at most ${MAX_TIMEOUT_MS})`, 1);
          return;
        }
        const result = await fetchWithPayment(url, {
          maxPrice: options.maxPrice,
          network: options.network,
          timeout: Number(options.timeout),
          optimistic: optimisticFromFlag,
        });

        if (result.ok) {
          outputJson(result);
        } else {
          // Determine exit code based on error type
          const exitCode = getExitCode(result.error);
          outputJson(result);
          if (exitCode !== 0) {
            process.exitCode = exitCode;
          }
        }

        // Wait for any background optimistic settlements before exiting
        await flushPendingSettlements();
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        outputError('unexpected_error', message, 1);
      }
    });

  // ── Serve command (A2A server) ────────────────────────────────

  program
    .command('serve')
    .description('Start A2A server for agent-to-agent communication')
    .option('-p, --port <number>', 'listening port')
    .option('-H, --host <string>', 'listening interface')
    .option('-n, --network <caip2>', 'pay only on this network (CAIP-2)')
    .option('-t, --auth-ttl <seconds>', 'authorization TTL in seconds')
    .action(
      async (options: {
        port?: string;
        host?: string;
        network?: string;
        authTtl?: string;
      }) => {
        try {
          const { resolvePrivateKey, getAddress: getWalletAddress } =
            await import('./wallet.js');
          await resolvePrivateKey();
          const address = await getWalletAddress();

          const { resolveServerConfig } = await import(
            './server/config.js'
          );
          const { createServer } = await import('./server/index.js');

          const config = resolveServerConfig(options);
          const { url, httpServer } = await createServer({
            port: config.port,
            host: config.host,
            networks: config.network ? [config.network] : [...getAllNetworks().keys()],
            network: config.network,
            accessKeys: config.accessKeys,
            authTtl: config.authTtl,
          });

          console.error(`[paperwall] A2A Server started`);
          console.error(`[paperwall]   URL: ${url}`);
          console.error(
            `[paperwall]   Discovery: ${url}/.well-known/agent-card.json`,
          );
          console.error(`[paperwall]   Receipts: ${url}/receipts`);
          console.error(`[paperwall]   Wallet: ${address}`);
          console.error(`[paperwall]   Network: ${describeServedNetwork(config.network)}`);
          console.error(`[paperwall]   Auth TTL: ${config.authTtl}s`);
          console.error(
            `[paperwall]   Access control: ${config.accessKeys.length > 0 ? `${config.accessKeys.length} key(s)` : 'open'}`,
          );

          const shutdown = () => {
            console.error('\n[paperwall] Shutting down...');
            httpServer.close(() => {
              // A payment still being settled must reach the history
              void flushPendingSettlements().then(() => {
                console.error('[paperwall] Server stopped.');
                process.exit(0);
              });
            });
            setTimeout(() => process.exit(1), 30000).unref();
          };

          process.on('SIGTERM', shutdown);
          process.on('SIGINT', shutdown);
        } catch (error: unknown) {
          handleError(error, 'server_error', 1, true);
        }
      },
    );

  // ── MCP server command ──────────────────────────────────────

  program
    .command('mcp')
    .description('Start MCP server for AI assistant integration (stdio transport)')
    .option('-n, --network <caip2>', 'Pay only on this network (CAIP-2)')
    .action(
      async (options: { network?: string }) => {
        try {
          const { resolvePrivateKey } = await import('./wallet.js');
          await resolvePrivateKey();

          // Throws if the flag or PAPERWALL_NETWORK is unsupported
          const network = resolveRequiredNetwork(options.network);
          if (network) {
            process.env['PAPERWALL_NETWORK'] = network;
          }

          const { startMcpServer } = await import('./mcp/index.js');
          await startMcpServer();
        } catch (error: unknown) {
          handleError(error, 'mcp_error', 1, true);
        }
      },
    );

  // ── Setup command ──────────────────────────────────────────────

  program
    .command('setup')
    .description('Interactive setup wizard (AI client, wallet, budget)')
    .option('--skip-wallet', 'Skip wallet setup')
    .option('--skip-budget', 'Skip budget setup')
    .option('--skip-ai', 'Skip AI client integration')
    .option('-f, --force', 'Re-run setup even if already configured')
    .action(async (options: { skipWallet?: boolean; skipBudget?: boolean; skipAi?: boolean; force?: boolean }) => {
      try {
        const { runSetup } = await import('./setup.js');
        await runSetup(options);
      } catch (error: unknown) {
        handleError(error, 'setup_failed', 1);
      }
    });

  // ── Demo command ───────────────────────────────────────────────

  program
    .command('demo')
    .description('Run AP2 lifecycle demo against a Paperwall A2A server')
    .requiredOption('-s, --server <url>', 'Paperwall server URL')
    .option('-a, --articles <urls...>', 'Article URLs to fetch')
    .option('-k, --agent-key <key>', 'Agent authentication key')
    .option('-v, --verbose', 'Show detailed AP2 stage output')
    .action(
      async (options: {
        server: string;
        articles?: string[];
        agentKey?: string;
        verbose?: boolean;
      }) => {
        try {
          const { runDemo } = await import('./server/demo-client.js');
          await runDemo(options);
        } catch (error: unknown) {
          handleError(error, 'demo_error', 1);
        }
      },
    );

  return program;
}

/**
 * Map error codes to exit codes per API spec.
 */
function getExitCode(errorCode: string): number {
  switch (errorCode) {
    case 'budget_exceeded':
    case 'max_price_exceeded':
    case 'unsupported_network':
    case 'no_budget':
    // Malformed budget.json: payment refused until the user fixes the config,
    // so retrying is pointless (2), and it is not a wallet problem (3)
    case 'invalid_budget':
    // Same for a malformed network.json
    case 'invalid_network_preference':
      return 2;
    case 'no_wallet':
    case 'decrypt_failed':
      return 3;
    default:
      return 1;
  }
}

// Only parse when run directly (not imported in tests).
// Resolve symlinks so `paperwall` (a symlink to dist/cli.js) is detected.
import { realpathSync } from 'node:fs';
const resolvedArgv = process.argv[1] ? realpathSync(process.argv[1]) : '';
const isDirectRun = resolvedArgv.endsWith('cli.ts') || resolvedArgv.endsWith('cli.js');

if (isDirectRun) {
  const program = buildProgram();
  program.parseAsync().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    outputError('unexpected_error', message, 1);
  });
}
