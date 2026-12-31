import { expect, test } from 'vitest'
import { newRequest, paidShares, payersOf, paymentNote, readRequest, readTill, reminder, requestLink, shareOf, shareRequest, showNote, splitUp, tillLink } from '../src/app/paymentLink'
import { concat } from '../src/core/bytes'
import { addressFromBytes, parseAddress } from '../src/core/network'
import { balance, buildPayment, buildSend, buildSplit, buildWithdrawal, checkDraft, planDeposit } from '../src/core/payments'
import { PracticeHead } from '../src/core/practiceHead'
import { buildTx, minLovelace } from '../src/core/tx'
import { type TxOut, addValues, isZero, subtract } from '../src/core/value'
import { person, rules, token, utxo } from './helpers'

const alice = person(1)
const bob = person(2)
const carol = person(3)
const sum = (outs: TxOut[]) => addValues(...outs.map((o) => o.value))

async function headWith(ada: bigint, usdcx: bigint) {
  const head = new PracticeHead(1)
  head.give(alice.address, 'head', { lovelace: ada, [token]: usdcx })
  return head
}

test('pays several people at once and nothing is lost', async () => {
  const head = await headWith(10_000_000n, 100_000_000n)
  const tx = buildPayment(await head.utxos([alice.address]), [{ address: bob.address, amount: 30_000_000n }, { address: carol.address, amount: 1n }], alice.address, rules)
  expect(isZero(subtract(sum(tx.inputs), sum(tx.outputs)))).toBe(true)
  expect(await head.pay(alice.sign(tx.hex))).toBe(true)
  expect(balance(await head.utxos([bob.address]), token)).toBe(30_000_000n)
  expect(balance(await head.utxos([alice.address]), token)).toBe(69_999_999n)
  const [seen] = await head.activity([alice.address])
  expect(seen).toMatchObject({ amount: -30_000_001n, others: [bob.address, carol.address] })
  expect((await head.activity([bob.address]))[0]).toMatchObject({ amount: 30_000_000n, others: [alice.address] })
})

test('a whole balance can be paid, and leftover ada goes with it', async () => {
  const head = await headWith(1_900_000n, 5_000_000n)
  const tx = buildPayment(await head.utxos([alice.address]), [{ address: bob.address, amount: 5_000_000n }], alice.address, rules)
  expect(tx.outputs).toHaveLength(1)
  await head.pay(alice.sign(tx.hex))
  expect(await head.utxos([alice.address])).toEqual([])
})

test('explains what is missing', () => {
  const pay = (ada: bigint, amount: bigint) => () => buildPayment([utxo(alice.address, { lovelace: ada, [token]: 10_000_000n })], [{ address: bob.address, amount }], alice.address, rules)
  expect(pay(9_000_000n, 12_500_000n)).toThrow('You need 2.50 more USDCx')
  expect(pay(1_200_000n, 4_000_000n)).toThrow(/more ada/)
  expect(pay(9_000_000n, 0n)).toThrow(/above zero/)
})

test('a forged, unsigned, repeated or unbalanced payment is refused', async () => {
  const head = await headWith(10_000_000n, 100_000_000n)
  const mine = await head.utxos([alice.address])
  const tx = buildPayment(mine, [{ address: bob.address, amount: 1_000_000n }], alice.address, rules)
  await expect(head.pay(tx.hex)).rejects.toThrow('Missing signature')
  await expect(head.pay(bob.sign(tx.hex))).rejects.toThrow('Missing signature')
  const greedy = buildTx(mine, [{ address: alice.address, value: { lovelace: 10_000_000n, [token]: 100_000_001n } }])
  await expect(head.pay(alice.sign(greedy.hex))).rejects.toThrow('add up')
  await head.pay(alice.sign(tx.hex))
  await expect(head.pay(alice.sign(tx.hex))).rejects.toThrow('already spent')
})

test('withdraws part of a balance', async () => {
  const head = await headWith(10_000_000n, 100_000_000n)
  const { split, output } = buildSplit(await head.utxos([alice.address]), 40_000_000n, alice.address, rules)
  await head.pay(alice.sign(split!.hex))
  await head.withdraw(alice.sign(buildWithdrawal(output, alice.address).hex))
  await new Promise((r) => setTimeout(r, 20))
  expect(balance(head.cardanoUtxos([alice.address]), token)).toBe(40_000_000n)
  expect(balance(await head.utxos([alice.address]), token)).toBe(60_000_000n)
  const activity = await head.activity([alice.address])
  expect(activity).toHaveLength(1)
  expect(activity[0]).toMatchObject({ kind: 'withdrawal', amount: -40_000_000n })
  // An output of exactly the right size needs no split.
  expect(buildSplit(await head.utxos([alice.address]), 60_000_000n, alice.address, rules).split).toBeNull()
})

