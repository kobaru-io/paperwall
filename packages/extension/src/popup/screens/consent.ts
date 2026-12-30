// ── Data Consent Screen ──────────────────────────────────────────
// Shown before the reader creates the first wallet. Without a wallet, the
// extension stores and sends none of the reader's data.

const DETAILS: ReadonlyArray<readonly [heading: string, items: readonly string[]]> = [
  ['Kept on this device', [
    'Your private key, encrypted with your password. While the wallet is unlocked, the key is also in browser memory.',
    'Your payments, with the address of each page you paid for',
    'Your limits, auto-pay spending, trusted sites, blocked sites and last known balances',
    'Until you close the tab, the address of pages that asked for payment and your receipts',
  ]],
  ['Sent when you pay, or when auto-pay pays for you', [
    'To the payment service: the page address, your wallet address and the signed payment. Kobaru runs the service unless the site chooses another.',
    'To the site: your wallet address and the payment receipt',
    'Payments are public on the blockchain.',
  ]],
  ['Sent when you open Paperwall or a page asks for payment', [
    'To the network servers: your wallet address, to read your balance',
    'To the network servers, some minutes after an auto-pay is refused: your wallet address and the payment ID, to see whether you were charged',
    'To the payment service, on some pages: the publisher key, to find out whom the page pays',
  ]],
];

export function renderConsent(container: HTMLElement, onAgree: () => void): void {
  container.innerHTML = '';
  container.style.padding = '16px';

  const heading = document.createElement('h1');
  heading.className = 'screen-title';
  heading.textContent = 'Your data in Paperwall';

  const intro = document.createElement('p');
  intro.className = 'screen-description';
  intro.textContent = 'Paperwall needs your permission to store and send payment data.';

  const details = document.createElement('div');
  details.className = 'consent-details';
  for (const [title, items] of DETAILS) {
    const subheading = document.createElement('h2');
    subheading.className = 'section-heading';
    subheading.textContent = title;
    const list = document.createElement('ul');
    for (const item of items) {
      const li = document.createElement('li');
      li.textContent = item;
      list.appendChild(li);
    }
    details.append(subheading, list);
  }

  const policy = document.createElement('a');
  policy.href = 'https://www.paperwall.app/privacy';
  policy.target = '_blank';
  policy.rel = 'noopener noreferrer';
  policy.className = 'about-link';
  policy.textContent = 'Privacy policy';

  const agreeBtn = document.createElement('button');
  agreeBtn.type = 'button';
  agreeBtn.className = 'btn btn-primary consent-agree';
  agreeBtn.textContent = 'I agree';
  agreeBtn.addEventListener('click', onAgree);

  container.append(heading, intro, details, policy, agreeBtn);
}
