# Extension store listing

The text to paste in the Chrome Web Store, Firefox Add-ons and Microsoft Edge Add-ons listings. The stores require the description to cover every feature: the Chrome Web Store rejected version 0.4.0 because the listing did not mention auto-pay budgets.

When a release adds, changes or removes a feature, update this file in the same pull request and paste the new text in the stores before pushing the tag. The release workflow cannot do it: it sends the package, not the listing.

## Summary

Comes from `description` in `packages/extension/manifest.json` (132 characters at most).

## Description

```text
Swap ads for pocket change: pay a few cents, straight to your favorite creators. Paperwall is a wallet for websites that support Paperwall. You pay page by page in USDC, a digital dollar, without a subscription.

PAY FOR CONTENT
• Once you have a wallet, the Paperwall icon shows a $ badge when a page asks for payment. Open it to see the site, the price and the network.
• Paperwall picks a network where you have enough balance.
• If you want, choose Base or SKALE as your preferred network in Settings, and whether the other one can be used when it can't pay.
• With real USDC, your approval covers only the network shown. Paperwall asks again before paying on another one.
• Pay once, pay and auto-approve the site, or reject. You can also block a site so it never asks again.

AUTO-PAY AND BUDGETS
• Auto-pay is optional. While your wallet is unlocked, it pays without asking each time, only on sites you chose to trust.
• You set the limits: a daily limit, a monthly limit, a monthly budget for each site and a maximum price per payment.
• When a price goes above your maximum or a limit is reached, Paperwall stops paying automatically and asks you.
• In the Budget tab you see how much auto-pay has spent against your limits. Payments you approve yourself do not count.
• There you also edit or remove trusted sites, manage blocked sites, and pause auto-pay for all sites with one switch.

WALLET
• Create a wallet in the extension. In Settings you can replace it with a new one or import an existing private key.
• See your USDC balance on each network and copy your address to add funds.
• Export your private key for backup.
• Works with USDC on Base and SKALE, including their test networks.

HISTORY AND STATS
• See your past payments by date, filter them by site and open the details of each one.
• See how much you spent in the last 7, 15 or 30 days, your top sites and a 6-month chart.
• Turn history recording off or clear the history at any time.
• Open Paperwall in a full browser tab for more space.

SECURITY AND PRIVACY
• Paperwall asks for your permission before you create a wallet. It stores and sends none of your data before that.
• Your private key is encrypted with your password and stays on your device. The wallet locks when you close the browser. After 5 wrong passwords you must wait 5 minutes to try again.
• Payment history, which includes the address of the pages you paid for, is stored on your device.
• To make a payment, Paperwall sends the page address, your wallet address and the signed payment to the payment service. The website receives your wallet address. Payments are public on the blockchain.
• To show your balance, and to check it when a page asks for payment, Paperwall sends your wallet address to Base and SKALE network servers. Some minutes after an auto-pay with real USDC is refused, it also sends them the payment ID, to see whether you were charged.
• When you open Paperwall on a page that identifies its publisher only by a publisher key, it asks the payment service named by the page which wallets it pays. That service receives the publisher key and, as with any request, your IP address; your wallet address and the page address are not sent at this step.
• Nobody can recover a lost password. Keep a backup of your private key.

Paperwall only works on websites that support it. It does not block ads. Each website decides what you get when you pay.

Open source, licensed under GPL-3.0: https://github.com/kobaru-io/paperwall
```

## Images

In `assets/store/`, made from the real popup with example data. Upload the five screenshots (1280x800) in number order to every store, and `promo-440x280.png` as the small promo tile in Chrome and Edge. Replace a screenshot when its screen changes.

## Permission reasons

Asked in the **Privacy practices** tab of the Chrome dashboard.

| Permission | Reason |
|------------|--------|
| Single purpose | Pay websites that support Paperwall with small USDC payments, from a wallet kept in the browser. |
| `storage` | Keeps the encrypted wallet, the auto-pay limits, the trusted and blocked sites, the preferred network, the payment history and the last known balances on the device. Session storage holds the key while the wallet is unlocked, the state of open pages that ask for payment, their payments in progress, and the count of wrong passwords. |
| Host permissions | `gateway.kobaru.io` is the default payment service, which verifies and settles payments. A website can name another HTTPS payment service, and the extension then sends the signed payment there. When the popup opens on a page that identifies its publisher only by a publisher key, the extension asks that service which wallets the page pays, before any approval: it sends the publisher key, but not the wallet address or the page address. The `skalenodes.com` and `base.org` addresses are the SKALE and Base network servers, used to read the USDC balance when the popup opens and when a page asks for payment, and to check whether a refused auto-pay was charged before its amount goes back to the auto-pay limits. The content script runs on all websites because any website can support Paperwall: it looks for the Paperwall payment tag in the page and tells the page the result of the payment. |
| Remote code | Not used. All code is in the package. |

## Data declarations

| Store | Where | Declare |
|-------|-------|---------|
| Chrome | **Privacy practices** tab, data usage | Financial and payment information, authentication information, web history |
| Edge | **Privacy** page, data usage | Same as Chrome |
| Firefox | `data_collection_permissions` in the manifest | `browsingActivity` (address of the page paid for), `financialAndPaymentInfo` (wallet address and signed payment) |

Keep them in step with the [privacy page](https://www.paperwall.app/privacy).