test('sends to someone who only has a Cardano wallet, without giving away spare ada', async () => {
  const head = await headWith(10_000_000n, 100_000_000n)
  const { split, withdrawal } = buildSend(await head.utxos([alice.address]), [{ address: carol.address, amount: 15_000_000n }], alice.address, rules)
  await head.pay(alice.sign(split!.hex))
  await head.withdraw(alice.sign(withdrawal.hex))
  expect((await head.activity([alice.address]))[0]).toMatchObject({ kind: 'withdrawal', amount: -15_000_000n, others: [carol.address], pending: true })
  await new Promise((r) => setTimeout(r, 20))
  const got = head.cardanoUtxos([carol.address])
  expect(balance(got, token)).toBe(15_000_000n)
  expect(balance(got, 'lovelace')).toBeLessThan(1_300_000n)
  expect(await head.utxos([carol.address])).toEqual([])
  expect((await head.activity([alice.address]))[0]!.pending).toBeUndefined()
})

test('sends to several Cardano wallets at once, and pays someone in the head along the way', async () => {
  const head = await headWith(20_000_000n, 100_000_000n)
  const dave = person(4)
  const each = (p: typeof bob, amount = 15_000_000n) => ({ address: p.address, amount })
  const before = await head.utxos([alice.address])
  const { split, withdrawal } = buildSend(before, [each(carol), each(dave, 5_000_000n)], alice.address, rules, [each(bob)], 'Prizes')
  expect(isZero(subtract(sum(withdrawal.outputs), split!.outputs[0]!.value))).toBe(true)
  await head.pay(alice.sign(split!.hex))
  await head.withdraw(alice.sign(withdrawal.hex))
  expect(balance(await head.utxos([bob.address]), token)).toBe(15_000_000n)
  expect(balance(await head.utxos([alice.address]), token)).toBe(65_000_000n)
  expect((await head.activity([alice.address])).map((a) => [a.kind, a.amount, a.others])).toEqual([
    ['withdrawal', -20_000_000n, [carol.address, dave.address]],
    ['payment', -15_000_000n, [bob.address]],
  ])
  await new Promise((r) => setTimeout(r, 20))
  for (const [p, amount] of [[carol, 15_000_000n], [dave, 5_000_000n]] as const) expect(balance(head.cardanoUtxos([p.address]), token)).toBe(amount)
  // Money already in one piece of the right size needs no split.
  const parcel = utxo(alice.address, split!.outputs[0]!.value)
  expect(buildSend([parcel], [each(carol), each(dave, 5_000_000n)], alice.address, rules).split).toBeNull()
})

test('money sent to Cardano carries enough ada at both addresses', () => {
  // The address of a phone wallet has two parts, so it is longer and needs more ada.
  const long = addressFromBytes(concat(Uint8Array.of(0), parseAddress(alice.address).bytes.slice(1), new Uint8Array(28)))
  for (const [from, to] of [[long, carol.address], [alice.address, long]] as const) {
    const { split, withdrawal } = buildSend([utxo(from, { lovelace: 10_000_000n, [token]: 40_000_000n })], [{ address: to, amount: 15_000_000n }], from, rules)
    for (const o of [...split!.outputs, ...withdrawal.outputs]) expect(o.value.lovelace).toBeGreaterThanOrEqual(minLovelace(o, rules.coinsPerByte))
  }
})

test('shares of a split bill always cover it', () => {
  expect(shareOf(30_000_000n, 3)).toBe(10_000_000n)
  expect(shareOf(10_000_000n, 3)).toBe(3_340_000n)
  for (const total of [1n, 9_990_000n, 123_456_789n]) for (let n = 1; n <= 30; n++) expect(shareOf(total, n) * BigInt(n)).toBeGreaterThanOrEqual(total)
  const r = newRequest(alice.address, 3_340_000n, 'Dinner', 2)
  expect(readRequest(new URL(requestLink(r, 'https://example.com/app.html')).hash, 'preprod')).toEqual(r)
  const atRegister = { ...r, till: 'ab'.repeat(12) }
  expect(readRequest(new URL(requestLink(atRegister, 'https://example.com/app.html')).hash, 'preprod')).toEqual(atRegister)
})

