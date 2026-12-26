// Runs the server against a real hydra-node in offline mode: a real head ledger, without Cardano.
// Needs Docker. Start it with `npm run test:node`.
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import plutus from '../../contracts/plutus.json'
import { createApp } from '../../server/app'
import { toHydraUtxo, writeHydra } from '../../server/hydra'
import { findAdaBack } from '../../src/core/adaBack'
import { type Head, type Status, readOut } from '../../src/core/api'
import { buildPayment, buildSplit, buildWithdrawal } from '../../src/core/payments'
import { type Repeat, payNext } from '../../src/core/repeat'
import { buildTx, decodeTx, minLovelace } from '../../src/core/tx'
import { type Offer, buildAccept, buildOffer, buildTakeBack, offerAddress, readOffer } from '../../src/core/trade'
import { type Utxo, type Value, addValues, subtract } from '../../src/core/value'
import { person, rules, token, utxo } from '../helpers'

const IMAGE = 'ghcr.io/cardano-scaling/hydra-node:2.5.0'
const NAME = `hydrax-test-${process.pid}`
const PORT = 14001
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const alice = person(1)
const bob = person(2)
let app: ReturnType<typeof createApp>
let base: string
const historyFile = join(mkdtempSync(join(tmpdir(), 'hydrax-history-')), 'preprod.jsonl')

const get = async (path: string) => (await fetch(base + path)).json()
const post = async (path: string, cborHex: string) => (await fetch(base + path, { method: 'POST', body: JSON.stringify({ cborHex }) })).json()
const money = async (address: string): Promise<Utxo[]> => (await get(`/api/utxos?addresses=${address}`)).map(readOut)
const held = async (address: string) => (await money(address)).reduce((n, u) => n + (u.value[token] ?? 0n), 0n)
const ready = () => vi.waitFor(async () => expect((await get('/api/status')) as Status).toMatchObject({ ready: true }), { timeout: 30_000, interval: 200 })

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hydrax-node-'))
  chmodSync(dir, 0o777)
  writeFileSync(join(dir, 'utxo.json'), writeHydra(toHydraUtxo([utxo(alice.address, { lovelace: 20_000_000n, [token]: 100_000_000n })])))
  copyFileSync(new URL('protocol-parameters.json', import.meta.url), join(dir, 'pp.json'))
  docker('run', '--rm', '-v', `${dir}:/data`, IMAGE, 'gen-hydra-key', '--output-file', '/data/hydra')
  docker('run', '-d', '--name', NAME, '-p', `127.0.0.1:${PORT}:4001`, '-v', `${dir}:/data`, IMAGE,
    '--offline-head-seed', '0001', '--initial-utxo', '/data/utxo.json', '--hydra-signing-key', '/data/hydra.sk',
    '--ledger-protocol-parameters', '/data/pp.json', '--persistence-dir', '/data/state', '--api-host', '0.0.0.0', '--api-port', '4001')
  app = createApp({ hydraUrl: `http://127.0.0.1:${PORT}`, network: 'preprod', minDeposit: 1n, historyFile })
  await new Promise<void>((done) => app.server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  await ready()
  await vi.waitFor(async () => expect(await held(alice.address)).toBe(100_000_000n), { timeout: 30_000, interval: 200 })
}, 90_000)

afterAll(() => {
  app?.stop()
  try {
    docker('rm', '-f', NAME)
  } catch {}
})

test('the node accepts a payment, and both sides see it', async () => {
  const tx = buildPayment(await money(alice.address), [{ address: bob.address, amount: 25_000_000n }], alice.address, rules, 'Lunch')
  expect(await post('/api/pay', alice.sign(tx.hex))).toEqual({ confirmed: true })
  await vi.waitFor(async () => {
    expect(await held(bob.address)).toBe(25_000_000n)
    expect(await held(alice.address)).toBe(75_000_000n)
    expect((await get(`/api/activity?addresses=${bob.address}`))[0]).toMatchObject({ amount: '25000000', note: 'Lunch', others: [alice.address] })
  })
})

