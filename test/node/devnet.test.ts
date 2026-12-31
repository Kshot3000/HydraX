// Settles a deposit and a withdrawal on a private Cardano network, with a real cardano-node and hydra-node.
// Needs Docker and git. Start it with `npm run test:node`.
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createApp } from '../../server/app'
import { openHead } from '../../server/openHead'
import { type Head, readOut, toJson } from '../../src/core/api'
import { buildCollectOnCardano, buildOpen, buildSale, checkDrawer, drawerAddress } from '../../src/core/drawer'
import { buildPayment, buildSend, buildSplit, buildWithdrawal, checkDraft, planDeposit } from '../../src/core/payments'
import { planPayout, runPayout } from '../../src/core/payout'
import { type CardanoRules, buildOffer, buildTakeBackOnCardano, offerAddress, readOffer } from '../../src/core/trade'
import type { Utxo } from '../../src/core/value'
import { person } from '../helpers'
import { cardanoService, closeHead, onCardano, soon, startDevnet, stopDevnet } from './devnet'

const alice = person(1)
const bob = person(2)
const carol = person(3)

let token: string
let give: Awaited<ReturnType<typeof startDevnet>>['give']
let rules: { token: string; coinsPerByte: bigint }
let app: ReturnType<typeof createApp>
let base: string
let hydraUrl: string
const get = async (path: string) => (await fetch(base + path)).json()
const post = async (path: string, body: unknown) => (await fetch(base + path, { method: 'POST', body: toJson(body) })).json()
const money = async (address: string): Promise<Utxo[]> => (await get(`/api/utxos?addresses=${address}`)).map(readOut)
const sum = (utxos: Utxo[]) => utxos.reduce((n, u) => n + (u.value[token] ?? 0n), 0n)

