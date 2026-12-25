# Roadmap

The topmost item that can be done now comes next. Move finished items to “Done”.

## Next

Kshot's priorities (25 December 2026): pay in shops with a phone tap, split bills with friends, send to other wallets. Make those the fastest and easiest before anything else.

1. **Top up the phone wallet from Cardano.** The phone wallet only sees money inside HydraX today, because a browser without a wallet extension has no view of Cardano. The server needs a Cardano lookup (Demeter's Blockfrost API works; Blockfrost itself closes for preprod on 30 December 2026 and mainnet on 31 January 2027), so that USDCx sent to the phone wallet's address shows up and can be added.
2. **Install on the home screen** (web app manifest, offline shell), so that it opens like an app.
3. **Split by item or by unequal shares,** and reminders for people who haven't paid.
4. **Send to several Cardano wallets at once.**
5. **Checkout for online shops.** A small API to create a payment request and ask whether it was paid, with an embeddable button.
6. **Payouts from a file.** Paste a list of addresses and amounts, review it, pay in batches.
7. **Receipts and export.** A receipt per payment and a CSV of the history.
8. **Keep history on the server's disk,** so that a restart does not depend on the node's replay.
9. **Less ada per payment.** Look for a safe way to return the ada that travels with a payment.
10. **Repeat payments and subscriptions,** approved by the payer within a limit.
11. **Trading** between USDCx and ada inside the head. Needs a contract design first.

### What a phone tap can't do

- **Pay at ordinary card terminals.** They only speak card networks. That needs a licensed card issuer that converts USDCx, not just an app.
- **Hold two phones together on the web.** Browsers can read and write stickers (Chrome on Android only) but can't act as a card.
- **Tap like Apple Pay on iPhone.** Apple allows it only for native apps from approved companies: a payment license or a licensed partner, a signed agreement and a security review.

## Needs a decision or access from the owner

- A small server for a preprod Hydra head, set up with `deploy/install.sh`, and a Demeter account for its connection to Cardano.
- The final web address is hydrax.kshot.tech, and passkeys are tied to it.
- A till sticker written and tapped with real phones.
- The phone wallet tried on a real iPhone and a real Android phone. So far it has only passed in Chrome with a simulated passkey.
- Preprod test with real wallets (Lace, Eternl and others). Some wallets may refuse to sign for money they can't see on Cardano.
- Before mainnet: a security review, several independent operators, and legal advice on running a payment service.

## Ground rules

- HydraX is open source under Apache 2.0. Only add dependencies with a compatible open source license.

## Done

- One command sets up a whole server on preprod: Hydra node, HydraX, HTTPS, automatic restarts and backups
- Tap to pay at a till: one NFC sticker or printed code always leads to the shop's current bill. Chrome on Android writes and locks the stickers. Tested with two browsers and simulated NFC, not with a real sticker yet.
- A HydraX wallet on the phone: opened with a passkey, restored from a recovery phrase that other Cardano wallets understand, and usable in practice mode.
- One black look for the website and the app
- App rebuilt for phones: amount first, then person, then one confirm. People can be saved by name.
- Send to any Cardano wallet, for people who don’t use HydraX
- Split a bill with one link that shows who has paid
- Deposits and withdrawals settled on a private Cardano network
- Payments, balances and history tested on a real hydra-node
- Payments to one or many, payment requests with QR codes, deposits, withdrawals, practice mode
