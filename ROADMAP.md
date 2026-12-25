# Roadmap

The topmost item that can be done now comes next. Move finished items to “Done”.

## Next

Kshot's priorities (25 December 2026): pay in shops with a phone tap, split bills with friends, send to other wallets. Make those the fastest and easiest before anything else.

1. **A HydraX wallet on the phone.** Tapping opens the phone's normal browser, where Cardano wallet extensions don't exist. So HydraX needs its own spending wallet: created in seconds, unlocked with Face ID or a fingerprint through a passkey (WebAuthn PRF: iOS 18.4 or later, and Android with Google Password Manager), backed up with a recovery phrase, and topped up from any Cardano wallet. Tell people to keep only spending money in it. Passkeys belong to one web address, so choose the final address before anyone uses real money.
2. **Tap to pay at a till.** An NFC sticker holds a fixed link to the till. The shop types an amount, the customer taps and sees the bill. Works on iPhone XS and later (tap the notification that appears) and on Android phones with NFC. Chrome on Android can also write the stickers from inside HydraX.
3. **Install on the home screen** (web app manifest, offline shell), so that it opens like an app.
4. **Look and feel.** Restyle the app and the website together, once Kshot has picked a direction. The website thread leads this.
5. **Split by item or by unequal shares,** and reminders for people who haven't paid.
6. **Send to several Cardano wallets at once.**
7. **Checkout for online shops.** A small API to create a payment request and ask whether it was paid, with an embeddable button.
8. **Payouts from a file.** Paste a list of addresses and amounts, review it, pay in batches.
9. **Receipts and export.** A receipt per payment and a CSV of the history.
10. **Keep history on the server's disk,** so that a restart does not depend on the node's replay.
11. **Less ada per payment.** Look for a safe way to return the ada that travels with a payment.
12. **Repeat payments and subscriptions,** approved by the payer within a limit.
13. **Trading** between USDCx and ada inside the head. Needs a contract design first.

### What a phone tap can't do

- **Pay at ordinary card terminals.** They only speak card networks. That needs a licensed card issuer that converts USDCx, not just an app.
- **Hold two phones together on the web.** Browsers can read and write stickers (Chrome on Android only) but can't act as a card.
- **Tap like Apple Pay on iPhone.** Apple allows it only for native apps from approved companies: a payment license or a licensed partner, a signed agreement and a security review.

## Needs a decision or access from the owner

- A preprod Hydra head: who runs the nodes, and where.
- Hosting for the website and server, and its final web address (passkeys depend on it).
- Preprod test with real wallets (Lace, Eternl and others). Some wallets may refuse to sign for money they can't see on Cardano.
- Before mainnet: a security review, several independent operators, and legal advice on running a payment service.

## Ground rules

- HydraX is open source under Apache 2.0. Only add dependencies with a compatible open source license.

## Done

- App rebuilt for phones: amount first, then person, then one confirm. People can be saved by name.
- Send to any Cardano wallet, for people who don’t use HydraX
- Split a bill with one link that shows who has paid
- Deposits and withdrawals settled on a private Cardano network
- Payments, balances and history tested on a real hydra-node
- Payments to one or many, payment requests with QR codes, deposits, withdrawals, practice mode
