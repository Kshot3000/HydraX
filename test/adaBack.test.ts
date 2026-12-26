import { expect, test } from 'vitest'
import { KEEP, findAdaBack, payerOf } from '../src/core/adaBack'
import { balance, buildPayment } from '../src/core/payments'
import { PracticeHead } from '../src/core/practiceHead'
import { buildTx, decodeTx } from '../src/core/tx'
import type { Utxo } from '../src/core/value'
import { person, rules, token, utxo } from './helpers'

const [shop, maya, thief] = [1, 2, 3].map(person) as [ReturnType<typeof person>, ReturnType<typeof person>, ReturnType<typeof person>]

async function open(shopAda: bigint) {
  const head = new PracticeHead(1)
  head.give(shop.address, 'head', { lovelace: shopAda, [token]: 1_000_000n })
  head.give(maya.address, 'head', { lovelace: 5_000_000n, [token]: 50_000_000n })
  const pay = async (amount = 4_500_000n) => {
    const tx = buildPayment(await head.utxos([maya.address]), [{ address: shop.address, amount }], maya.address, rules, 'Tea #0a1b2c3d4e')
    await head.pay(maya.sign(tx.hex))
    return tx
  }
  const skip = new Set<string>()
  const giveBack = async () => {
    let n = 0
    for (; ; n++) {
      const tx = await findAdaBack(head, shop.address, [shop.address], rules, skip)
      if (!tx) return n
      await head.pay(shop.sign(tx.hex))
    }
  }
  const ada = async (p: typeof shop) => balance(await head.utxos([p.address]), 'lovelace')
  const money = async (p: typeof shop) => balance(await head.utxos([p.address]), token)
  return { head, pay, giveBack, ada, money, skip }
}

test('a regular customer never runs out of ada', async () => {
  const { pay, giveBack, ada, money, head } = await open(20_000_000n)
  for (let i = 0; i < 10; i++) {
    await pay()
    expect(await giveBack()).toBe(1)
    expect(await giveBack()).toBe(0) // never twice for the same payment
  }
  expect([await ada(maya), await money(maya)]).toEqual([5_000_000n, 5_000_000n])
  expect([await ada(shop), await money(shop)]).toEqual([20_000_000n, 46_000_000n])
  // Being sent back isn't a payment, so it doesn't go back again.
  expect(await findAdaBack(head, maya.address, [maya.address], rules, new Set())).toBeNull()
})

test('a newcomer first keeps enough ada to pay with', async () => {
  const { pay, giveBack, ada } = await open(1_000_000n)
  await pay()
  expect(await giveBack()).toBe(0)
  await pay()
  await pay()
  await giveBack()
  expect(await ada(shop)).toBeGreaterThanOrEqual(KEEP)
  expect((await ada(shop)) + (await ada(maya))).toBe(6_000_000n)
})

test('a server that lies cannot send the ada to someone else', async () => {
  const { head, pay } = await open(20_000_000n)
  const tx = await pay()
  const signed = (await head.transaction(tx.txId))!
  const got = (await head.utxos([shop.address])).find((u) => u.ref === `${tx.txId}#0`)!
  const mine = [shop.address]
  expect(payerOf(signed, got, mine)).toBe(maya.address)
  // Another transaction, another amount or another place in the transaction.
  const other = buildPayment([utxo(thief.address, { lovelace: 9_000_000n, [token]: 9_000_000n })], [{ address: shop.address, amount: 4_500_000n }], thief.address, rules)
  expect(payerOf(thief.sign(other.hex), got, mine)).toBeNull()
  expect(payerOf(signed, { ...got, value: { ...got.value, lovelace: got.value.lovelace! + 1n } }, mine)).toBeNull()
  expect(payerOf(signed, { ...got, ref: `${tx.txId}#1` }, mine)).toBeNull()
  expect(payerOf(signed, { ...got, ref: `${tx.txId}#7` }, mine)).toBeNull()
  // The shop's own change, passed off as a payment by the thief, who even adds a signature.
  const own = buildPayment(await head.utxos(mine), [{ address: thief.address, amount: 1_000_000n }], shop.address, rules)
  const change: Utxo = { ref: `${own.txId}#1`, ...own.outputs[1]! }
  for (const hex of [own.hex, thief.sign(own.hex), thief.sign(shop.sign(own.hex))]) expect(payerOf(hex, change, mine)).toBeNull()
  // And with everything answered by the liar, nothing gets signed.
  const liar = { utxos: async () => [change, utxo(shop.address, { lovelace: 50_000_000n })], transaction: async () => thief.sign(own.hex) } as unknown as PracticeHead
  expect(await findAdaBack(liar, shop.address, mine, rules, new Set())).toBeNull()
  expect(decodeTx(signed).signers).toHaveLength(1)
})

test('only what had to travel goes back, not ada given on purpose', async () => {
  const { head, giveBack, ada } = await open(20_000_000n)
  const mine = await head.utxos([maya.address])
  const tx = buildPayment(mine, [{ address: shop.address, amount: 1_000_000n }], maya.address, rules)
  // The same payment with one more ada in it.
  const [out, change] = tx.outputs as [Utxo, Utxo]
  const more = buildTx(tx.inputs, [{ ...out, value: { ...out.value, lovelace: out.value.lovelace! + 1_000_000n } }, { ...change, value: { ...change.value, lovelace: change.value.lovelace! - 1_000_000n } }])
  await head.pay(maya.sign(more.hex))
  await giveBack()
  expect(await ada(shop)).toBe(21_000_000n)
})
