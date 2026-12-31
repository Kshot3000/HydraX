// Runs the real server against a stand-in that speaks the hydra-node API (2.5.0 message formats).
import { type Server, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { createApp } from '../server/app'
import { parseHydra, toHydraUtxo, writeHydra } from '../server/hydra'
import { type DepositPlan, buildPayment, buildWithdrawal, planDeposit } from '../src/core/payments'
import { toJson } from '../src/core/api'
import { newTillKey, readBill, tillId } from '../src/core/till'
import type { Utxo } from '../src/core/value'
import { person, rules, token, utxo } from './helpers'

const alice = person(1)
const bob = person(2)
let ledger: Utxo[] = []
let calls: { route: string; body: any }[]
let answer: Record<string, { status: number; body: unknown }>
let node: Server
let service: Server
const lookups: string[] = []
let sockets: WebSocketServer
let app: ReturnType<typeof createApp>
let base: string

const greetings = { tag: 'Greetings', headStatus: 'Open', chainSyncedStatus: 'InSync', networkInfo: { networkConnected: true, peersInfo: {} }, env: { otherParties: [{ vkey: 'aa' }] } }
const emit = (e: object) => sockets.clients.forEach((c) => c.send(writeHydra({ timestamp: '2026-12-25T06:00:00Z', ...e })))
const listen = (s: Server) => new Promise<string>((done) => s.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)))
const get = async (path: string) => (await fetch(base + path)).json()
const post = async (path: string, body: unknown) => {
  const res = await fetch(base + path, { method: 'POST', body: toJson(body) })
  return { status: res.status, body: await res.json() }
}

beforeAll(async () => {
  node = createServer(async (req, res) => {
    let text = ''
    for await (const part of req) text += part
    const route = `${req.method} ${req.url}`
    calls.push({ route, body: text && parseHydra(text) })
    const a = route === 'GET /snapshot/utxo' ? { status: 200, body: toHydraUtxo(ledger) } : route === 'GET /protocol-parameters' ? { status: 200, body: { utxoCostPerByte: 4310n } } : (answer[route] ?? { status: 400, body: 'Resource not found' })
    res.writeHead(a.status, { 'content-type': 'application/json' }).end(writeHydra(a.body))
  })
  sockets = new WebSocketServer({ server: node })
  sockets.on('connection', (s) => s.send(writeHydra(greetings)))
  const hydraUrl = await listen(node)
  calls = []
  service = createServer((req, res) => {
    lookups.push(`${req.headers.project_id} ${req.url}`)
    const page = Number(new URL(req.url!, 'http://x').searchParams.get('page'))
    const u = (output_index: number) => ({ tx_hash: 'cd'.repeat(32), output_index, amount: [{ unit: 'lovelace', quantity: '2000000' }, { unit: token, quantity: '9007199254740993' }], data_hash: null, inline_datum: null, reference_script_hash: null })
    if (req.url!.includes(bob.address)) return res.writeHead(404).end('{"status_code":404}')
    if (!req.url!.includes(alice.address)) return res.writeHead(500).end('broken')
    res.end(JSON.stringify(page === 1 ? Array.from({ length: 100 }, (_, i) => u(i)) : [{ ...u(100), inline_datum: '00' }]))
  })
  app = createApp({ hydraUrl, network: 'preprod', minDeposit: 1_000_000n, confirmTimeoutMs: 300, cardano: { url: await listen(service), key: 'secret' } })
  base = await listen(app.server)
  await vi.waitFor(async () => expect((await get('/api/status')).ready).toBe(true))
})
afterAll(() => {
  app.stop()
  sockets.close()
  node.close()
  service.close()
})
beforeEach(() => {
  calls = []
  answer = {}
  ledger = [utxo(alice.address, { lovelace: 9_000_000n, [token]: 2n ** 60n + 1n }), utxo(bob.address, { lovelace: 2_000_000n })]
  emit({ tag: 'NodeSynced' })
})

