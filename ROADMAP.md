# Roadmap

The topmost item that can be done now comes next. Move finished items to “Done”.

## Next

Kshot's priorities (25 December 2026): pay in shops with a phone tap, split bills with friends, send to other wallets. Make those the fastest and easiest before anything else.

Nothing is left that can be built without the owner. The next section says what is needed.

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
- Before mainnet: a security review that includes the trade and cash drawer contracts, several independent operators, and legal advice on running a payment service.

## Ground rules

- HydraX is open source under Apache 2.0. Only add dependencies with a compatible open source license.

## For retail chains, later

- One head office over several heads, for more registers than one head carries
- Head office with several people, who must agree before money leaves
- Bringing registers' refund floats back after a head closes
- Notifications that survive a server restart

## Done

- HydraX for a chain of stores ([guide](docs/retail.md)): a cash drawer contract, registers, head office, an API with notifications, and a benchmark. A day with 40 registers and 801 sales passed on a real Hydra node, with the browser screens clicked through. A head with three operators took 138 sales a second. Drawers were also collected on Cardano after closing a real head. The contract isn't audited.
- Trade offers that go to Cardano when a head closes can be taken back there. Checked by closing a real head on a private Cardano network, also with a phone wallet.
- Trading between USDCx and ada inside the head, through a contract that moves both sides at once. Fair trades passed and four kinds of cheating were refused on a real Hydra node, and two phone wallets traded through the app. The contract isn't audited.
- Payments that repeat every week or month, a set number of times that the payer approves, also from a payment link. Each date is paid once, even after an interruption. Checked with phone wallets on a real Hydra node by moving the phone's clock. Paying while the app is closed would need a contract.
- The ada that travels with a payment goes back to the payer when the receiver uses a HydraX phone wallet and has about 3 ada or more left. Their app proves who paid from the signed payment. Passed on a real Hydra node. Browser wallets don't do this, because they ask for every signature.
- The server keeps the newest 20,000 payments on disk, so receipts and shop checks survive a restart, a new head or a lost node
- A receipt for every payment, and the whole history as a CSV file with a line for each person
- Pay a list of up to 200 people from a spreadsheet or CSV file, in batches. It goes on after an interruption without paying anyone twice. Batches passed on a real Hydra node with a private Cardano network, and interruptions in the simulated head.
- Checkout for web shops: a pay button for any website, and a way for the shop's server to check that an order was paid ([guide](docs/checkout.md)). Tested on a real Hydra node with a shop page on another address.
- Send to up to 20 Cardano wallets at once, together with people who use HydraX. Twenty in one send passed on a real Hydra node with a private Cardano network.
- Split a bill unequally with one link: each friend picks their name and pays their own amount. A reminder names who still owes. Tested in the simulated head.
- Goes on the home screen like an app, and opens without a connection. Tested in Chrome, not yet on a real phone.
- `npm run demo` runs the whole app on a real Hydra head and a private Cardano network, and `npm run demo:film` makes a video of it
- The phone wallet sees USDCx sent to its address on Cardano and adds it to HydraX. Tested against a stand-in for Demeter's API.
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
