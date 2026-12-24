# Extension store listing

The text to paste in the Chrome Web Store and Firefox Add-ons listings. Both stores require the description to cover every feature: the Chrome Web Store rejected version 0.4.0 because the listing did not mention auto-pay budgets.

When a release adds, changes or removes a feature, update this file in the same pull request and paste the new text in the stores before pushing the tag. The release workflow cannot do it: it sends the package, not the listing.

## Summary

Comes from `description` in `packages/extension/manifest.json` (132 characters at most).

## Description

```text
Pay a few cents to read a page, without a subscription. Paperwall is a micropayment wallet for websites that support Paperwall. You pay in USDC, a digital dollar.

PAY FOR CONTENT
• When a page asks for payment, the Paperwall icon shows a $ badge. Open it to see the site, the price and the network.
• Pay once, pay and auto-approve the site, or reject. You can also block a site so it never asks again.

AUTO-PAY AND BUDGETS
• Auto-pay is optional. It pays automatically, without asking each time, only on sites you chose to trust.
• You set the limits: a daily limit, a monthly limit, a monthly budget for each site and a maximum price per payment.
• When a price goes above your maximum or a limit is reached, Paperwall stops paying automatically and asks you.
• In the Budget tab you see how much you have spent against your limits, edit or remove trusted sites, manage blocked sites, and pause auto-pay for all sites with one switch.

WALLET
• Create a wallet in the extension, or import an existing private key.
• See your USDC balance and copy your address to add funds.
• Export your private key for backup, or replace the wallet with a new one.
• Works with USDC on Base and SKALE, including their test networks.

HISTORY AND STATS
• See your past payments by date, filter them by site and open the details of each one.
• See how much you spent in the last 7, 15 or 30 days, your top sites and a 6-month chart.
• Turn history recording off or clear the history at any time.

SECURITY AND PRIVACY
• Your private key is encrypted with your password and stays on your device. The wallet locks when you close the browser, and repeated wrong passwords lock it for 5 minutes.
• Payment history, which includes the address of the pages you paid for, is stored on your device.
• Nobody can recover a lost password. Keep a backup of your private key.

Paperwall only works on websites that support it. It does not block ads on other websites.

Open source, licensed under GPL-3.0: https://github.com/kobaru-io/paperwall
```

## Permission reasons

Asked in the **Privacy practices** tab of the Chrome dashboard.

| Permission | Reason |
|------------|--------|
| Single purpose | Pay websites that support Paperwall with small USDC payments, from a wallet kept in the browser. |
| `storage` | Keeps the encrypted wallet, the auto-pay limits, the trusted and blocked sites and the payment history on the device. |
| `activeTab` | Reads the address of the current tab when the user opens the popup, to show the payment that page asks for. |
| Host permissions | `gateway.kobaru.io` settles the payments. The `skalenodes.com` and `base.org` addresses are the SKALE and Base network servers, used to read the USDC balance. The content script runs on all websites because any website can support Paperwall: it looks for the Paperwall payment tag in the page. |
| Remote code | Not used. All code is in the package. |
