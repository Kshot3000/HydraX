import { beforeEach, expect, test } from 'vitest'
import blueprint from '../contracts/plutus.json'
import { payerOf } from '../src/core/adaBack'
import { concat, fromHex } from '../src/core/bytes'
import { balance } from '../src/core/payments'
import { addressFromBytes } from '../src/core/network'
import { PracticeHead } from '../src/core/practiceHead'
import { type Offer, buildAccept, buildOffer, buildTakeBack, offerAddress, rateOf, readOffer } from '../src/core/trade'
import { hash224 } from '../src/core/tx'
import { person, rules, token, utxo } from './helpers'

const [maya, shop, thief] = [1, 2, 3].map(person) as [ReturnType<typeof person>, ReturnType<typeof person>, ReturnType<typeof person>]
const AT = offerAddress('preprod')

let head: PracticeHead
beforeEach(() => {
  head = new PracticeHead(1)
  for (const p of [maya, shop, thief]) head.give(p.address, 'head', { lovelace: 50_000_000n, [token]: 100_000_000n })
})
const mine = (p: typeof maya) => head.utxos([p.address])
const holds = async (p: typeof maya) => [balance(await mine(p), token), balance(await mine(p), 'lovelace')]
const offers = async () => (await head.utxos([AT])).map((u) => readOffer(u, rules)!)
const offer = async (p: typeof maya, give: 'usdcx' | 'ada', usdcx: bigint, ada: bigint) => {
  await head.pay(p.sign(buildOffer(await mine(p), give, usdcx, ada, p.address, 'preprod', rules).hex))
  return (await offers()).at(-1)!
}
const accept = async (p: typeof maya, o: Offer) => head.pay(p.sign(buildAccept(o, await mine(p), p.address, rules, []).hex))

test('the app uses the contract that was built and tested', () => {
  for (const { compiledCode, hash } of blueprint.validators) expect(hash224(concat(Uint8Array.of(3), fromHex(compiledCode)))).toBe(hash)
  // Open offers wait at this address, so it must never change.
  expect(blueprint.validators.find((v) => v.title === 'offer.offer.spend')!.hash).toBe('954e8e4e99aefa8f627838e58a2bc4089448802070621932b7ea6052')
})

test.each([
  ['usdcx', 10_000_000n, 25_000_000n],
  ['ada', 4_000_000n, 10_000_000n],
] as const)('giving %s, both sides end up with exactly what was agreed', async (give, usdcx, ada) => {
  const o = await offer(maya, give, usdcx, ada)
  const sign = give === 'usdcx' ? 1n : -1n
  expect(o).toMatchObject({ owner: maya.address, usdcx: sign * usdcx, ada: -sign * ada })
  expect(rateOf(o)).toBe(2.5)
  await accept(shop, o)
  expect(await holds(shop)).toEqual([100_000_000n + sign * usdcx, 50_000_000n - sign * ada])
  expect(await holds(maya)).toEqual([100_000_000n - sign * usdcx, 50_000_000n + sign * ada])
  expect(await offers()).toEqual([])
  await expect(accept(thief, o)).rejects.toThrow('already spent')
  // The ada in a trade was paid for, so none of it goes back.
  const got = (await mine(maya)).find((u) => u.ref.endsWith('#0'))!
  expect(payerOf((await head.transaction(got.ref.split('#')[0]!))!, got, [maya.address])).toBeNull()
  expect((await head.activity([shop.address]))[0]).toMatchObject({ amount: sign * usdcx, lovelace: -sign * ada, others: [maya.address], trade: true })
  expect((await head.activity([maya.address]))[0]).toMatchObject({ others: [shop.address], trade: true })
})

test('the owner can take an offer back, and nobody else', async () => {
  const o = await offer(maya, 'usdcx', 10_000_000n, 25_000_000n)
  const stolen = buildTakeBack(o, await mine(thief), thief.address, rules, [])
  await expect(head.pay(thief.sign(stolen.hex))).rejects.toThrow('Missing signature')
  const lying = buildTakeBack({ ...o, owner: thief.address }, await mine(thief), thief.address, rules, [])
  await expect(head.pay(thief.sign(lying.hex))).rejects.toThrow('Only the owner')
  await head.pay(maya.sign(buildTakeBack(o, await mine(maya), maya.address, rules, []).hex))
  expect(await holds(maya)).toEqual([100_000_000n, 50_000_000n])
})

test('it refuses to offer what would be stuck or worthless', async () => {
  const money = await mine(maya)
  const make = (give: 'usdcx' | 'ada', usdcx: bigint, ada: bigint) => () => buildOffer(money, give, usdcx, ada, maya.address, 'preprod', rules)
  expect(make('ada', 1_000_000n, 100_000n)).toThrow('at least 1 ada')
  expect(make('ada', 0n, 1_000_000n)).toThrow('above zero')
  expect(make('usdcx', 101_000_000n, 1_000_000n)).toThrow('1.00 more USDCx')
  // Offering every last ada would leave nothing to take the offer back with.
  expect(make('ada', 1_000_000n, 48_900_000n)).toThrow('more ada')
})

test('things at the contract that aren’t a clear trade are ignored', async () => {
  const o = await offer(maya, 'usdcx', 10_000_000n, 25_000_000n)
  const u = o.utxo
  expect(readOffer(u, rules)).not.toBeNull()
  const strange = [
    { ...u, datum: undefined },
    { ...u, datum: '00' },
    { ...u, datum: 'zz' },
    { ...u, datum: u.datum!.slice(0, -2) },
    { ...u, address: maya.address },
    { ...u, value: { ...u.value, ['ff'.repeat(28)]: 1n } }, // comes with junk
    { ...u, value: { lovelace: 2_000_000n } }, // gives nothing
    { ...u, value: { lovelace: 90_000_000n, [token]: 1n } }, // free money, which nobody means
  ]
  for (const s of strange) expect(readOffer(s, rules)).toBeNull()
  expect(readOffer(u, { ...rules, token: 'ee'.repeat(33) })).toBeNull()
})

test('a phone wallet’s longer address survives the trip through the contract', () => {
  const [pay, stake] = [new Uint8Array(28).fill(1), new Uint8Array(28).fill(2)]
  for (const type of [0x00, 0x20]) {
    const address = addressFromBytes(concat(Uint8Array.of(type), pay, stake))
    const tx = buildOffer([utxo(address, { lovelace: 50_000_000n, [token]: 9_000_000n })], 'ada', 5_000_000n, 9_000_000n, address, 'preprod', rules)
    expect(readOffer({ ref: `${tx.txId}#0`, ...tx.outputs[0]! }, rules)!.owner).toBe(address)
  }
})
