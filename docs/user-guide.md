# User guide

This guide helps you install the Paperwall browser extension so you can pay small amounts to read articles online -- without ads, without subscriptions.

---

## What is Paperwall?

Paperwall is a small program you add to your browser. It creates a digital wallet on your computer that holds a small amount of money (USDC, a digital dollar). When you visit a website that uses Paperwall, you can choose to pay a few cents to read the article.

**Think of it like a coin jar for the internet.** You put a few dollars in, and every time you read an article, a penny or two comes out. At one cent per article, five dollars covers 500 articles.

---

## Is it safe?

Yes. Here is why:

- **Your money stays on your computer.** Your wallet's secret key (like a password to your money) is stored only on your computer, encrypted with a password you choose. No one else -- not Paperwall, not the website you visit -- can access it.

- **You control every payment.** Every time a website asks for payment, you see the price and choose what to do. You can pay once, set up auto-pay with budget limits, or reject. You are always in control.

- **The amounts are tiny.** Most articles cost between one cent and ten cents. Even if something went wrong, you would lose very little.

- **Your password is protected.** If someone tried to guess your password, Paperwall locks your wallet after 5 wrong attempts and makes them wait 5 minutes before trying again.

- **It's open source.** All of the code is publicly available for anyone to inspect. There are no hidden features or tracking.

---

## What you need

Before you start, make sure you have:

- **A supported browser:** Chrome 120+, Firefox 140+, or Microsoft Edge 120+ on Windows, Mac, or Linux
- Firefox for Android (version 142+) is also supported. iOS Safari and Android Chrome are not yet supported.

That's all you need to install the extension. To actually pay for content, you will also need some USDC on a test network, which we cover in a later section.

---

## Step 1: Install the extension

### Chrome