test('looks up what a phone wallet holds on Cardano, and keeps the key to itself', async () => {
  const [mine, again] = await Promise.all([1, 2].map(() => get(`/api/cardano?addresses=${alice.address}`)))
  expect(mine).toHaveLength(101)
  expect(mine[0]).toEqual({ ref: `${'cd'.repeat(32)}#0`, address: alice.address, value: { lovelace: '2000000', [token]: '9007199254740993' } })
  expect(mine[100].special).toBe(true)
  expect(again).toEqual(mine)
  expect(lookups).toHaveLength(2) // two pages, asked for once
  expect(lookups[0]).toMatch(/^secret /)
  expect(await get(`/api/cardano?addresses=${bob.address}`)).toEqual([])
  const failed = await get(`/api/cardano?addresses=${person(9).address}`)
  expect(failed.error).toMatch(/can’t be looked up/)
  expect(JSON.stringify(failed)).not.toContain('secret')
})

test('shows a shop’s bill at its till, and only the shop can change it', async () => {
  const key = newTillKey()
  const at = `/api/till?id=${tillId(key)}`
  const bill = { amount: 4_500_000n, note: 'Flat white', ref: '00112233aa', people: 1 }
  expect(await get(at)).toEqual({ bill: null })
  expect((await post('/api/till', { key, bill })).status).toBe(200)
  expect(readBill((await get(at)).bill)).toEqual(bill)
  for (const bad of [{ key: tillId(key), bill }, { key, bill: { ...bill, amount: -1n } }, { key, bill: { ...bill, note: 'x'.repeat(41) } }, { key, bill: { ...bill, people: 1.5 } }]) expect((await post('/api/till', bad)).status).toBe(400)
  expect((await get(at)).bill.amount).toBe('4500000')
  await post('/api/till', { key, bill: null })
  expect(await get(at)).toEqual({ bill: null })

  // A paid bill goes away by itself, once everyone who shares it has paid.
  await post('/api/till', { key, bill: { ...bill, people: 2 } })
  const share = alice.sign(buildPayment(ledger.slice(0, 1), [{ address: bob.address, amount: bill.amount }], alice.address, rules, `Flat white #${bill.ref}`).hex)
  answer['POST /transaction'] = { status: 400, body: 'Not enough money' }
  await post('/api/pay', { cborHex: share })
  expect((await get(at)).bill.people).toBe(2)
  answer['POST /transaction'] = { status: 200, body: { tag: 'SubmitTxConfirmed', snapshotNumber: 1 } }
  await post('/api/pay', { cborHex: share })
  expect((await get(at)).bill.people).toBe(1)
  await post('/api/pay', { cborHex: share })
  expect(await get(at)).toEqual({ bill: null })
})

test('tells a web shop whether an order was paid', async () => {
  const ask = (q: object) => fetch(`${base}/api/paid?${new URLSearchParams({ to: bob.address, amount: '4.50', ref: '0a1b2c3d4e', ...q })}`)
  const first = await ask({})
  expect(first.headers.get('access-control-allow-origin')).toBe('*')
  expect(await first.json()).toEqual({ paid: false, received: '0.00', payments: [] })
  expect((await fetch(`${base}/api/status`)).headers.get('access-control-allow-origin')).toBeNull()

  emit({ ...greetings, snapshotUtxo: toHydraUtxo(ledger) })
  const pay = (from: Utxo, amount: bigint, note: string) => {
    const tx = buildPayment([from], [{ address: bob.address, amount }], alice.address, rules, note)
    emit({ tag: 'SnapshotConfirmed', snapshot: { confirmed: [{ txId: tx.txId, cborHex: alice.sign(tx.hex) }] } })
    return { id: tx.txId, change: { ...tx.outputs[1]!, ref: `${tx.txId}#1` } }
  }
  const one = pay(ledger[0]!, 2_000_000n, 'Order 7 #0a1b2c3d4e')
  await vi.waitFor(async () => expect(await (await ask({})).json()).toMatchObject({ paid: false, received: '2.00' }))
  const two = pay(one.change, 2_500_000n, 'Order 7 #0a1b2c3d4e')
  await vi.waitFor(async () => expect(await (await ask({})).json()).toMatchObject({ paid: true, received: '4.50', payments: [{ id: one.id }, { id: two.id }] }))
  // Another order, another price, or the payer's own change don't count.
  expect(await (await ask({ ref: '0a1b2c3d4f' })).json()).toMatchObject({ paid: false })
  expect(await (await ask({ amount: '4.51' })).json()).toMatchObject({ paid: false })
  expect(await (await ask({ to: alice.address })).json()).toMatchObject({ paid: false, received: '0.00' })
  // One payment to two people says what each of them got.
  const both = buildPayment([two.change], [{ address: bob.address, amount: 1_000_000n }, { address: person(3).address, amount: 2_000_000n }], alice.address, rules)
  emit({ tag: 'SnapshotConfirmed', snapshot: { confirmed: [{ txId: both.txId, cborHex: alice.sign(both.hex) }] } })
  await vi.waitFor(async () => expect((await get(`/api/activity?addresses=${alice.address}&all=yes`))[0].parts).toMatchObject([{ address: bob.address, amount: '1000000' }, { address: person(3).address, amount: '2000000' }]))
  for (const bad of [{ ref: 'x' }, { amount: '0' }, { amount: '' }, { to: 'addr' }]) expect((await ask(bad)).status).toBe(400)
})

