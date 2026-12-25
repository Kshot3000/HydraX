# Roadmap

The topmost item that can be done now comes next. Move finished items to “Done”.

## Next

1. **Deposits and withdrawals on a local Cardano network.** Extend `npm run test:node` with a private cardano-node, as in Hydra's own demo, so that both settle for real. Show a withdrawal that is still on its way in the app.
2. **Checkout for shops.** A small API so that a web shop can create a payment request and ask whether it was paid, with an embeddable button.
3. **Payouts from a file.** Paste or upload a list of addresses and amounts (payroll, refunds), review it, pay in batches.
4. **Address book.** Saved names for the people you pay, kept in the browser.
5. **Receipts and export.** A receipt per payment and a CSV of the history.
6. **Keep history on the server's disk,** so that a restart does not depend on the node's replay and long histories stay fast.
7. **Less ada per payment.** Look for a safe way to return the ada that travels with a payment, or to pay into an output the recipient already has.
8. **Repeat payments and subscriptions,** approved by the payer within a limit.
9. **Trading** between USDCx and ada inside the head. Needs a contract design first.

## Needs a decision or access from the owner

- A preprod Hydra head: who runs the nodes, and where.
- Hosting for the website and server.
- Preprod test with real wallets (Lace, Eternl and others). Some wallets may refuse to sign for money they can't see on Cardano.
- Before mainnet: a security review, several independent operators, and legal advice on running a payment service.

## Ground rules

- HydraX is open source under Apache 2.0. Only add dependencies with a compatible open source license.

## Done

- Payments, balances and history tested on a real hydra-node
- Payments to one or many, payment requests with QR codes, deposits, withdrawals, practice mode