1. Open Chrome and visit the [Paperwall extension page](https://chromewebstore.google.com/detail/mfiecfoahcjlhdangehcojnicmnhpako) on the Chrome Web Store
2. Click the **"Add to Chrome"** button
3. In the confirmation dialog, click **"Add extension"**

You should now see "Paperwall" listed on the extensions page with a small icon.

### Microsoft Edge

Edge can install extensions from the Chrome Web Store. Visit the [Paperwall extension page](https://chromewebstore.google.com/detail/mfiecfoahcjlhdangehcojnicmnhpako), click **"Allow extensions from other stores"** if prompted, then click **"Add to Edge"**.

### Firefox and Firefox for Android

Install Paperwall from [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/paperwall-app/). Firefox for Android (version 142+) is supported — install it the same way through Firefox on your Android device.

### Pin the extension (recommended, Chrome and Edge)

To make Paperwall easy to access:

1. Click the **puzzle piece icon** in the top-right corner of your browser (next to the address bar). This opens the extensions menu.
2. Find **"Paperwall"** in the list.
3. Click the **pin icon** next to it. The Paperwall icon now appears permanently in your toolbar.

---

## Step 2: Create your wallet

The first time you click the Paperwall icon, it shows what the extension keeps on your device and what it sends. None of your data is stored or sent before you click **"I agree"**. Then you create your wallet.

### Choose a strong password

Your password protects your money. Choose a strong password:

- **At least 12 characters long**
- **Include at least 3 of these 4 types:** lowercase letters, UPPERCASE letters, numbers, special characters (like `!@#$%`)
- **Example of a good password:** `MyDog$Loves2Run!Fast`
- **Write it down** and keep it somewhere safe. If you forget your password, there is no way to recover your wallet.

### Create the wallet

1. Click the **Paperwall icon** in your Chrome toolbar
2. Read how your data is used and click **"I agree"**
3. Type your password in the **"Password"** field
4. Type the same password again in the **"Confirm Password"** field
5. Click the **"Create Wallet"** button
6. Wait a moment -- the button says "Creating..." while it works

When it finishes, you will see the **spending limits setup** screen.

### Set your spending limits

After creating your wallet, Paperwall asks you to set spending limits for auto-pay. These limits protect you from overspending:

- **Daily limit** -- the most you can spend across all sites in a single day (default: $2.00)
- **Monthly limit** -- the most you can spend across all sites in a calendar month (default: $20.00)
- **Per-site limit** -- the most any single site can charge you per month (default: $0.50)

You can adjust these defaults now or change them later in the Budget tab. Click **"Save & Continue"** to finish setup.

You will then see your **dashboard** with:

- Your **balance** (it will show $0.00 since your wallet is new)
- Your **wallet address** (a long string starting with `0x` -- this is like your account number)

Your wallet has been created and is ready to receive funds. If a page that asks for payment was already open, reload it.

---

## Step 3: Add money to your wallet (USDC)

To pay for content, you need USDC (a digital dollar) on a test network. Paperwall supports two: SKALE Testnet and Base Sepolia. Use one that the site you want to pay accepts.

> **Since Paperwall is in testnet phase, you use test money that has no real value.** This lets you try everything without spending real money.

### Getting testnet USDC

To get testnet USDC for your wallet:

1. **Copy your wallet address.** Click the Paperwall icon, then click the **"Copy"** button next to your address. You will see "Copied!" confirming it worked.

2. **Get testnet funds.** A faucet is a site that gives away test money. Paste your wallet address and request test USDC:
   - **Base Sepolia:** use the [Circle faucet](https://faucet.circle.com), choosing USDC and Base Sepolia.
   - **SKALE Testnet:** use the [SKALE Testnet Faucet](https://www.sfuelstation.com/) and select the Paperwall testnet chain. If it is unavailable, check the [SKALE documentation](https://docs.skale.network/).

3. **Wait a moment.** After requesting funds, it may take a few seconds for them to appear. Click the **"Refresh"** button on your Paperwall dashboard to check.

Once your balance shows an amount greater than $0.00, you are ready to pay for content.

---

## Step 4: Pay for content

When you visit a website that uses Paperwall, here is what happens:

### You will see a purple dollar sign

The Paperwall icon in your toolbar will show a purple **$** badge. This means the website is asking for a micropayment.

### Click the Paperwall icon

A payment screen appears showing:

- **Site** -- the website asking for payment (for example, `https://example.com`)
- **Price** -- how much it costs (for example, `$0.01 USDC`)
- **Network** -- the payment network (for example, `Base Sepolia`). You can choose a [preferred network](#settings-tab) in Settings

### Choose how to pay

You have three options:

- **"Pay & Auto-approve"** (primary button) -- Pay now and trust this site for future payments. The next time you visit this site, payments within your budget limits will be approved automatically without a prompt.
- **"Pay once"** (secondary button) -- Pay this one time only. You will be prompted again on your next visit.
- **"Reject"** -- Nothing more is paid. If you also click **"Block this site"**, Paperwall will never ask you about this site again (you can unblock it later in the Budget tab).

If auto-pay is paused for a site you previously trusted (for example, because your daily budget ran out or the price increased), you will see an alert banner at the top of the payment prompt explaining why. When a spending limit was reached, the prompt offers **"Pay once"** and **"Change limits"**, which opens the Budget tab.

### After payment

After a successful payment:
- The Paperwall icon shows a green checkmark
- The website may unlock content, remove ads, or show a "thank you" message
- The payment is recorded in your history (unless you turned off history recording in Settings)

---

## Step 5: Check your balance

To see how much money is left in your wallet:

1. Click the **Paperwall icon** in your toolbar
2. Your balance is shown at the top of the dashboard (for example, "$4.99 USDC")
3. Click **"Refresh"** to get the latest balance from the blockchain

---

## Step 6: Navigate the popup tabs

After you unlock your wallet, you see a tab bar at the top of the popup with five tabs: **Home**, **History**, **Budget**, **Stats**, and **Settings**. There is also a small **arrow button** in the top-right corner that opens the popup as a full browser tab for more screen space.

### Home tab

The Home tab is your dashboard. It shows your balance, wallet address, and a summary of recent payments. If you have payment history, you will see a **"View all"** link in the history section that takes you to the full History tab.

### History tab

The History tab shows all of your payments, grouped by date: **Today**, **Yesterday**, **This Week**, and **Older**.

- Use the **domain filter** at the top to show payments for a specific website only
- Click any payment row to **expand it** and see details: the full URL, transaction hash, network, and asset

### Stats tab

The Stats tab shows your spending patterns over time.

- Use the **time range selector** to switch between **7 days**, **15 days**, and **30 days**
- At the top you see your **total spend** for the selected period, with a sparkline chart
- Below that, your **top 5 sites** by spending amount
- At the bottom, a **6-month bar chart** showing monthly spending trends

### Budget tab

The Budget tab lets you manage your auto-pay spending limits and control which sites can auto-pay.

At the top, you see two **progress bars** showing how much of your daily and monthly budgets auto-pay has used. Payments you approve yourself do not count. A refused payment with real USDC counts until Paperwall can confirm that it was not charged, which takes a few minutes.

Below the progress bars:

- **Trusted sites** -- A list of sites you have auto-approved. Each site shows its per-site monthly budget and how much has been spent. Click a site to edit its budget or remove it from the trusted list.
- **Blocked sites (denylist)** -- Sites you have blocked. Paperwall will never prompt you for payment on these sites. You can unblock a site by clicking the remove button next to it.

You can also edit your global limits (daily, monthly, and default per-site budget) from this tab.

### Settings tab

The Settings tab lets you manage your wallet. See [Wallet management](#wallet-management) below for details on exporting, importing, and creating wallets.

The **Preferred network** section is optional. With **Automatic**, the default, Paperwall picks a network that the site accepts and where you have enough balance.

Choose **SKALE** or **Base** to use that network first. Test networks still come before real ones. A switch then appears: **"Use the other network when this one can't pay"**.

- **On** (default) -- Paperwall uses the other network when the site doesn't accept your preferred one, or when you don't have enough balance on it. When you approve a payment with real USDC, it covers only the network shown: Paperwall asks you again before it uses the other one.
- **Off** -- Paperwall only pays on your preferred network. You can't pay on sites that don't accept it.

> **Warning:** With the switch off, you may be asked for **real USDC** on a site that also accepts test money. For example, this happens if you prefer Base and the site accepts SKALE Testnet and Base Mainnet. Check the network on the payment screen before you pay.

Auto-pay never uses real money on a page that also accepts a test network at the same price, whatever you choose here.

Your choice is stored only on your device. It stays the same when you create or import a wallet.

The **Payment History** section controls the list of payments that Paperwall keeps on your device. The Home, History and Stats tabs are built from this list, and each record includes the URL of the page you paid for.

- **Record new payments** -- Turn this switch off to stop saving new payments. Payments already in your history stay there until you clear them. You can turn recording back on at any time.
- **Clear Payment History** -- Deletes every saved payment record after you confirm. The Home, History and Stats tabs start empty. A payment still in progress when you clear may add its own record once it finishes, if recording is on.

These controls only change the list on your device. They do not change public blockchain records, records kept by the payment facilitator, or the temporary data Paperwall needs to finish a payment that is already in progress. Your wallet, trusted sites, budget limits, and spending counters are not affected, so clearing your history does not reset how much you have spent today or this month.

The About section at the bottom shows the extension version, a link to the GitHub repository, and the license.

### Open in tab

Click the **arrow button** at the top-right of the tab bar to open the popup as a full browser tab. This gives you more room to browse your history and stats. The current tab is preserved when you open in a new browser tab.

---

## Wallet management

The Settings tab includes three wallet actions. These are powerful operations, so each one includes safety warnings.

### Export your private key

If you need to back up your private key or move it to another wallet:

1. Go to the **Settings** tab
2. Click **"Export Private Key"**
3. Read the warning carefully -- this wallet is for micropayments only (max ~$50 USDC). Click **"I understand the risks -- Continue"**
4. Enter your password and click **"Reveal Key"**
5. Your private key appears on screen with a **"Copy to Clipboard"** button
6. The key **automatically hides after 60 seconds** and the clipboard is cleared

> **Warning:** Anyone with your private key can access your funds. Never share it. Never paste it into a website.

### Import a private key

If you have an existing private key from another wallet:

1. Go to the **Settings** tab
2. Click **"Import Private Key"**
3. Read the warning: this extension supports only one wallet address. Importing a new key **permanently replaces** your current wallet
4. Check the box confirming you understand, then click **"Proceed"**
5. Enter your private key, choose a new password, confirm it, and click **"Import Wallet"**
6. After import, you will be asked to unlock with your new password

> **Warning:** If you have not exported your current private key first, your current wallet and any funds in it will be permanently lost.

### Create a new wallet

If you want to start fresh with a new wallet:

1. Go to the **Settings** tab
2. Click **"Create New Wallet"**
3. Read the warning: this **permanently replaces** your current wallet
4. Check the confirmation box and click **"Proceed"**
5. Follow the wallet creation steps (choose a password, confirm it)

> **Warning:** This is irreversible. Export your current private key first if you want to keep access to your current funds.

---

## Unlocking your wallet

When you close and reopen Chrome, your wallet locks for security. You need to enter your password to unlock it.

1. Click the **Paperwall icon** in your toolbar
2. You will see the **"Unlock Wallet"** screen
3. Type your password and click **"Unlock"**

If you enter the wrong password:
- You will see "Incorrect password" with the number of attempts remaining
- After 5 wrong attempts, the wallet locks for 5 minutes (this protects you if someone else tries to guess your password)

---

## Troubleshooting

### "Insufficient balance" when trying to pay

Your wallet does not have enough USDC to cover the payment.

**What to do:** Add more USDC to your wallet. See Step 3 above. If you chose a preferred network and turned the switch off, only the balance on that network counts.

### "This site doesn't accept Base, your preferred network."

You chose a preferred network that this site doesn't accept, and the other network is turned off. The message names the network you chose.

**What to do:** In **Settings**, turn on **"Use the other network when this one can't pay"** or choose **Automatic**. Then open Paperwall on the page again.

### "The payment on SKALE Mainnet could not be completed, but it may still go through for up to 10 minutes. You can pay on Base Mainnet instead."

The payment service refused your payment on the first network, or answered with an error, and you have enough USDC on another one that the site accepts. Your approval covered only the network you saw, so Paperwall asks you again. The pay buttons work after 1 second.

**What to do:** To be sure that you don't pay twice, wait and check your balance first. Then click a pay button to pay on the network shown, or **"Reject"** to stop.

If the message says **"SKALE Mainnet can't be used now"**, no payment was sent for this page. You can approve the network shown right away.

### The Paperwall icon doesn't show a purple $ on a website

This means either:
- You have not created a wallet yet, or the page was already open when you created it (reload the page)
- The website does not use Paperwall
- The page hasn't finished loading yet (wait a moment and check again)
- The extension is disabled (go to `chrome://extensions` and make sure Paperwall is turned on)

### "Wallet is locked" error

You need to enter your password to unlock your wallet.

**What to do:** Click the Paperwall icon and enter your password on the unlock screen.

### I forgot my password

Unfortunately, there is no way to recover a forgotten password. Your wallet is encrypted with your password, and without it, the wallet cannot be unlocked.

**What to do:** If your wallet has very little or no funds, you can remove the extension from Chrome (`chrome://extensions` then click "Remove"), reinstall it, and create a new wallet with a new password.

### Payment failed

If a payment fails:
- The Paperwall icon shows a red **!** badge
- A refused payment normally costs you nothing. With real USDC it may still go through for up to 10 minutes, so check your balance before you pay again
- Try again by clicking the Paperwall icon and approving the payment again
- If it keeps failing, the website's payment server may be temporarily unavailable -- try again later

### Extension not working after Chrome update

If Paperwall stops working after a Chrome update:

1. Go to `chrome://extensions`
2. Find Paperwall and click **"Reload"** (the circular arrow icon)
3. If that doesn't help, remove and reinstall the extension

> **Warning:** Removing the extension from Chrome **permanently deletes your wallet data** (including your encrypted private key and payment history). If you remove the extension, you will need to create a new wallet. Make sure your wallet has little or no funds before removing.

---

## Getting help

If you run into a problem not covered here:

- **Check the GitHub project** at [https://github.com/kobaru/paperwall](https://github.com/kobaru/paperwall) for known issues
- **Open a new issue** on GitHub describing what happened -- the development team reads every issue

---

## Glossary

| Term | What it means |
|------|---------------|
| **USDC** | A digital currency where 1 USDC always equals 1 US dollar |
| **Wallet** | A secure place on your computer that holds your USDC |
| **Wallet address** | Your unique account number (starts with `0x`), like a bank account number that people can send money to |
| **Private key** | A secret code that lets you spend your USDC -- Paperwall keeps this encrypted and never shares it |
| **Network** | The blockchain where a payment happens. Paperwall supports SKALE and Base. You don't pay network fees |
| **Testnet** | A practice version of the blockchain that uses fake money for testing |
| **Micropayment** | A very small payment, usually less than $1 |
| **Extension** | A small program that adds features to your browser (Chrome, Firefox, or Edge) |
