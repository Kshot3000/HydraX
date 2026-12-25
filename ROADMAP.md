# Roadmap

The topmost item that can be done now comes next. Move finished items to “Done”.

## Next

1. **Run against a real hydra-node.** Use offline mode (2.5.0) with test funds: pay, read history, reconnect. Add it as a repeatable script. Blocked in the build environment until it can download the hydra-node image from `ghcr.io` (its files are on `pkg-containers.githubusercontent.com`).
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

## Done

- Payments to one or many, payment requests with QR codes, deposits, withdrawals, practice mode