test('the ada that came with a payment goes back, checked against the signed payment', async () => {
  const head = { utxos: async (a: string[]) => (await get(`/api/utxos?addresses=${a}`)).map(readOut), transaction: async (id: string) => (await get(`/api/transaction?id=${id}`)).cborHex } as unknown as Head
  // Bob needs some ada of his own first.
  const topUp = { address: bob.address, value: { lovelace: 5_000_000n } }
  const mine = await money(alice.address)
  const all = addValues(...mine.map((u) => u.value))
  expect(await post('/api/pay', alice.sign(buildTx(mine, [topUp, { address: alice.address, value: subtract(all, topUp.value) }]).hex))).toEqual({ confirmed: true })
  const ada = async (address: string) => addValues(...(await money(address)).map((u) => u.value)).lovelace!
  const before = await ada(alice.address)
  const back = await findAdaBack(head, bob.address, [bob.address], rules, new Set())
  expect(back!.outputs[0]!.address).toBe(alice.address)
  expect(await post('/api/pay', bob.sign(back!.hex))).toEqual({ confirmed: true })
  expect(await ada(alice.address)).toBe(before + back!.outputs[0]!.value.lovelace!)
  expect(await findAdaBack(head, bob.address, [bob.address], rules, new Set())).toBeNull()
})

test('a repeat payment goes out once per date, and the same signed payment is refused a second time', async () => {
  const head = {
    utxos: async (a: string[]) => (await get(`/api/utxos?addresses=${a}`)).map(readOut),
    activity: async (a: string[]) => (await get(`/api/activity?addresses=${a}&all=yes`)).map((x: Record<string, string>) => ({ ...x, amount: BigInt(x.amount!), lovelace: BigInt(x.lovelace!) })),
    pay: async (hex: string) => (await post('/api/pay', hex)).confirmed as boolean,
  } as unknown as Head
  let kept: Repeat = { ref: 'a1b2c3d400', to: bob.address, amount: 1_000_000n, note: 'Rent', every: 'month', times: 2, start: 0, done: 0 }
  let signed = ''
  const payer = { head, address: alice.address, addresses: [alice.address], rules, lag: 100, sign: async (tx: { hex: string }) => (signed = alice.sign(tx.hex)), save: (r: Repeat) => void (kept = r) }
  await payNext(kept, payer)
  expect(kept).toMatchObject({ done: 1, sending: undefined })
  // The app closed after sending, before it could note that it was paid.
  const { txId, inputs } = { txId: decodeTx(signed).txId, inputs: decodeTx(signed).inputs }
  kept = { ...kept, done: 0, sending: { hex: signed, txId, inputs } }
  const before = (await get(`/api/activity?addresses=${bob.address}&all=yes`)).length
  await payNext(kept, payer)
  expect(kept.done).toBe(1)
  expect((await get(`/api/activity?addresses=${bob.address}&all=yes`)).length).toBe(before)
  expect((await post('/api/pay', signed)).confirmed).toBeUndefined()
})

