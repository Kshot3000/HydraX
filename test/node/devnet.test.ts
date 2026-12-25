// Settles a deposit and a withdrawal on a private Cardano network, with a real cardano-node and hydra-node.
// Needs Docker and git. Start it with `npm run test:node`.
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createApp } from '../../server/app'
import { openHead } from '../../server/openHead'
import { readOut, toJson } from '../../src/core/api'
import { buildPayment, buildSend, buildSplit, buildWithdrawal, checkDraft, planDeposit } from '../../src/core/payments'
import type { Utxo } from '../../src/core/value'
import { person } from '../helpers'
import { onCardano, soon, startDevnet, stopDevnet } from './devnet'

const alice = person(1)
const bob = person(2)
const carol = person(3)

let token: string
let rules: { token: string; coinsPerByte: bigint }
let app: ReturnType<typeof createApp>
let base: string
const get = async (path: string) => (await fetch(base + path)).json()
const post = async (path: string, body: unknown) => (await fetch(base + path, { method: 'POST', body: toJson(body) })).json()
const money = async (address: string): Promise<Utxo[]> => (await get(`/api/utxos?addresses=${address}`)).map(readOut)
const sum = (utxos: Utxo[]) => utxos.reduce((n, u) => n + (u.value[token] ?? 0n), 0n)

beforeAll(async () => {
  const net = await startDevnet()
  token = net.token
  rules = { token, coinsPerByte: 4310n }
  await net.give(alice.address, 500_000_000n, 60_000_000n)
  app = createApp({ hydraUrl: net.hydraUrl, network: 'preprod', minDeposit: 1n, token })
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