beforeAll(async () => {
  const net = await startDevnet()
  give = net.give
  hydraUrl = net.hydraUrl
  token = net.token
  rules = { token, coinsPerByte: 4310n }
  await net.give(alice.address, 500_000_000n, 60_000_000n)
  app = createApp({ hydraUrl: net.hydraUrl, network: 'preprod', minDeposit: 1n, token, cardano: await cardanoService() })
  await new Promise<void>((done) => app.server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  await soon(async () => expect((await get('/api/status')).problem).toBe('The Hydra head is not open'))
  await openHead(net.hydraUrl, net.opened, 10_000)
  await soon(async () => expect((await get('/api/status')).ready).toBe(true))
}, 200_000)

afterAll(() => {
  app?.stop()
  stopDevnet()
})

test('a deposit made on Cardano can be spent in the head', async () => {
  const wallet = onCardano(alice.address)
  const plan = planDeposit(wallet, 100_000_000n, 40_000_000n, alice.address, rules)
  const draft = await post('/api/deposit/draft', plan)
  expect(draft.error).toBeUndefined()
  checkDraft(draft.cborHex, plan, wallet.map((u) => u.ref))
  expect(await post('/api/deposit/submit', { cborHex: alice.sign(draft.cborHex) })).toEqual({})
  await soon(async () => expect(await get(`/api/deposits?addresses=${alice.address}`)).toHaveLength(1))
  await soon(async () => expect(sum(await money(alice.address))).toBe(100_000_000n))
  await soon(async () => expect(await get(`/api/deposits?addresses=${alice.address}`)).toEqual([]))
  expect(sum(onCardano(alice.address))).toBe(400_000_000n)

  const tx = buildPayment(await money(alice.address), [{ address: bob.address, amount: 30_000_000n }], alice.address, rules)
  expect(await post('/api/pay', { cborHex: alice.sign(tx.hex) })).toEqual({ confirmed: true })
  expect((await get(`/api/activity?addresses=${alice.address}`)).map((a: any) => [a.kind, a.amount])).toEqual([['payment', '-30000000'], ['deposit', '100000000']])
}, 100_000)

test('part of a balance can be withdrawn to Cardano', async () => {
  const { split, output } = buildSplit(await money(bob.address), 30_000_000n, bob.address, rules)
  expect(split).toBeNull()
  // Alice takes out part of hers, which needs a split first.
  const part = buildSplit(await money(alice.address), 20_000_000n, alice.address, rules)
  expect(await post('/api/pay', { cborHex: alice.sign(part.split!.hex) })).toEqual({ confirmed: true })
  expect(await post('/api/withdraw', { cborHex: alice.sign(buildWithdrawal(part.output, alice.address).hex) })).toEqual({})
  await soon(() => expect(sum(onCardano(alice.address))).toBe(420_000_000n))
  expect(sum(await money(alice.address))).toBe(50_000_000n)
  await soon(async () => {
    const [latest] = await get(`/api/activity?addresses=${alice.address}`)
    expect(latest).toMatchObject({ kind: 'withdrawal', amount: '-20000000' })
    expect(latest.pending).toBeUndefined()
  })
  // She also pays Carol, who only has a Cardano wallet.
  const send = buildSend(await money(alice.address), [{ address: carol.address, amount: 5_000_000n }], alice.address, rules)
  expect(await post('/api/pay', { cborHex: alice.sign(send.split!.hex) })).toEqual({ confirmed: true })
  expect(await post('/api/withdraw', { cborHex: alice.sign(send.withdrawal.hex) })).toEqual({})
  await soon(() => expect(sum(onCardano(carol.address))).toBe(5_000_000n))
  await soon(async () => expect((await get(`/api/activity?addresses=${alice.address}`))[0]).toMatchObject({ amount: '-5000000', others: [carol.address] }))
  // The head goes on working, and Bob can withdraw all he has.
  expect(await post('/api/withdraw', { cborHex: bob.sign(buildWithdrawal(output, bob.address).hex) })).toEqual({})
  await soon(() => expect(sum(onCardano(bob.address))).toBe(30_000_000n))
}, 100_000)

test('one send reaches twenty Cardano wallets', async () => {
  const net = Array.from({ length: 20 }, (_, i) => person(100 + i).address)
  const send = buildSend(await money(alice.address), net.map((address) => ({ address, amount: 1_000_000n })), alice.address, rules, [{ address: bob.address, amount: 2_000_000n }])
  expect(await post('/api/pay', { cborHex: alice.sign(send.split!.hex) })).toEqual({ confirmed: true })
  expect(await post('/api/withdraw', { cborHex: alice.sign(send.withdrawal.hex) })).toEqual({})
  await soon(() => expect(sum(onCardano(net[19]!))).toBe(1_000_000n))
  for (const address of net) expect(sum(onCardano(address))).toBe(1_000_000n)
  expect(sum(await money(bob.address))).toBe(2_000_000n)
}, 100_000)

test('a list is paid in batches, and one that is asked for twice goes out once', async () => {
  const people = Array.from({ length: 23 }, (_, i) => person(150 + i).address)
  await give(alice.address, 30_000_000n, 60_000_000n)
  const wallet = onCardano(alice.address)
  const deposit = planDeposit(wallet, 30_000_000n, 50_000_000n, alice.address, rules)
  const had = sum(await money(alice.address))
  await post('/api/deposit/submit', { cborHex: alice.sign((await post('/api/deposit/draft', deposit)).cborHex) })
  await soon(async () => expect(sum(await money(alice.address))).toBe(had + 30_000_000n))
  await soon(async () => expect(await get(`/api/deposits?addresses=${alice.address}`)).toEqual([]))
  const send = async (path: string, cborHex: string) => {
    const { error, confirmed } = await post(path, { cborHex })
    if (error) throw new Error(error)
    return confirmed
  }
  let twice = 0
  const heard: string[] = []
  const head = {
    utxos: money,
    activity: (a: string[]) => get(`/api/activity?addresses=${a}`),
    pay: (hex: string) => send('/api/pay', hex),
    withdraw: async (hex: string) => {
      if (!twice++) await send('/api/withdraw', hex)
      return send('/api/withdraw', hex)
    },
  } as unknown as Head
  const rows = [{ address: bob.address, amount: 1_000_000n, line: 1 }, ...people.map((address, i) => ({ address, amount: 500_000n, line: i + 2 }))]
  const before = sum(await money(bob.address))
  const plan = await planPayout(head, rows)
  expect(plan.batches.map((b) => [b.cardano, b.rows.length])).toEqual([[false, 1], [true, 20], [true, 3]])
  const end = await runPayout(plan, { head, address: alice.address, addresses: [alice.address], rules, sign: async (tx) => alice.sign(tx.hex), save: () => {}, progress: (p) => heard.push(p), stopped: () => false, wait: 1000 })
  expect(end.batches.map((b) => b.state)).toEqual(['sent', 'sent', 'sent'])
  await soon(() => expect(sum(onCardano(people[22]!))).toBe(500_000n))
  for (const address of people) expect(sum(onCardano(address))).toBe(500_000n)
  expect(sum(await money(bob.address))).toBe(before + 1_000_000n)
  expect(heard.some((h) => h.includes('waits'))).toBe(true)
}, 100_000)

test('after the head closes, offers and cash drawers wait on Cardano and only their owner gets them back', async () => {
  const at = offerAddress('preprod')
  const terms = await import('../../src/core/network')
  const was = terms.USDCX.preprod
  terms.USDCX.preprod = token // The stand-in for USDCx on this network
  const offer = buildOffer(await money(alice.address), 'usdcx', 4_000_000n, 6_000_000n, alice.address, 'preprod', rules)
  terms.USDCX.preprod = was
  expect(await post('/api/pay', { cborHex: alice.sign(offer.hex) })).toEqual({ confirmed: true })
  // Alice also has a shop with two registers, where Bob buys something.
  const ids = ['01', '02'].map((n) => n.repeat(12))
  expect(await post('/api/pay', { cborHex: alice.sign(buildOpen(ids, await money(alice.address), alice.address, 'preprod', rules).hex) })).toEqual({ confirmed: true })
  const costs = (await get('/api/status')).contractCosts.map(BigInt)
  const drawer = checkDrawer(readOut((await get(`/api/drawer?id=${ids[0]}&owner=${alice.address}`)).drawer), 'preprod', alice.address, ids[0]!, token)
  expect(await post('/api/pay', { cborHex: bob.sign(buildSale(drawer, 1_500_000n, await money(bob.address), bob.address, rules, costs).hex) })).toEqual({ confirmed: true })
  const inHead = sum(await money(alice.address))
  const before = sum(onCardano(alice.address))
  await closeHead(hydraUrl)
  await soon(() => expect(sum(onCardano(alice.address))).toBe(before + inHead))
  // Nothing may be shown twice, once in the head and once on Cardano.
  expect(await get('/api/status')).toMatchObject({ ready: false, empty: true, problem: expect.stringContaining('on Cardano') })

  const left = await soon(async () => {
    const [u] = (await get(`/api/cardano?addresses=${at}`)).map(readOut)
    return readOffer(u, rules)!
  })
  expect(left).toMatchObject({ owner: alice.address, usdcx: 4_000_000n, ada: -6_000_000n })
  const { contractCosts, ...rest } = await get('/api/cardano/rules')
  const cardano = { ...Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, BigInt(v as string)])), contractCosts: contractCosts.map(BigInt) } as CardanoRules
  // Carol says she is the owner, and signs for it.
  await give(carol.address, 1n, 9_000_000n)
  const theft = buildTakeBackOnCardano({ ...left, owner: carol.address }, onCardano(carol.address), carol.address, cardano)
  expect((await post('/api/offer/reclaim', { cborHex: carol.sign(theft.hex) })).error).toBeTruthy()
  // The server doesn't pass on anything else.
  const own = buildWithdrawal(onCardano(carol.address)[0]!, carol.address)
  expect((await post('/api/offer/reclaim', { cborHex: carol.sign(own.hex) })).error).toMatch('no longer there')

  const back = buildTakeBackOnCardano(left, onCardano(alice.address), alice.address, cardano)
  expect(await post('/api/offer/reclaim', { cborHex: alice.sign(back.hex) })).toEqual({})
  await soon(() => expect(onCardano(at)).toEqual([]))
  expect(sum(onCardano(alice.address))).toBe(before + inHead + 4_000_000n)

  const shut = await soon(async () => {
    const found = (await get(`/api/cardano?addresses=${drawerAddress('preprod')}`)).map(readOut) as Utxo[]
    expect(found).toHaveLength(2)
    return found
  })
  const robbed = buildCollectOnCardano(shut, onCardano(carol.address), carol.address, cardano)
  expect((await post('/api/offer/reclaim', { cborHex: carol.sign(robbed.hex) })).error).toBeTruthy()
  const collected = buildCollectOnCardano(shut, onCardano(alice.address), alice.address, cardano)
  expect(await post('/api/offer/reclaim', { cborHex: alice.sign(collected.hex) })).toEqual({})
  await soon(() => expect(onCardano(drawerAddress('preprod'))).toEqual([]))
  expect(sum(onCardano(alice.address))).toBe(before + inHead + 5_500_000n)
}, 100_000)
