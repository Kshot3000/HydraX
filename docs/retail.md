# HydraX for a chain of stores

Registers, head office and an API for a retailer that takes USDCx, on one Hydra head. Customers pay from their phone with no payment fee and **without adding any ada**, and a sale is final in a fraction of a second.

- **Try it:** [play-money store and head office](https://hydrax.kshot.tech/retail.html?practice), nothing to install
- **Run it:** `npm run demo`, then open `http://localhost:8787/retail.html`. This starts a real Hydra node and a private Cardano network
- **Watch it run itself:** `npm run demo:stores` sets up 40 registers, sells to 801 customers, collects, refunds, checks the books and saves a film

Not audited, and not yet used on a public network. Use test money.

## The cash drawer

Every register has a cash drawer: **one output at a contract** ([drawer.ak](../contracts/validators/drawer.ak)). Its datum names the owner, the register and the token.

| Who | Can do what |
| --- | --- |
| Anyone | Add USDCx. The address, the datum, the ada and everything else must stay as they are. |
| Head office's wallet | Take the money out |
| The register, the cashier, the server | Neither spend it nor point it elsewhere |

A sale spends the drawer and puts it back with more in it. This pays off three times:

1. **The customer adds no ada.** Cardano wants about 1.2 ada in every output that holds a token. The drawer already has it, once per register instead of once per sale.
2. **The ledger stays small.** A head has room for a limited number of outputs, and a register is one of them even after a million sales. Collecting 40 registers is one transaction of 9 kB, not thousands of inputs.
3. **The till can't be robbed by whoever stands behind it.** A stolen tablet can lose its float for refunds and nothing else.

On Cardano itself this design would allow about one sale per block and register, because every sale needs the output of the one before. In a Hydra head the next sale can follow within milliseconds. If two customers do reach for the same drawer at once, the second phone checks that its bill is still unpaid and tries again.

A sale takes about 250,000 memory units and 80 million steps, and its transaction is 1.9 kB. Each drawer holds about 1.45 ada, which comes back when it's removed.

If the head closes, the drawers move to Cardano under the same rules. Head office then takes the money from there. This has been done on a private Cardano network with a real cardano-node.

## Set up a chain

1. Open `/retail.html` on the server and open head office with a wallet that has some ada in HydraX. **This wallet gets all sales.** Back it up.
2. **Items:** load a CSV file with `code, name, price, group, no tax`.
3. **Stores:** load a CSV file with `number, name, sales tax in percent, registers`. Press **Open the drawers**.
4. **Money for refunds:** give each register a small float.
5. Press a store, then a register, and scan its code with the tablet or phone that becomes the register. Under **Setup** the register writes its NFC sticker (Chrome on Android) or prints a code.

A barcode scanner that types like a keyboard works without setup. Receipts print on an 80 mm printer through the browser.

## Use the registers you already have

Your point of sale sends one request, and the customer taps the register's sticker as before.

```shell
curl https://your-hydrax-server/api/v1/charges \
  -H "Authorization: Bearer $HYDRAX_KEY" \
  -H "Idempotency-Key: order-1001" \
  -d '{ "register": "da677d227825388a4b906f64", "amount": "12500000", "order": "1001" }'
```

Amounts are whole **millionths of a USDCx**, as strings: 12.50 is `"12500000"`. Repeating a request with the same `Idempotency-Key` returns the first charge, so it's safe to send again after a lost connection.

```json
{ "id": "4f1c09ab27", "state": "open", "register": "da677d227825388a4b906f64", "store": "001",
  "amount": "12500000", "tax": "0", "received": "0", "refunded": "0", "order": "1001", "payments": [], "refunds": [] }
```

| Request | What it does |
| --- | --- |
| `POST /api/v1/charges` | Puts a bill on a register. Also takes `tax`, `note`, `cashier` and `lines` (`name`, `count`, `price`). |
| `GET /api/v1/charges/:id` | One charge. `state` is `open`, `paid`, `cancelled` or `expired`. |
| `POST /api/v1/charges/:id/cancel` | Takes an unpaid bill off the register |
| `GET /api/v1/charges?from=&to=` | The latest 500 charges in that time |
| `GET /api/v1/sales?from=&to=` | Totals: per store, per register and per hour, with tax and refunds |
| `GET /api/v1/sales.csv?from=&to=` | Every sale with its Hydra transaction, for your books |
| `GET /api/v1/drawers` | What is in each drawer right now, straight from the head |
| `GET /api/v1/events` | Everything as it happens, as server-sent events |
| `GET` and `PUT /api/v1/chain` | Stores, registers and items |

`from` and `to` are dates like `2027-01-31T00:00:00Z`. Without them you get the last 24 hours.

A key opens either the whole chain or one register, and a register's key sees only that register. A register can make 600 requests a minute and a chain 6,000.

### Notifications

Under **Connect**, head office sets an `https` address that hears `charge.paid` and `charge.refunded`:

```json
{ "type": "charge.paid", "charge": { "id": "4f1c09ab27", "state": "paid", "received": "12500000", "…": "…" } }
```

Check the `hydrax-signature: t=1798732800,v1=…` header before you trust one. `v1` is the HMAC-SHA256 of `t`, a dot and the raw body, with the secret that head office shows:

```js
import { createHmac, timingSafeEqual } from 'node:crypto'

function isFromHydraX(header, rawBody, secret) {
  const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header) ?? []
  if (!t || Math.abs(Date.now() / 1000 - t) > 300) return false
  return timingSafeEqual(createHmac('sha256', secret).update(`${t}.${rawBody}`).digest(), Buffer.from(v1, 'hex'))
}
```

Answer with any 2xx status. Otherwise HydraX tries again after 5 seconds, 30 seconds, 2 minutes, 10 minutes and an hour. Waiting notifications are lost when the server restarts, and one can arrive twice. So treat them as a hint, and compare your books with `GET /api/v1/charges` now and then.

## Who holds what

| Key | Where | What it can do |
| --- | --- | --- |
| Head office's wallet | Head office's wallet app or passkey | Empty the drawers |
| The chain's key | Head office's browser and your own systems | Set up stores, see all sales, and work out every register's key |
| A register's key | That register | Ring up sales, and spend its own float on refunds |

- Keys go to the HydraX server with each request, as with any API. The server keeps only what it needs to recognise them, but **a dishonest server could spend the floats**. It could never take the sales. Keep floats small.
- The customer's phone works out the drawer from the owner on the sticker and checks it, so a server can't swap in another. Head office's address is part of every register's setup code, for the same reason.
- A refund goes to whoever signed the payment. The register checks that signature itself.
- After a head closes, floats end up on Cardano at the registers' own addresses. There is no button to bring them back yet.
- The head's operators see every sale and its note.

## How fast it is

Measured with `npm run bench`: every sale is a signed transaction that runs the contract, and the server creates the charge, relays the payment and matches it to the books. The clock runs from sending the payment to its confirmation in a snapshot that every operator has signed. After each run the totals in the head, in the books and in head office's wallet were equal.

| Head | Registers | Sales | Sales a second | Half paid within | 95% within | Slowest |
| --- | --- | --- | --- | --- | --- | --- |
| 3 operators | 200 | 1,000 | 49 (steady pace) | 0.37 s | 0.46 s | 0.53 s |
| 3 operators | 200 | 1,000 | **138** (as fast as it goes) | 1.35 s | 1.79 s | 1.87 s |
| 1 operator | 200 | 1,000 | 50 (steady pace) | 0.25 s | 0.32 s | 0.40 s |
| 1 operator | 200 | 2,000 | 115 (as fast as it goes) | 1.7 s | | |
| 1 operator | 1,000 | 2,000 | 40 (steady pace) | 0.49 s | 0.76 s | 1.12 s |

Collecting 200 registers took under a second, and 1,000 registers about four.

**One small machine ran everything:** four cores of a 2.1 GHz Xeon for all the Hydra nodes, the Cardano node, the HydraX server and all the customers. The three operators were on that same machine, so operators in different places add the time a message takes between them. The runs with one operator used Hydra's offline mode, and their longer runs also carried more waiting customers, so don't read the table as “three are faster than one”.

At 115 sales a second, one head carries about 6,900 registers that each sell once a minute. The Hydra node is the limit, not HydraX.

One head can also hold [at most 32,767 outputs](https://github.com/cardano-scaling/hydra/blob/2.5.0/docs/docs/dev/architecture/partial-fanout.md#head-size-limit), so that it can always be closed. Every register takes one, and so does each customer's balance, which makes the number of customers the first limit a large chain meets. When a head closes, each Cardano transaction carries at most 29 outputs, so a head with thousands of them takes hundreds of transactions to pay out.

A larger chain can give each region a head of its own. HydraX doesn't yet add up several heads in one head office.

```shell
npm run bench -- 200 5 50 3   # registers, sales at each, sales a second (0 for as fast as it goes), operators (0 for offline mode)
```

## What it can't do yet

- **Sell while the internet is down.** The register says so and waits.
- **Take cards.** Ordinary card terminals only speak card networks. The customer pays with a HydraX wallet.
- **Pay out in a bank account.** Head office gets USDCx, and can withdraw it to Cardano.
- **Several people in head office.** One wallet owns a chain. A contract with several owners would come first for a real chain.
- **Keep strangers off a public server.** Anyone who can reach a server can start a chain on it, up to 1,000 chains. For a chain of your own, run your own server and let only your network reach `/api/v1`.
- **Real stickers at scale.** NFC has only been tried with a simulated sticker here.