test('reports the head, and shows each person only their own money, exactly', async () => {
  expect(await get('/api/status')).toMatchObject({ mode: 'live', parties: 2, coinsPerByte: '4310' })
  await vi.waitFor(async () => {
    const mine = await get(`/api/utxos?addresses=${alice.address}`)
    expect(mine).toHaveLength(1)
    expect(mine[0].value[token]).toBe((2n ** 60n + 1n).toString())
  })
  expect((await get('/api/utxos?addresses=nonsense')).error).toMatch(/not a valid/)
})

test('passes payments to the head and explains refusals', async () => {
  const tx = alice.sign(buildPayment(ledger.slice(0, 1), [{ address: bob.address, amount: 1_000_000n }], alice.address, rules, 'Tea').hex)
  answer['POST /transaction'] = { status: 200, body: { tag: 'SubmitTxConfirmed', snapshotNumber: 1 } }
  expect((await post('/api/pay', { cborHex: tx })).body).toEqual({ confirmed: true })
  expect(calls.find((c) => c.route === 'POST /transaction')!.body.cborHex).toBe(tx)
  answer['POST /transaction'] = { status: 202, body: { tag: 'SubmitTxSubmitted' } }
  expect((await post('/api/pay', { cborHex: tx })).body).toEqual({ confirmed: false })
  // The usual case: the node accepts first, and confirms a moment later.
  const later = alice.sign(buildPayment(ledger.slice(0, 1), [{ address: bob.address, amount: 2n }], alice.address, rules).hex)
  setTimeout(() => emit({ tag: 'SnapshotConfirmed', snapshot: { confirmed: [{ cborHex: later }] } }), 100)
  expect((await post('/api/pay', { cborHex: later })).body).toEqual({ confirmed: true })
  answer['POST /transaction'] = { status: 400, body: { tag: 'SubmitTxInvalid', validationError: 'BadInputsUTxO' } }
  expect(await post('/api/pay', { cborHex: tx })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/already spent/) } })

  emit({ ...greetings, snapshotUtxo: toHydraUtxo(ledger) })
  emit({ tag: 'SnapshotConfirmed', snapshot: { confirmed: [{ cborHex: tx }] } })
  await vi.waitFor(async () => expect((await get(`/api/activity?addresses=${bob.address}`))[0]).toMatchObject({ amount: '1000000', note: 'Tea', others: [alice.address] }))
})

test('drafts deposits, and only submits what it drafted', async () => {
  const wallet = [utxo(alice.address, { lovelace: 20_000_000n, [token]: 50_000_000n })]
  const plan: DepositPlan = planDeposit(wallet, 20_000_000n, 5_000_000n, alice.address, rules)
  answer['POST /commit'] = { status: 200, body: { type: 'Tx ConwayEra', description: '', cborHex: plan.blueprint.hex } }
  answer['POST /cardano-transaction'] = { status: 200, body: { tag: 'TransactionSubmitted' } }
  expect((await post('/api/deposit/submit', { cborHex: alice.sign(plan.blueprint.hex) })).status).toBe(400)

  const draft = await post('/api/deposit/draft', plan)
  expect(draft.body.cborHex).toBe(plan.blueprint.hex)
  const sent = calls.find((c) => c.route === 'POST /commit')!.body
  expect(sent.changeAddress).toBe(alice.address)
  expect(sent.utxo[wallet[0]!.ref].value).toEqual({ lovelace: 20_000_000n, [token.slice(0, 56)]: { [token.slice(56)]: 50_000_000n } })
  expect((await post('/api/deposit/submit', { cborHex: alice.sign(draft.body.cborHex) })).status).toBe(200)

  answer['POST /commit'] = { status: 400, body: { tag: 'DepositTooLow', providedValue: 1n, minimumValue: 6_100_000n } }
  expect((await post('/api/deposit/draft', plan)).body.error).toMatch(/at least 6.1 ada/)
  expect((await post('/api/deposit/draft', { blueprint: 1 })).status).toBe(400)
})