test('friends can owe different amounts on one link', async () => {
  const shares = [{ name: 'Maya & Co', amount: 12_400_000n }, { name: 'Sam', amount: 8_000_000n }]
  const r = { ...newRequest(alice.address, 1n, 'Dinner'), ...splitUp(shares) }
  const link = new URL(requestLink(r, 'https://example.com/app.html')).hash
  expect(readRequest(link, 'preprod')).toEqual(r)
  expect(() => readRequest(link.replace(/&owes=8/, ''), 'preprod')).toThrow('incomplete')

  const head = await headWith(10_000_000n, 1n)
  for (const who of [bob, carol]) head.give(who.address, 'head', { lovelace: 5_000_000n, [token]: 50_000_000n })
  const pay = async (who: typeof bob, amount: bigint, i: number) =>
    head.pay(who.sign(buildPayment(await head.utxos([who.address]), [{ address: alice.address, amount }], who.address, rules, paymentNote(shareRequest(r, i))).hex))
  await pay(bob, 8_000_000n, 1)
  // Paying Maya's share with too little doesn't count.
  await pay(carol, 8_000_000n, 0)
  let past = await head.activity([alice.address])
  expect(paidShares(r, past)).toEqual([null, bob.address])
  expect(reminder(r, past)).toBe('Still to pay for Dinner: Maya & Co 12.40 USDCx')
  await pay(carol, 12_400_000n, 0)
  past = await head.activity([alice.address])
  expect(payersOf(r, past)).toEqual([carol.address, bob.address])
  expect(showNote(past[0]!.note!)).toBe('Dinner')
})

test('deposits arrive in the head, with change left on Cardano', async () => {
  const head = new PracticeHead(1)
  head.give(alice.address, 'cardano', { lovelace: 20_000_000n, [token]: 50_000_000n })
  const mine = head.cardanoUtxos([alice.address])
  const plan = planDeposit(mine, 20_000_000n, 5_000_000n, alice.address, rules)
  const draft = await head.draftDeposit(plan)
  checkDraft(draft, plan, mine.map((u) => u.ref))
  await head.submitDeposit(alice.sign(draft))
  expect(await head.deposits([alice.address])).toHaveLength(1)
  await new Promise((r) => setTimeout(r, 40))
  expect((await head.utxos([alice.address]))[0]!.value).toEqual({ lovelace: 5_000_000n, [token]: 20_000_000n })
  expect(head.cardanoUtxos([alice.address])[0]!.value).toEqual({ lovelace: 15_000_000n, [token]: 30_000_000n })
})

test('a deposit draft that takes too much is not signed', () => {
  const mine = [utxo(alice.address, { lovelace: 20_000_000n, [token]: 50_000_000n }), utxo(alice.address, { lovelace: 30_000_000n })]
  const plan = planDeposit(mine, 20_000_000n, 5_000_000n, alice.address, rules)
  const refs = mine.map((u) => u.ref)
  const script = carol.address
  const change = { address: alice.address, value: subtract(mine[0]!.value, plan.deposit.value) }
  const deposit = { address: script, value: plan.deposit.value }
  expect(() => checkDraft(buildTx(plan.inputs, [deposit, change]).hex, plan, refs)).not.toThrow()
  expect(() => checkDraft(buildTx(plan.inputs, [deposit]).hex, plan, refs)).toThrow(/nothing was signed/)
  expect(() => checkDraft(buildTx(mine, [deposit, change]).hex, plan, refs)).toThrow(/nothing was signed/)
})

test('payment links carry the request, and damaged ones are refused', () => {
  const r = newRequest(alice.address, 12_500_000n, 'Table 4 & tip')
  const hash = new URL(requestLink(r, 'https://example.com/')).hash
  expect(readRequest(hash, 'preprod')).toEqual(r)
  expect(showNote(paymentNote(r))).toBe('Table 4 & tip')
  expect(readRequest('#pay', 'preprod')).toBeNull()
  expect(() => readRequest(hash, 'mainnet')).toThrow(/test network/)
  expect(() => readRequest(hash.replace('12.5', '-3'), 'preprod')).toThrow()
})

test('a till sticker always leads to the same shop', () => {
  const till = { key: 'ab'.repeat(16), name: 'Corner Café & Co' }
  const { to } = { to: person(1).address }
  const link = tillLink(till, to, 'https://example.com/app.html?practice')
  expect(link).toBe(tillLink(till, to, 'https://example.com/app.html?practice'))
  expect(link).not.toContain(till.key)
  const hash = new URL(link).hash
  expect(readTill(hash, 'preprod')).toMatchObject({ to, name: till.name })
  expect(readRequest(hash, 'preprod')).toBeNull()
  expect(() => readTill(hash, 'mainnet')).toThrow(/test network/)
  expect(() => readTill('#till?id=1', 'preprod')).toThrow(/incomplete/)
})
