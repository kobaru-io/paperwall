import { describe, it, expect } from 'vitest';
import {
  usePublisherKeyBackend, json, BASE, FACILITATOR, PUBLISHER_KEY, SKALE, USDC, WALLET_A, WALLET_B,
} from './__tests__/helpers/publisher-key-backend.js';

describe('fetchWithPayment with a publisher key: wallets', () => {
  const { backend, requests, signed, pay, paid } = usePublisherKeyBackend();

  it('pays the registered wallet when the page has only the key', async () => {
    const result = await pay();

    expect(result).toMatchObject({ ok: true, payment: { payTo: WALLET_A, network: SKALE } });
    expect(paid()).toEqual([[SKALE, WALLET_A]]);
    expect(requests).toEqual([`${FACILITATOR}/supported`, `${FACILITATOR}/settle`]);
  });

  it('checksums the registered wallet', async () => {
    backend.wallets = { [SKALE]: WALLET_A.toLowerCase() };
    await pay();
    expect(paid()).toEqual([[SKALE, WALLET_A]]);
  });

  it('pays the wallet of the page when it has both', async () => {
    backend.offers = [{ network: SKALE, payTo: WALLET_B }];
    await pay();
    expect(paid()).toEqual([[SKALE, WALLET_B]]);
  });

  it('skips a network without a wallet, even with a higher priority', async () => {
    backend.offers = [{ network: SKALE }, { network: BASE }];
    backend.wallets = { [BASE]: WALLET_B };
    await pay();
    expect(paid()).toEqual([[BASE, WALLET_B]]);
  });

  it('never uses the wallet of another offer in a mixed page', async () => {
    backend.offers = [{ network: SKALE }, { network: BASE, payTo: WALLET_B }];
    backend.wallets = { [SKALE]: null, [BASE]: WALLET_B };
    await pay();
    expect(paid()).toEqual([[BASE, WALLET_B]]);
  });

  it('fills only the offers without a wallet in a mixed page', async () => {
    backend.offers = [{ network: SKALE }, { network: BASE, payTo: WALLET_B }];
    backend.wallets = { [SKALE]: WALLET_A, [BASE]: WALLET_A };
    await pay();
    await pay({ network: BASE });
    expect(paid()).toEqual([[SKALE, WALLET_A], [BASE, WALLET_B]]);
  });

  it.each([
    ['missing', null],
    ['malformed', '0x12'],
    ['not a string', 42],
  ])('does not pay when the wallet in /supported is %s', async (_name, payTo) => {
    backend.wallets = { [SKALE]: payTo };
    expect(await pay()).toMatchObject({ ok: false, error: 'no_viable_network' });
    expect(signed).toEqual([]);
  });

  it('does not pay when no offered network is in /supported', async () => {
    backend.wallets = { [BASE]: WALLET_B };
    expect(await pay()).toMatchObject({ ok: false, error: 'no_viable_network' });
    expect(signed).toEqual([]);
  });

  it('tries another offer when the facilitator has no exact kind for the first', async () => {
    backend.offers = [{ network: SKALE, payTo: WALLET_A }, { network: BASE }];
    backend.wallets = { [BASE]: WALLET_B };
    await pay();
    expect(paid()).toEqual([[BASE, WALLET_B]]);
  });

  it('ignores a kind that is not exact, even listed first', async () => {
    const extra = { asset: USDC[SKALE], name: 'USDC', version: '2' };
    backend.supported = () => json({
      kinds: [
        null,
        { x402Version: 2, scheme: 'upto', network: SKALE, extra: { ...extra, payTo: WALLET_B } },
        { x402Version: 2, scheme: 'exact', network: SKALE, extra: { ...extra, payTo: WALLET_A } },
      ],
    });
    await pay();
    expect(paid()).toEqual([[SKALE, WALLET_A]]);
  });

  it('uses the wallet of the network forced with --network', async () => {
    backend.offers = [{ network: SKALE }, { network: BASE }];
    backend.wallets = { [SKALE]: WALLET_A, [BASE]: WALLET_B };
    await pay({ network: BASE });
    expect(paid()).toEqual([[BASE, WALLET_B]]);
  });

  it('refuses --network when that network has no wallet', async () => {
    backend.offers = [{ network: SKALE }, { network: BASE }];
    expect(await pay({ network: BASE })).toMatchObject({ ok: false, error: 'unsupported_network' });
    expect(signed).toEqual([]);
  });

  it('falls back to the first offer with a wallet when the balances are unavailable', async () => {
    backend.offers = [{ network: SKALE }, { network: BASE }];
    backend.wallets = { [BASE]: WALLET_B };
    backend.balances = undefined;
    await pay();
    expect(paid()).toEqual([[BASE, WALLET_B]]);
  });

  it('pays the new wallet when it changes between two payments', async () => {
    await pay();
    backend.wallets = { [SKALE]: WALLET_B };
    await pay();
    expect(paid()).toEqual([[SKALE, WALLET_A], [SKALE, WALLET_B]]);
  });

  it.each([
    ['server mode', 'server', PUBLISHER_KEY],
    ['a page without a key', 'client', undefined],
  ] as const)('still requires a wallet in %s', async (_name, mode, publisherKey) => {
    backend.mode = mode;
    backend.publisherKey = publisherKey;
    expect(await pay()).toMatchObject({ ok: false, error: 'invalid_meta_tag' });
    expect(requests).toEqual([]);
  });

  it('drops an offer without a wallet on a page without a key', async () => {
    backend.publisherKey = undefined;
    backend.offers = [{ network: SKALE }, { network: BASE, payTo: WALLET_B }];
    backend.wallets = { [SKALE]: null, [BASE]: null };
    await pay();
    expect(paid()).toEqual([[BASE, WALLET_B]]);
  });

  it.each([
    ['client mode', 'client', { payTo: WALLET_A }],
    ['server mode', 'server', { payTo: WALLET_A }],
    ['a page with only the key', 'client', {}],
  ] as const)('leaves payTo out of the extra in %s', async (_name, mode, wallet) => {
    backend.mode = mode;
    backend.offers = [{ network: SKALE, ...wallet }];
    expect(await pay()).toMatchObject({ ok: true });

    const extra = { asset: USDC[SKALE], decimals: 6, name: 'USDC', version: '2' };
    expect(signed[0]?.paymentPayload.accepted.extra).toEqual(extra);
    if (mode === 'client') expect(signed[0]?.paymentRequirements?.extra).toEqual(extra);
  });
});
