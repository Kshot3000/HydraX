// A chain of shops on the real server, with a stand-in for the hydra-node that keeps a ledger.
import { createHmac } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { type Server, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { createApp } from '../server/app'
import { parseHydra, toHydraUtxo, writeHydra } from '../server/hydra'
import { isPublic } from '../server/webhooks'
import { GONE, type Payer, payRegister } from '../src/core/checkout'
import { buildCollect, buildFloats, buildOpen, drawerAddress } from '../src/core/drawer'
import { balance, buildPayment } from '../src/core/payments'
import { checkTx } from '../src/core/practiceHead'
import { hookSecret, newRegister, registerKey } from '../src/core/registerKeys'
import { type Chain, type Charge, type ShopEvent, chargeNote, receivedOf, refundedOf, taxOn } from '../src/core/shops'
import { newTillKey } from '../src/core/till'
import { addSignatures } from '../src/core/tx'
import type { TxOut } from '../src/core/value'
import { liveHead } from '../src/app/liveHead'
import { liveDesk } from '../src/retail/liveDesk'
import { floatWallet } from '../src/core/registerKeys'
import { person, rules, token } from './helpers'

const [office, maya, sam] = [1, 2, 3].map(person) as ReturnType<typeof person>[] as [ReturnType<typeof person>, ReturnType<typeof person>, ReturnType<typeof person>]
const CHAIN_KEY = newTillKey()
const KEY_1 = registerKey(CHAIN_KEY, 0)
const till = (n: number) => newRegister(CHAIN_KEY, n, `Register ${n + 1}`, 'preprod')
const plan: Omit<Chain, 'id'> = {
  name: 'Lantern Market',
  owner: office.address,
  stores: [
    { id: '001', name: 'Harbor Street', tax: 8875, registers: [till(0), till(1)] },
    { id: '002', name: 'Old Mill', tax: 0, registers: [till(2)] },
  ],
  items: [{ code: '4011', name: 'Bananas', price: 1_250_000n, untaxed: true }],
  next: 3,
  hook: { url: 'https://pos.example.com/hydrax', secret: hookSecret(CHAIN_KEY) },
}

const ledger = new Map<string, TxOut>([
  [`${'a1'.repeat(32)}#0`, { address: office.address, value: { lovelace: 40_000_000n, [token]: 50_000_000n } }],
  [`${'a2'.repeat(32)}#0`, { address: maya.address, value: { lovelace: 5_000_000n, [token]: 100_000_000n } }],
  [`${'a3'.repeat(32)}#0`, { address: sam.address, value: { lovelace: 5_000_000n, [token]: 100_000_000n } }],
])
let node: Server
let sockets: WebSocketServer
let config: Parameters<typeof createApp>[0]
let app: ReturnType<typeof createApp>
let base = ''
const sent: { url: string; secret: string; body: string }[] = []
const realFetch = globalThis.fetch
const start = async () => {
  app = createApp(config)
  await new Promise<void>((done) => app.server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  await vi.waitFor(async () => expect((await liveHead.status()).ready).toBe(true))
}

beforeAll(async () => {
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => realFetch(new URL(url, base || undefined), init))
  node = createServer(async (req, res) => {
    let text = ''
    for await (const part of req) text += part
    const answer = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(writeHydra(body))
    if (req.url === '/snapshot/utxo') return answer(200, toHydraUtxoWithData())
    if (req.url === '/protocol-parameters') return answer(200, { utxoCostPerByte: 4310n })
    const { cborHex } = parseHydra(text)
    try {
      const tx = checkTx(cborHex, ledger, rules.coinsPerByte)
      tx.inputs.forEach((ref) => ledger.delete(ref))
      tx.outputs.forEach((o, i) => ledger.set(`${tx.txId}#${i}`, o))
      sockets.clients.forEach((c) => c.send(writeHydra({ tag: 'SnapshotConfirmed', timestamp: new Date().toISOString(), snapshot: { confirmed: [{ cborHex }] } })))
      answer(200, {})
    } catch (e) {
      answer(400, /already spent/.test((e as Error).message) ? { tag: 'SubmitTxInvalid', validationError: 'BadInputsUTxO' } : (e as Error).message)
    }
  })
  sockets = new WebSocketServer({ server: node })
  sockets.on('connection', (s) => s.send(writeHydra({ tag: 'Greetings', headStatus: 'Open', chainSyncedStatus: 'InSync' })))
  await new Promise<void>((done) => node.listen(0, '127.0.0.1', done))
  const dir = mkdtempSync(join(tmpdir(), 'hydrax-shops-'))
  config = { hydraUrl: `http://127.0.0.1:${(node.address() as AddressInfo).port}`, network: 'preprod', minDeposit: 1n, historyFile: join(dir, 'history'), shopFile: join(dir, 'shops'), notify: async (url, secret, body) => void sent.push({ url, secret, body }) }
  await start()
})
afterAll(() => {
  app.stop()
  sockets.close()
  node.close()
  vi.unstubAllGlobals()
})
const toHydraUtxoWithData = () => {
  const all = [...ledger].map(([ref, o]) => ({ ref, ...o }))
  const out = toHydraUtxo(all)
  for (const u of all) if (u.datum) out[u.ref]!.inlineDatumRaw = u.datum
  return out
}

const hq = liveDesk(CHAIN_KEY)
const one = liveDesk(KEY_1)
const payer = (p: typeof maya): Payer => ({ address: p.address, addresses: [p.address], sign: async (hex) => p.sign(hex) })
const status = { network: 'preprod' as const, contractCosts: [] }
const billFor = (c: Charge) => ({ to: office.address, till: c.register, amount: c.amount, ref: c.id, note: chargeNote(c) })
const pay = (c: Charge, p = maya) => payRegister(liveHead, status, rules, billFor(c), payer(p))
const get = async (desk: typeof hq, id: string) => (await desk.charges(0, Date.now() + 1000)).find((c) => c.id === id)!

test('head office sets up its chain, and each register only sees itself', async () => {
  expect(await hq.chain()).toBeNull()
  await expect(one.save(plan)).resolves.toMatchObject({ name: 'Lantern Market' }) // a key nobody uses yet can start a chain
  await expect(hq.save(plan)).rejects.toThrow('belongs to another chain')
  app.stop()
  config.shopFile += '-2'
  await start()

  expect(await hq.save(plan)).toMatchObject({ name: 'Lantern Market', next: 3 })
  expect((await hq.chain())!.stores.map((s) => s.registers.length)).toEqual([2, 1])
  const seen = (await one.chain())!
  expect(seen.stores).toEqual([{ ...plan.stores[0], registers: [till(0)] }])
  expect(seen.items[0]!.price).toBe(1_250_000n)
  expect(seen).not.toHaveProperty('hook')
  await expect(one.save(plan)).rejects.toThrow('Not found')
  await expect(liveDesk(newTillKey()).sales(0, 1)).rejects.toThrow('Send a key')
  for (const bad of [{ stores: [{ ...plan.stores[0], tax: -1 }] }, { stores: [plan.stores[0], plan.stores[0]] }, { items: [{ code: 'a', name: 'A', price: -1n }] }, { name: '' }, { hook: { url: 'http://pos.example.com', secret: 'a'.repeat(32) } }])
    await expect(hq.save({ ...plan, ...bad } as typeof plan)).rejects.toThrow()

  const open = buildOpen(plan.stores.flatMap((s) => s.registers.map((r) => r.id)), await liveHead.utxos([office.address]), office.address, 'preprod', rules)
  expect(await liveHead.pay(office.sign(open.hex))).toBe(true)
  expect(await hq.drawers()).toHaveLength(3)
  expect(await one.drawers()).toHaveLength(1)
})

test('a sale at a register: the sticker shows it, the customer pays, and everyone hears', async () => {
  const heard: ShopEvent[] = []
  const next: ShopEvent[] = []
  let online = 0
  const stop = [one.follow((e) => heard.push(e), () => online++), liveDesk(registerKey(CHAIN_KEY, 1)).follow((e) => next.push(e), () => online++)]
  await vi.waitFor(() => expect(online).toBe(2))

  const charge = await one.charge({ amount: 13_610_000n, tax: 1_110_000n, cashier: 'Ana', order: 'T-1001', idempotencyKey: 'x1', lines: [{ name: 'Olive oil', count: 1, price: 12_500_000n }] })
  expect((await one.charge({ amount: 13_610_000n, idempotencyKey: 'x1' })).id).toBe(charge.id)
  expect(await liveHead.tillBill(till(0).id)).toEqual({ amount: 13_610_000n, note: 'Lantern Market', ref: charge.id, people: 1 })
  const ada = balance(await liveHead.utxos([maya.address]), 'lovelace')
  expect(await pay(charge)).toMatchObject({ confirmed: true })
  expect(balance(await liveHead.utxos([maya.address]), 'lovelace')).toBe(ada)
  expect(await liveHead.tillBill(till(0).id)).toBeNull()

  await vi.waitFor(() => expect(heard.map((e) => e.type)).toEqual(['charge.created', 'charge.paid']))
  expect(heard[1]!.charge).toMatchObject({ id: charge.id, cashier: 'Ana', payments: [{ amount: 13_610_000n, from: maya.address }] })
  expect(next).toEqual([])
  const note = sent.at(-1)!
  expect(note).toMatchObject({ url: 'https://pos.example.com/hydrax', secret: hookSecret(CHAIN_KEY) })
  expect(JSON.parse(note.body)).toMatchObject({ type: 'charge.paid', charge: { id: charge.id, state: 'paid', received: '13610000', order: 'T-1001' } })
  stop.forEach((s) => s())

  await expect(pay(charge, sam)).rejects.toThrow(GONE)
  expect(await hq.sales(0, Date.now() + 1000)).toMatchObject({ count: 1, sales: 13_610_000n, tax: 1_110_000n, stores: { '001': { count: 1 } } })
})

test('two customers at one drawer both get through, and a cancelled bill can’t be paid', async () => {
  const [a, b] = await Promise.all([one.charge({ amount: 2_000_000n }), one.charge({ amount: 3_000_000n })])
  const both = await Promise.all([pay(a, maya), pay(b, sam)])
  expect(both).toMatchObject([{ confirmed: true }, { confirmed: true }])
  const c = await one.charge({ amount: 1_000_000n })
  await one.cancel(c.id)
  await expect(pay(c)).rejects.toThrow(GONE)
  expect((await get(one, c.id)).cancelled).toBe(true)
})

test('counts only what really reached the shop', async () => {
  const c = await one.charge({ amount: 5_000_000n })
  // To someone else, with the right reference.
  const wrong = buildPayment(await liveHead.utxos([maya.address]), [{ address: sam.address, amount: 5_000_000n }], maya.address, rules, chargeNote(c))
  await liveHead.pay(maya.sign(wrong.hex))
  expect((await get(one, c.id)).payments).toEqual([])
  // Too little, and then the rest straight to head office from an app that knows no drawers.
  expect(await payRegister(liveHead, status, rules, { ...billFor(c), amount: 1_000_000n }, payer(maya))).toMatchObject({ confirmed: true })
  expect(await liveHead.tillBill(till(0).id)).toMatchObject({ amount: 4_000_000n })
  const rest = buildPayment(await liveHead.utxos([maya.address]), [{ address: office.address, amount: 4_000_000n }], maya.address, rules, chargeNote(c))
  await liveHead.pay(maya.sign(rest.hex))
  await vi.waitFor(async () => expect(receivedOf(await get(one, c.id))).toBe(5_000_000n))
  // A register at another store has a drawer of its own.
  const other = await hq.charge({ amount: 1_000_000n, register: till(2).id })
  await expect(get(one, other.id)).resolves.toBeUndefined()
  expect(await payRegister(liveHead, status, rules, { ...billFor(other), till: till(1).id }, payer(maya)).catch((e) => e.message)).toBe(GONE)
})

test('a refund comes out of the register’s float', async () => {
  const [sale] = (await one.charges(0, Date.now() + 1000)).filter((c) => c.order === 'T-1001')
  const float = floatWallet(KEY_1, 'preprod')
  await liveHead.pay(office.sign(buildFloats([float.address], 20_000_000n, await liveHead.utxos([office.address]), office.address, rules).hex))
  const back = buildPayment(await liveHead.utxos([float.address]), [{ address: sale!.payments[0]!.from, amount: 3_500_000n }], float.address, rules, chargeNote(sale!))
  await liveHead.pay(addSignatures(back.hex, float.sign(back.hex)))
  await vi.waitFor(async () => expect(refundedOf(await get(one, sale!.id))).toBe(3_500_000n))
  expect(await hq.sales(0, Date.now() + 1000)).toMatchObject({ refunds: 3_500_000n })
  expect(JSON.parse(sent.at(-1)!.body)).toMatchObject({ type: 'charge.refunded', charge: { refunded: '3500000' } })
})

test('head office collects everything, and the books survive a restart', async () => {
  const now = Date.now() + 1000
  const before = await hq.sales(0, now)
  const drawers = await hq.drawers()
  const inside = balance(drawers.map((d) => ({ ...d, special: false })), token)
  const had = balance(await liveHead.utxos([office.address]), token)
  await liveHead.pay(office.sign(buildCollect(drawers, await liveHead.utxos([office.address]), office.address, rules, []).hex))
  expect(balance(await liveHead.utxos([office.address]), token)).toBe(had + inside)
  expect(balance((await hq.drawers()).map((d) => ({ ...d, special: false })), token)).toBe(0n)
  app.stop()
  await start()
  expect(await hq.sales(0, now)).toEqual(before)
  const csv = (await (await hq.csv(0, now)).text()).split('\r\n')
  expect(csv).toHaveLength(8) // the names of the columns, six charges and the end
  expect(csv.find((l) => l.includes('T-1001'))).toMatch(/,001,Harbor Street,Register 1,Ana,T-1001,[0-9a-f]{10},paid,13.61,1.11,13.61,3.50,[0-9a-f]{64} [0-9a-f]{64}$/)
  expect(await liveHead.utxos([drawerAddress('preprod')])).toHaveLength(3)
})

test('sales tax is right to the cent', () => {
  expect(taxOn(12_500_000n, 8875)).toBe(1_110_000n)
  expect(taxOn(990_000n, 6000)).toBe(60_000n)
  expect(taxOn(100_000n, 5000)).toBe(10_000n) // half a cent goes up
  expect(taxOn(90_000n, 5000)).toBe(0n)
  expect(taxOn(1_000_000n, 0)).toBe(0n)
})

test('notifications can’t reach into the server’s own network', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', 'fe80::1', 'fc00::1', '::ffff:127.0.0.1', '2002:7f00:1::']) expect(isPublic(ip), ip).toBe(false)
  for (const ip of ['1.1.1.1', '8.8.8.8', '2606:4700::1111']) expect(isPublic(ip), ip).toBe(true)
  const { signature } = await import('../server/webhooks')
  expect(signature('s', '{}', 5)).toBe(`t=5,v1=${createHmac('sha256', 's').update('5.{}').digest('hex')}`)
})
