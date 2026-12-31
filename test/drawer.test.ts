import { beforeEach, expect, test } from 'vitest'
import { DRAWERS_AT_ONCE, after, buildCollect, buildOpen, buildSale, checkDrawer, drawerAddress, drawerDatum } from '../src/core/drawer'
import { balance } from '../src/core/payments'
import { PracticeHead } from '../src/core/practiceHead'
import { type UnsignedTx, buildTx } from '../src/core/tx'
import { type Utxo, addValues, amountOf, subtract } from '../src/core/value'
import { person, rules, token } from './helpers'

type Person = ReturnType<typeof person>
const [office, maya, thief] = [1, 2, 3].map(person) as [Person, Person, Person]
const AT = drawerAddress('preprod')
const [ONE, TWO] = ['01'.repeat(12), '02'.repeat(12)] as const

let head: PracticeHead
const mine = (p: Person) => head.utxos([p.address])
const pay = (p: Person, tx: UnsignedTx) => head.pay(p.sign(tx.hex))
const drawer = async (id: string) => (await head.utxos([AT])).find((u) => u.datum === drawerDatum(office.address, id, token))!
const sell = async (p: Person, id: string, amount: bigint) => pay(p, buildSale(await drawer(id), amount, await mine(p), p.address, rules, [], 'Lantern Market #0a1b2c3d4e'))

beforeEach(async () => {
  head = new PracticeHead(1)
  for (const p of [office, maya, thief]) head.give(p.address, 'head', { lovelace: 50_000_000n, [token]: 100_000_000n })
  await pay(office, buildOpen([ONE, TWO], await mine(office), office.address, 'preprod', rules))
})

test('customers fill a drawer without losing any ada, and it stays one output', async () => {
  const ada = balance(await mine(maya), 'lovelace')
  for (const amount of [4_500_000n, 1n, 12_000_000n]) await sell(maya, ONE, amount)
  expect(balance(await mine(maya), 'lovelace')).toBe(ada)
  expect(balance(await mine(maya), token)).toBe(100_000_000n - 16_500_001n)
  expect(await head.utxos([AT])).toHaveLength(2)
  expect(amountOf((await drawer(ONE)).value, token)).toBe(16_500_001n)
  expect((await head.activity([maya.address]))[0]).toMatchObject({ kind: 'payment', amount: -12_000_000n, lovelace: 0n, others: [AT] })
})

test('someone can pay with everything they have', async () => {
  await sell(maya, ONE, 100_000_000n)
  expect(balance(await mine(maya), token)).toBe(0n)
  await expect(sell(maya, ONE, 1n)).rejects.toThrow('more USDCx')
})

test('head office empties all of its drawers at once, and they stay open', async () => {
  await sell(maya, ONE, 4_500_000n)
  await sell(thief, TWO, 7_000_000n)
  const ada = balance(await mine(office), 'lovelace')
  await pay(office, buildCollect([await drawer(ONE), await drawer(TWO)], await mine(office), office.address, rules, []))
  expect(balance(await mine(office), token)).toBe(111_500_000n)
  expect(balance(await mine(office), 'lovelace')).toBe(ada)
  await sell(maya, ONE, 1_000_000n)
  await pay(office, buildCollect([await drawer(ONE), await drawer(TWO)], await mine(office), office.address, rules, [], true))
  expect(await head.utxos([AT])).toEqual([])
  expect(balance(await mine(office), 'lovelace')).toBe(50_000_000n)
  expect(balance(await mine(office), token)).toBe(112_500_000n)
})

test('nobody else gets anything out', async () => {
  await sell(maya, ONE, 40_000_000n)
  const d = await drawer(ONE)
  await expect(pay(thief, buildCollect([d], await mine(thief), thief.address, rules, []))).rejects.toThrow('Only head office')
  const forged = buildCollect([d], [...(await mine(thief))], office.address, rules, [])
  await expect(pay(thief, forged)).rejects.toThrow('Missing signature')
  const own = await mine(thief)
  const take = (redeemer: string, kept: Utxo['value'], more: Partial<Utxo> = {}) => {
    const sale = buildSale(d, 1n, own, thief.address, rules, [])
    const outputs = [{ ...sale.outputs[0]!, value: kept, ...more }, { address: thief.address, value: subtract(addValues(d.value, ...own.map((u) => u.value)), kept) }]
    return pay(thief, buildTx(own, outputs, undefined, { input: d, redeemer, script: '00', costs: [] }))
  }
  const less = subtract(d.value, { [token]: 1n })
  await expect(take('d87980', less)).rejects.toThrow('Only head office')
  await expect(take('d87a80', less)).rejects.toThrow('doesn’t pay')
  await expect(take('d87a80', addValues(less, { [token]: 2n, lovelace: -1_000n }))).rejects.toThrow('doesn’t pay')
  await expect(take('d87a80', addValues(d.value, { [token]: 1n }), { datum: drawerDatum(thief.address, ONE, token) })).rejects.toThrow('doesn’t pay')
  expect(await drawer(ONE)).toEqual(d)
})

test('one payment can’t count for two drawers', async () => {
  const [a, b] = [await drawer(ONE), await drawer(TWO)]
  const own = await mine(thief)
  const sale = buildSale(a, 5_000_000n, own, thief.address, rules, [])
  const run = (input: Utxo) => ({ input, redeemer: 'd87a80', script: '00', costs: [] })
  const change = { address: thief.address, value: subtract(addValues(a.value, b.value, ...own.map((u) => u.value)), sale.outputs[0]!.value) }
  await expect(pay(thief, buildTx(own, [sale.outputs[0]!, change], undefined, [run(a), run(b)]))).rejects.toThrow('doesn’t pay')
})

test('a phone refuses a drawer that isn’t this shop’s register', async () => {
  const good = await drawer(ONE)
  const check = (u: Utxo, owner = office.address, id: string = ONE) => () => checkDrawer(u, 'preprod', owner, id, token)
  expect(check(good)()).toBe(good)
  expect(check(good, thief.address)).toThrow('nothing was paid')
  expect(check(good, office.address, TWO)).toThrow('nothing was paid')
  expect(check({ ...good, address: thief.address })).toThrow('nothing was paid')
})

test('transactions can follow each other without waiting', async () => {
  const more = Array.from({ length: DRAWERS_AT_ONCE }, (_, i) => (i + 16).toString(16).repeat(12))
  head.give(office.address, 'head', { lovelace: 100_000_000n })
  let own = await mine(office)
  for (const ids of [more.slice(0, 20), more.slice(20)]) {
    const tx = buildOpen(ids, own, office.address, 'preprod', rules)
    own = after(own, tx, office.address)
    await pay(office, tx)
  }
  expect(own.map((u) => u.ref).sort()).toEqual((await mine(office)).map((u) => u.ref).sort())
  const all = (await head.utxos([AT])).filter((u) => u.datum !== drawerDatum(office.address, ONE, token)).slice(0, DRAWERS_AT_ONCE)
  const tx = buildCollect(all, own, office.address, rules, [], true)
  await pay(office, tx)
  expect(tx.hex.length / 2).toBeLessThan(16_000)
})