test('follows a deposit from Cardano into the balance, and a withdrawal back', async () => {
  const out = utxo(alice.address, { lovelace: 5_000_000n, [token]: 7_000_000n })
  const id = out.ref.split('#')[0]!
  const deposits = () => get(`/api/deposits?addresses=${alice.address}`)
  emit({ tag: 'CommitRecorded', utxoToCommit: toHydraUtxo([out]), pendingDeposit: id, deadline: '2026-12-25T09:00:00Z' })
  await vi.waitFor(async () => expect(await deposits()).toMatchObject([{ id, stage: 'seen', amount: '7000000' }]))
  emit({ tag: 'DepositActivated', depositTxId: id })
  await vi.waitFor(async () => expect((await deposits())[0].stage).toBe('active'))
  emit({ tag: 'CommitApproved', utxoToCommit: toHydraUtxo([out]) })
  await vi.waitFor(async () => expect((await deposits())[0].stage).toBe('approved'))
  emit({ tag: 'CommitFinalized', depositTxId: id })
  await vi.waitFor(async () => expect(await deposits()).toEqual([]))
  const leaving = toHydraUtxo([utxo(alice.address, out.value)])
  emit({ tag: 'DecommitApproved', decommitTxId: 'ab'.repeat(32), utxoToDecommit: leaving })
  await vi.waitFor(async () => expect((await get(`/api/activity?addresses=${alice.address}`))[0]).toMatchObject({ kind: 'withdrawal', pending: true }))
  emit({ tag: 'DecommitFinalized', distributedUTxO: leaving })
  await vi.waitFor(async () => {
    const seen = await get(`/api/activity?addresses=${alice.address}`)
    expect(seen.slice(0, 2).map((a: any) => [a.kind, a.amount])).toEqual([['withdrawal', '-7000000'], ['deposit', '7000000']])
    expect(seen[0].pending).toBeUndefined()
  })
})

test('shows the sender a withdrawal that goes to someone else', async () => {
  const mine = utxo(alice.address, { lovelace: 3_000_000n, [token]: 4_000_000n })
  emit({ ...greetings, snapshotUtxo: toHydraUtxo([mine]) })
  const tx = buildWithdrawal(mine, bob.address)
  emit({ tag: 'DecommitRequested', decommitTx: { cborHex: alice.sign(tx.hex) } })
  emit({ tag: 'DecommitApproved', decommitTxId: tx.txId, utxoToDecommit: {} })
  await vi.waitFor(async () => expect((await get(`/api/activity?addresses=${alice.address}`))[0]).toMatchObject({ kind: 'withdrawal', amount: '-4000000', others: [bob.address], pending: true }))
})

test('stops taking payments when the head is not usable, and never exposes other node commands', async () => {
  emit({ tag: 'HeadIsClosed' })
  await vi.waitFor(async () => expect(await get('/api/status')).toMatchObject({ ready: false, problem: 'The Hydra head is not open' }))
  emit({ tag: 'HeadIsOpen' })
  await vi.waitFor(async () => expect((await get('/api/status')).ready).toBe(true))
  for (const path of ['/api/close', '/api/snapshot', '/api/config', '/../.env', '/%2e%2e/.env']) expect((await fetch(base + path)).status).toBe(404)
})

test('limits how often one visitor can make the operator pay Cardano fees', async () => {
  let last = 0
  for (let i = 0; i < 8; i++) last = (await post('/api/deposit/recover', { id: 'x' })).status
  expect(last).toBe(429)
})