test('trades: the real contract lets through what was agreed, and nothing else', async () => {
  const { contractCosts } = await get('/api/status')
  const costs = contractCosts.map(BigInt) as bigint[]
  const at = offerAddress('preprod')
  const offers = async () => (await money(at)).map((u) => readOffer(u, rules)!)
  const held = async (p: typeof alice) => addValues(...(await money(p.address)).map((u) => u.value))
  const send = async (p: typeof alice, tx: { hex: string }) => post('/api/pay', p.sign(tx.hex))
  const offer = async (give: 'usdcx' | 'ada') => expect(await send(alice, buildOffer(await money(alice.address), give, 2_000_000n, 3_000_000n, alice.address, 'preprod', rules))).toEqual({ confirmed: true })
  const start = [await held(alice), await held(bob)]

  await offer('usdcx')
  await offer('usdcx')
  const [one, two] = (await offers()) as [Offer, Offer]
  expect(one).toMatchObject({ owner: alice.address, usdcx: 2_000_000n, ada: -3_000_000n })

  // Bob tries to cheat.
  const bobs = await money(bob.address)
  const rest = (out: Value, ...inputs: Utxo[]) => ({ address: bob.address, value: subtract(addValues(...inputs.map((u) => u.value)), out) })
  const accept = { input: one.utxo, script: plutus.validators[0]!.compiledCode, costs, redeemer: 'd87a8100' }
  const less = { ...one.price, lovelace: one.price.lovelace! - 1n }
  const refused = async (tx: { hex: string }) => expect((await send(bob, tx)).error).toMatch(/rejected/)
  await refused(buildTakeBack(one, bobs, bob.address, rules, costs))
  await refused(buildTx(bobs, [{ address: alice.address, value: less }, rest(less, ...bobs, one.utxo)], undefined, accept))
  await refused(buildTx(bobs, [{ address: bob.address, value: one.price }, rest(one.price, ...bobs, one.utxo)], undefined, accept))
  await refused(buildTx(bobs, [{ address: alice.address, value: one.price, datum: '00' }, rest(one.price, ...bobs, one.utxo)], undefined, accept))
  expect(await offers()).toHaveLength(2)

  // Then he pays, and Alice takes the other offer back.
  expect(await send(bob, buildAccept(one, bobs, bob.address, rules, costs))).toEqual({ confirmed: true })
  expect(await send(alice, buildTakeBack(two, await money(alice.address), alice.address, rules, costs))).toEqual({ confirmed: true })
  await offer('ada')
  expect(await send(bob, buildAccept((await offers())[0]!, await money(bob.address), bob.address, rules, costs))).toEqual({ confirmed: true })
  expect(await offers()).toEqual([])
  // One trade each way, so everyone is back where they were. No fee was charged.
  expect([await held(alice), await held(bob)]).toEqual(start)
})

test('the node agrees with the app about the least ada, and refuses bad payments', async () => {
  const mine = await money(alice.address)
  const pay = (lovelace: bigint) => {
    const out = { address: bob.address, value: { lovelace, [token]: 1_000_000n } }
    const total = mine.reduce((n, u) => ({ l: n.l + u.value.lovelace!, t: n.t + (u.value[token] ?? 0n) }), { l: 0n, t: 0n })
    return buildTx(mine, [out, { address: alice.address, value: { lovelace: total.l - lovelace, [token]: total.t - 1_000_000n } }])
  }
  const least = minLovelace({ address: bob.address, value: { lovelace: 0n, [token]: 1_000_000n } }, rules.coinsPerByte)
  expect((await post('/api/pay', alice.sign(pay(least - 1n).hex))).error).toBeTruthy()
  expect((await post('/api/pay', bob.sign(pay(least).hex))).error).toBeTruthy()
  const good = alice.sign(pay(least).hex)
  expect(await post('/api/pay', good)).toEqual({ confirmed: true })
  expect((await post('/api/pay', good)).error).toMatch(/already made/)
})

// Offline mode has no Cardano to settle on, so this ends once the operators have approved the withdrawal.
test('a withdrawal leaves the head', async () => {
  const before = await held(alice.address)
  const { split, output } = buildSplit(await money(alice.address), 10_000_000n, alice.address, rules)
  if (split) expect(await post('/api/pay', alice.sign(split.hex))).toEqual({ confirmed: true })
  expect(await post('/api/withdraw', alice.sign(buildWithdrawal(output, alice.address).hex))).toEqual({})
  await vi.waitFor(async () => expect(await held(alice.address)).toBe(before - 10_000_000n))
}, 30_000)

test('history survives a restart of the node, without duplicates', async () => {
  const path = `/api/activity?addresses=${alice.address},${bob.address}`
  const before = await get(path)
  docker('restart', '-t', '5', NAME)
  await ready()
  await vi.waitFor(async () => expect(await get(path)).toEqual(before), { timeout: 20_000, interval: 200 })
}, 60_000)

test('history survives a restart of the server, and losing the node', async () => {
  const path = `/api/activity?addresses=${bob.address}`
  const before = await get(path)
  expect(before).toHaveLength(7)
  app.stop()
  docker('rm', '-f', NAME)
  app = createApp({ hydraUrl: `http://127.0.0.1:${PORT}`, network: 'preprod', minDeposit: 1n, historyFile })
  await new Promise<void>((done) => app.server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  expect(await get(path)).toEqual(before)
})
