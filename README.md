# HydraX

Pay and get paid in [USDCx](https://usdcx.iog.io/) on Cardano, instantly and without payment fees, through a [Hydra](https://github.com/cardano-scaling/hydra) head.

**What works today**

- Pay in a few taps: type an amount, pick a person, confirm. Or pay up to 20 people the same amount at once
- Send to any Cardano wallet, or up to 20 at once, even if their owners don't use HydraX
- Pay a whole list of people from a spreadsheet or CSV file
- Split a bill with one link, equally or with an amount for each friend. See who has paid, and remind the others
- Get paid with a QR code or link that turns to “Paid” by itself
- Create a wallet on your phone that opens with your face, fingerprint or screen lock, with a recovery phrase that works in other Cardano wallets
- **Run a whole chain of stores** ([guide](docs/retail.md)): registers with a cash drawer that only head office can empty, live sales from every store, refunds, sales tax, CSV exports, and an API with notifications for the registers a chain already has
- Take payments in a shop: customers tap an NFC sticker, or scan a printed code, and see your current bill
- Take payments on a website, with [a pay button](docs/checkout.md) that takes two lines of code
- Send a receipt for any payment, and save your history for a spreadsheet
- Add USDCx from a Cardano wallet, and withdraw all or part of it
- Put it on your home screen, where it opens like any other app, even with a poor connection
- Practice mode: the whole app with a simulated head and play money

**Status:** early. Payments, deposits and withdrawals are tested with a real hydra-node (2.5.0) on a private Cardano network. The phone wallet has passed in Chrome with a simulated passkey, not yet on real phones. HydraX has not been tried on a public network or with real wallet extensions, and nothing has been audited. Use the preprod test network. What comes next is in [ROADMAP.md](ROADMAP.md).

## For retail chains

[**Open a store with play money**](https://hydrax.kshot.tech/retail.html?practice), or read [how it works](docs/retail.md).

Each register's cash drawer is one output at a contract that every sale tops up. The customer adds no ada, a register stays one output however much it sells, and neither the cashier nor the server can touch the money. That design needs a new output for every sale, which on Cardano means one sale per block. In a Hydra head it runs at over a hundred sales a second.

| Measured on one 4-core machine, hydra-node 2.5.0 | |
| --- | --- |
| Three operators, each signing every sale, 200 registers | **138 sales a second** at most |
| The same at a steady 49 a second | half paid within **0.37 s**, all within 0.53 s |
| Collecting the money of 200 registers | under **1 second**, no fee |

`npm run bench` measures it on your machine, and `npm run demo:stores` films a day with 40 registers and 801 sales on a real Hydra head.

## Try it

You need Node.js 22 or later.

```shell
npm install
npm run build
npm start          # http://127.0.0.1:8787
```

The website is at `/` and the app at `/app.html`. Without a Hydra node you can still choose “Try it with play money first”. `npm run build:practice` makes a single page of just that, in `dist-practice/`, and `npm run build:site` does the same for the website, in `dist-site/`. Set `VITE_APP_URL` and `VITE_PRACTICE_URL` to say where its buttons lead.

### On a real Hydra head

With Docker and git, this starts a private Cardano network and a real Hydra node on your computer, opens a head and runs the whole app on it:

```shell
npm install
npm run demo       # then open http://localhost:8787/app.html, or /retail.html for stores
```

Each wallet you create gets 100 test tokens on Cardano that stand in for USDCx, ready to add to the head. The first start downloads the Cardano and Hydra images. Deposits take seconds here because the network uses short waiting times.

`npm run demo:film` runs two phones through it by itself, checks the balances with the Cardano node and saves a video. It also needs Chrome and ffmpeg.

## Run your own server

This sets up everything on Cardano's preprod test network: a Hydra node, HydraX and HTTPS. You need:

- A fresh Ubuntu 24.04 server (x86-64 or ARM) with 1 GB of memory and 20 GB of disk, with ports 80 and 443 open
- A web address for it, such as `app.hydrax.kshot.tech`
- The Blockfrost port for preprod from [Demeter](https://demeter.run), which connects it to Cardano

```shell
curl -fsSL https://raw.githubusercontent.com/Kshot3000/HydraX/main/deploy/install.sh | sudo bash -s -- app.hydrax.kshot.tech
```

It asks for Demeter's web address and key, then tells you where to send test ada. The head opens by itself once the ada arrives. After that, the `hydrax` command shows how it's doing, and `hydrax backup` saves the keys and the head. **Back up after opening the head.** Without the keys and the head's state, money in the head is stuck.

Not yet run on a public network. Here it has passed with a Hydra node in offline mode, and opening a head has passed on a private Cardano network.

The server keeps the payment history in the folder set by `HISTORY_DIR`, so it survives a restart and a new head. The history says who paid whom, so treat it as private. `hydrax backup` includes it.

To connect a Hydra node you already run, copy `.env.example` to `.env`, set `HYDRA_API` and run `npm start`. Keep Hydra's zero-fee ledger parameters. Never expose the node's own API to the internet, because anyone who reaches it can close the head. HydraX passes on only balances, payments, deposits and withdrawals.

The Hydra node's wallet pays the Cardano fees for deposits and withdrawals, so keep ada in it. `MIN_DEPOSIT` and per-visitor limits keep that in check. Behind a reverse proxy, set `BEHIND_PROXY=yes`, or all visitors share one limit.

## How it works

```
browser + wallet  ──►  HydraX server  ──►  hydra-node  ◄──►  other operators' nodes
 builds and signs       checks, relays,      the head             each approves
 every transaction      keeps history        itself               every change
```

| Folder | What is in it |
| --- | --- |
| `src/core` | Transactions, payments, history and the simulated head. Runs in the browser and on the server. |
| `src/app` | The app (`app.html`) |
| `src/retail` | Registers and head office for a chain of stores (`retail.html`) |
| `src/site` | The public website (`index.html`) |
| `contracts` | The contracts that hold trade offers and a register's money, written in [Aiken](https://aiken-lang.org). `plutus.json` is what it compiles to. |
| `server` | The server between the website and the Hydra node |
| `test` | Tests |

Facts worth knowing before you rely on it:

- **Who can take the money.** Every head operator must approve each change, so balances are safe while at least one operator is honest. A single-operator head means trusting that operator completely.
- **Ada travels with every payment.** Cardano requires about 1.2 ada in every output that holds a token, and Hydra keeps that rule. When the recipient uses a HydraX phone wallet and has about 3 ada or more left without it, their app sends that ada back to the payer the next time it is open. It checks the signed payment itself to see who paid, so a dishonest server can't redirect the ada. Browser wallets ask for every signature, so there the recipient keeps the ada, as with payments out to Cardano. Sales at a chain's registers need no ada at all.
- **Repeat payments need the app.** The payer approves an amount, how often, and how many times. HydraX holds no keys, so a phone wallet makes each payment when the app is open on or after its date, and a browser wallet asks for a signature. The schedule stays on that device. After several missed dates the payer decides whether to pay or skip them.
- **Trade offers wait at a contract** ([offer.ak](contracts/validators/offer.ak)), not with a person. It lets an offer go only when its exact price reaches the owner in the same transaction, or when the owner takes it back. An offer is taken whole or not at all. Nobody has audited the contract. If a head closes, open offers move to Cardano under the same rules. HydraX shows them to their owners under “Left on Cardano”, to take back for a Cardano fee of about 0.3 ada.
- **Deposits take a little over an hour** with Hydra's standard settings. Withdrawals take a Cardano transaction.
- **Mainnet is off** unless you set `ALLOW_MAINNET=yes`.

USDCx token ids come from [Circle's list](https://developers.circle.com/xreserve/references/supported-blockchains-and-domains).

## Host the website

Every push to `main` builds the website and practice mode and publishes them on GitHub Pages, once **Settings > Pages > Source** is “GitHub Actions”. GitHub Pages only serves files, so the live app also needs `npm start` running on a server of its own, next to a Hydra node and behind HTTPS.

## Develop

```shell
npm run dev:server   # the server, restarting on changes
npm run dev          # the website and app, at http://localhost:5173
npm test
npm run typecheck
npm run demo         # the app on a real Hydra head, with test money, needs Docker
npm run bench        # how many sales a second a Hydra head takes, needs Docker
npm run test:node    # on a real hydra-node and a private Cardano network, needs Docker
```

## License

[Apache 2.0](LICENSE). Everything HydraX depends on is open source too.
