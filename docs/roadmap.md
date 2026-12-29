# Paperwall Roadmap

This document outlines development priorities for Paperwall, organized by timeline.

---

## What Already Works

**Version:** 0.3.0 (Multi-Network)
**Status:** Live on SKALE Mainnet and Base
**Date:** March 2026

✅ **Publisher SDK**

- Single `<script>` tag integration
- Fixed pricing per page view
- Payment callbacks for ad removal
- x402 v2 protocol compliant

✅ **Browser Extension**

- Wallet creation and management
- Password-encrypted private keys (PBKDF2 + AES-256-GCM)
- USDC balance display (SKALE + Base)
- EIP-712 payment signing
- Payment history tracking (1000 record cap)
- Settings tab, about section, history tab, stats tab, budget tab
- Import/export private keys
- Auto-pay with budget controls (daily, monthly, per-site limits)
- Trusted site management and denylist
- Chrome Web Store published ([install here](https://chromewebstore.google.com/detail/mfiecfoahcjlhdangehcojnicmnhpako))
- Firefox and Firefox for Android support ([install here](https://addons.mozilla.org/en-US/firefox/addon/paperwall-app/))
- Microsoft Edge support (install from Chrome Web Store)

✅ **Multi-Network Support**

- SKALE Mainnet — gasless USDC transfers
- Base (Coinbase L2) — alternative network option
- Multi-network publisher SDK (`data-accepts` array)
- Automatic network selection based on reader funds

✅ **Payment Flow**

- Gasless USDC transfers via SKALE
- EIP-3009 TransferWithAuthorization
- Real on-chain settlement
- Sub-$0.01 viable payments
- Ultra-low fees (SKALE network)
- Optimistic (delayed) settlement for instant UX

✅ **Agent CLI + A2A Server**

- Headless CLI for programmatic payments
- A2A (Agent-to-Agent) server mode (JSON-RPC 2.0, protocol v0.3.0)
- Budget controls (per-request, daily, total limits)
- AP2 receipt lifecycle tracking
- Docker deployment support
- File-based storage at `~/.paperwall/`
- Published on npm as `@kobaru/paperwall`
- MCP server mode for AI assistants

✅ **Website + Publisher Tools**

- Paperwall website live
- Script tag generator for publishers
- Demo news blog with Paperwall integration
- Ad removal on payment
- End-to-end working flow (3 demo articles)
- CDN distribution via jsdelivr

### Current Limitations

⚠️ **USDC only** - No support for ETH or other tokens
⚠️ **Fixed pricing** - No dynamic pricing or time-based access
⚠️ **Client-side trust** - Honor system for ad removal (Tier 1 mode only)

---

## Now (Immediate Priorities)

**Goal:** Production-ready for early adopter publishers

### 1. Store Approvals

- **Mozilla Add-ons approval** - Pending store review
- **Microsoft Edge Add-ons approval** - Pending store review

### 2. Kobaru Console Integration

- **Public key registration** - Publishers register their public key on Kobaru Console
- **Improved dashboard** - Better integration with existing real-time dashboard

---

## Next

**Goal:** Mainstream-ready platform with publisher tools and verification

Planning in progress — check back soon.

---

## Later

**Goal:** Mainstream-ready platform with fiat on-ramps and mobile support

### 1. Publisher Platform Integrations

- **WordPress plugin** - One-click Paperwall setup
- **Squarespace/Wix integration** - No-code setup
- **API access** - Programmatic payment tracking
- **Webhook notifications** - Real-time payment alerts

### 2. Payment Verification (Tier 2/3)

- **Facilitator-signed receipts** - SDK verifies payment on the client side
- **Server-side verification** - Publishers verify payments on their backend
- **Site key system** - Public credentials safe for client-side use

### 3. Fiat On-Ramp

- **Credit card to USDC** - Integrate external on-ramp service
- **No crypto knowledge required** - Fund wallet with Pix, credit card, or other local methods
- **Instant top-up** - $5-$50 max

### 4. Flexible Pricing

- **Multiple price tiers** - Publishers provide multiple prices, extension/CLI selects appropriate one
- **Time-decay pricing** - New content expensive, old content cheap (via multi-price support)
- **User-based pricing** - First article free, subsequent paid

### 5. Active Ad Removal (Optional)

For publishers who want to offer ad-free experiences with Paperwall but lack the development resources to implement ad removal logic on their own. The extension handles it on their behalf — always opt-in, never automatic.

- **Publisher opt-in** - SDK signals which elements to remove
- **DOM-based removal** - Extension hides designated ad elements after payment
- **Privacy-safe** - No tracking, just removal

### 6. Time-Based Access Models

- **30-minute access** - Read for 30 minutes for $0.05
- **24-hour access** - Full site access for $0.25
- **Weekly passes** - $1 for unlimited weekly access
- **Lifetime access** - Pay once, read forever

### 7. Advanced Payment Models

- **Pay-what-you-want** - Reader chooses price
- **Tips/donations** - Support creators beyond content price
- **Revenue sharing** - Split payments across contributors

---

## Under Consideration

These are ideas we're exploring but haven't committed to.

### Safari Extension

- Safari extension (Manifest V3, higher effort)

### External Wallet Support

- **Coinbase Wallet** - Connect instead of embedded key
- **MetaMask** - Use existing wallet
- **WalletConnect** - Any EVM wallet

### Other Tokens

- Support for ETH, DAI, or other stablecoins beyond USDC

### Solana Network

- Explore non-EVM option

### Mobile Support

- **Firefox for Android** ✅ - Supported (version 142+)
- **Mobile browser extensions** - iOS Safari, Android Chrome (under consideration)
- **Progressive Web App (PWA)** - Wallet as standalone app
- **Deep linking** - Open articles in-app

### AI-Powered Pricing

- **Suggested pricing** - ML model recommends optimal price
- **Demand prediction** - Forecast revenue by price point
- **A/B testing** - Automated price experiments

### Content Discovery

- **Paperwall directory** - Browse all participating publishers
- **Reader recommendations** - "Based on your payments, you might like..."
- **Content collections** - Curated bundles across publishers

### Advanced Analytics

- **Reader cohort analysis** - Understand payment patterns
- **Content performance** - Which articles earn most
- **Churn prediction** - Identify at-risk readers

### Desktop Apps

- **Native wallet** - Mac/Windows/Linux standalone applications

---

## Development Principles

### 1. Open Source First

Every feature ships with:

- Public code on GitHub
- Documentation updates
- Test coverage
- Clear licensing (GPL-3.0)

### 2. Privacy by Default

- No tracking pixels
- No user profiling
- No data sales
- Minimal data collection

### 3. Publisher Control

- Publishers own the reader relationship
- No platform lock-in
- Facilitator-agnostic protocol
- Freedom to self-host

### 4. Reader Autonomy

- Budget controls
- Spending visibility
- Easy uninstall
- Data export

### 5. Protocol Compatibility

- x402 v2 standard compliance
- Interoperable with other x402 tools
- Open to competing facilitators
- No proprietary lock-in

---

## What Won't Change

### Core Commitments (Permanent)

**Free for publishers:**

- No setup fees
- No monthly fees
- No percentage cuts
- No hidden costs

This covers Paperwall itself: the protocol, SDK, extension, CLI and A2A server. The facilitator that processes payments is a separate service, chosen by the publisher, and may charge for processing.

**Gasless for readers:**

- Readers pay exactly the listed price
- No gas surprises

**Open source:**

- GPL-3.0 forever
- Public development
- Community contributions welcome

**Privacy-focused:**

- No surveillance capitalism
- No ad tracking replacement
- Minimal data collection

---

## How to Influence the Roadmap

We prioritize features based on:

1. **User requests** - What publishers and readers ask for
2. **Protocol standards** - x402 evolution
3. **Technical feasibility** - What's possible given constraints
4. **Economic viability** - What sustains the project

### Ways to Contribute

**Feedback:**

- Open GitHub issues for feature requests
- Comment on existing proposals
- Share usage data (opt-in)

**Development:**

- Submit pull requests for new features
- Fix bugs in the codebase
- Improve documentation

**Adoption:**

- Integrate Paperwall on your site
- Tell other publishers
- Share success stories

**Research:**

- Test pricing strategies
- Report on reader behavior
- Analyze conversion rates

---

## Questions?

- **When will X ship?** See priority sections above (subject to change)
- **Can I help build X?** Yes! Open an issue to coordinate
- **Why isn't X on the roadmap?** Propose it on GitHub
- **I need X for my business.** Email support@kobaru.io for custom development

See [CONTRIBUTING.md](../CONTRIBUTING.md) for how to get involved.
