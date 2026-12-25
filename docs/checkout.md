# Take USDCx in a web shop

Add one script and one button. Replace the web address with your HydraX server, and `to` with your address, which the app shows under “Your money”.

```html
<script src="https://app.hydrax.kshot.tech/checkout.js" async></script>
<hydrax-pay to="addr_test1…" amount="12.50" note="Order 1001" ref="4f1c09ab27"></hydrax-pay>
```

The button opens the bill in HydraX. On a computer, HydraX also shows a code to scan and pay by phone. The button turns to “Paid ✓” once the payment is confirmed.

| Attribute | What it is |
| --- | --- |
| `to` | The address that gets the money |
| `amount` | The price in USDCx, such as `12.50` |
| `note` | What the customer sees, up to 40 characters. The operators of the head can read it too. |
| `ref` | Ten characters from `0-9a-f` that belong to this one order. Leave it out and the button makes one up. |

## Before you send the goods, check on your own server

Anyone can change what happens in their own browser, so don't trust the page. Create a new random `ref` on your server for each order, keep it with the order, and ask HydraX about it, with **your** address and **your** price:

```js
const ref = crypto.randomBytes(5).toString('hex') // when you create the order

const q = new URLSearchParams({ to: MY_ADDRESS, amount: order.price, ref: order.ref })
const { paid } = await (await fetch(`https://app.hydrax.kshot.tech/api/paid?${q}`)).json()
```

The answer looks like this. `received` is everything that came in with this `ref`, and `paid` says whether it covers `amount`.

```json
{ "paid": true, "received": "12.50", "payments": [{ "id": "d78b5d…", "time": 1798204800000 }] }
```

Use each `ref` for one order only. The answer comes from the HydraX server you ask, so use one that you run or trust. It remembers the last 20,000 transactions in the head, so check within a day or so and keep the result with your order.

## React in the page

```js
document.addEventListener('hydrax-paid', (e) => {
  // e.detail.ref says which order. Ask your server to check it, then show the receipt.
})
```

To see it work with test money, start `npm run demo` and use `http://localhost:8787/checkout.js`.
