// A busy hour at a chain of shops: how many sales a real Hydra node and the HydraX server take, and how long each one
// takes to be paid. Start it with `npm run bench`. Needs Docker. Options: registers, sales at each, sales per second, operators.
// With 1 to 3 operators, the head is opened on a private Cardano network, every operator runs a node and signs every
// sale, and the money is deposited first. Without, one node runs in offline mode.
import { fork } from 'node:child_process'
import { availableParallelism, cpus, tmpdir } from 'node:os'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DRAWERS_AT_ONCE, after, buildCollect, buildFloats, buildOpen, buildSale, drawerDatum } from '../../src/core/drawer'
import { readOut, toJson } from '../../src/core/api'
import { newRegister, registerKey } from '../../src/core/registerKeys'
import { chargeNote } from '../../src/core/shops'
import { newTillKey } from '../../src/core/till'
import { decodeTx } from '../../src/core/tx'
import { type Utxo, amountOf } from '../../src/core/value'
import { createApp } from '../../server/app'
import { openHead } from '../../server/openHead'
import { checkDraft, planDeposit } from '../../src/core/payments'
import { person, rules as preprod, utxo } from '../helpers'
import { cardanoService, onCardano, soon, startDevnet, stopDevnet } from './devnet'
import { docker, startOffline } from './offline'

const SERVING = process.argv[2] === 'serve'
const [REGISTERS = 200, EACH = 15, PACE = 0, OPERATORS = 0] = SERVING ? [] : process.argv.slice(2).map(Number)
const NODE = `hydrax-bench-${process.pid}`
const [NODE_PORT, PORT] = [14021, 14022]
const base = `http://127.0.0.1:${PORT}/api`
const PRICE = 4_500_000n
const say = (text: string) => console.log(text)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

const office = person(1)
// Everyone pays with a wallet of their own.
const customer = (i: number) => person(2 + (i % 250))
const chainKey = newTillKey()

async function call(path: string, body?: unknown, key?: string, method = body === undefined ? 'GET' : 'POST'): Promise<any> {
  const res = await fetch(base + path, { method, headers: key ? { authorization: `Bearer ${key}` } : {}, ...(body !== undefined && { body: toJson(body) }) })
  const data = (await res.json()) as any
  if (!res.ok) throw new Error(`${path}: ${data.error}`)
  return data
}
const inGroups = async <T, R>(all: T[], size: number, work: (group: T[]) => Promise<R[]>) => {
  const out: R[] = []
  for (let i = 0; i < all.length; i += size) out.push(...(await work(all.slice(i, i + size))))
  return out
}

if (SERVING) {
  // The server gets a process of its own, as it would have in use.
  const { hydraUrl, token, cardano, dir } = JSON.parse(process.argv[3]!)
  const { server } = createApp({ hydraUrl, network: 'preprod', minDeposit: 1n, token, cardano, historyFile: join(dir, 'history.jsonl'), shopFile: join(dir, 'shops.jsonl'), salesPerMinute: 1_000_000 })
  server.listen(PORT, '127.0.0.1')
  await new Promise(() => {})
}

let rules = preprod
let { token } = rules
let own: Utxo[] = [utxo(office.address, { lovelace: 50_000_000_000n, [token]: 1_000_000n })]
let purses = Array.from({ length: REGISTERS * EACH }, (_, i) => utxo(customer(i).address, { lovelace: 3_000_000n, [token]: 20_000_000n }))
let server: ReturnType<typeof fork> | undefined
const serve = (hydraUrl: string, cardano?: unknown) => {
  const settings = JSON.stringify({ hydraUrl, token, cardano, dir: mkdtempSync(join(tmpdir(), 'hydrax-bench-')) })
  server = fork(fileURLToPath(import.meta.url), ['serve', settings], { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
}

/** Opens a head on Cardano, deposits what everyone will spend and shares it out. */
async function fund() {
  const net = await startDevnet(OPERATORS as 1 | 2 | 3)
  token = net.token
  rules = { ...preprod, token }
  const all = 20_000_000n * BigInt(purses.length) + 1_000_000n
  const ada = 9_000_000n * BigInt(purses.length) + 20_000_000_000n
  await net.give(office.address, all, ada + 100_000_000n)
  await openHead(net.hydraUrl, net.opened, 10_000)
  serve(net.hydraUrl, await cardanoService())
  await soon(async () => {
    if (!(await call('/status')).ready) throw new Error('The head did not open')
  })
  say(`A head with ${OPERATORS} operators is open. Depositing`)
  const wallet = onCardano(office.address)
  const plan = planDeposit(wallet, all, ada, office.address, rules)
  const draft = await call('/deposit/draft', plan)
  checkDraft(draft.cborHex, plan, wallet.map((u) => u.ref))
  await call('/deposit/submit', { cborHex: office.sign(draft.cborHex) })
  own = await soon(async () => {
    const utxos = (await call(`/utxos?addresses=${office.address}`)).map(readOut) as Utxo[]
    if (!utxos.length) throw new Error('The deposit did not arrive')
    return utxos
  }, 90_000)
  const made: Utxo[] = []
  for (let i = 0; i < purses.length; i += 80) {
    const tx = buildFloats(purses.slice(i, i + 80).map((p) => p.address), 20_000_000n, own, office.address, rules)
    own = after(own, tx, office.address)
    made.push(...tx.outputs.slice(0, Math.min(80, purses.length - i)).map((o, k) => ({ ...o, ref: `${tx.txId}#${k}` })))
    await call('/pay', { cborHex: office.sign(tx.hex) })
  }
  purses = made
}

try {
  if (OPERATORS) await fund()
  else {
    startOffline(NODE, NODE_PORT, [...own, ...purses])
    serve(`http://127.0.0.1:${NODE_PORT}`)
  }
  for (let i = 0; ; i++) {
    const status = await call('/status').catch(() => null)
    if (status?.ready) break
    if (i > 200) throw new Error('The head did not open')
    await wait(200)
  }
  const costs = (await call('/status')).contractCosts.map(BigInt)
  const registers = Array.from({ length: REGISTERS }, (_, n) => newRegister(chainKey, n, `Register ${n + 1}`, 'preprod'))
  const stores = Array.from({ length: Math.ceil(REGISTERS / 5) }, (_, s) => ({ id: String(s + 1), name: `Store ${s + 1}`, tax: 0, registers: registers.slice(s * 5, s * 5 + 5) }))
  await call('/v1/chain', { name: 'Bench', owner: office.address, stores, items: [], next: REGISTERS }, chainKey, 'PUT')

  own = (await call(`/utxos?addresses=${office.address}`)).map(readOut) as Utxo[]
  for (let i = 0; i < REGISTERS; i += DRAWERS_AT_ONCE) {
    const tx = buildOpen(registers.slice(i, i + DRAWERS_AT_ONCE).map((r) => r.id), own, office.address, 'preprod', rules)
    own = after(own, tx, office.address)
    await call('/pay', { cborHex: office.sign(tx.hex) })
  }
  const drawers = new Map<string, Utxo>((await call('/v1/drawers', undefined, chainKey)).map(readOut).map((u: Utxo) => [u.datum!, u]))
  say(`${REGISTERS} registers are open. Signing ${REGISTERS * EACH} payments`)

  // The transactions are made beforehand, so that this measures the head and the server, not a phone.
  const lanes = await inGroups(registers, 20, (group) =>
    Promise.all(
      group.map(async (r) => {
        const key = registerKey(chainKey, r.n)
        let drawer = drawers.get(drawerDatum(office.address, r.id, token))!
        const lane: string[] = []
        for (let k = 0; k < EACH; k++) {
          const i = r.n * EACH + k
          const charge = await call('/v1/charges', { amount: PRICE }, key)
          const who = customer(i)
          const tx = buildSale(drawer, PRICE, [purses[i]!], who.address, rules, costs, chargeNote(charge))
          lane.push(who.sign(tx.hex))
          drawer = { ...tx.outputs[0]!, ref: `${tx.txId}#0` }
        }
        return lane
      }),
    ),
  )

  const took: number[] = []
  let slow = 0
  const began = performance.now()
  await Promise.all(
    lanes.map(async (lane, n) => {
      for (const [k, cborHex] of lane.entries()) {
        // At a set pace, sales start evenly spread. Otherwise each register goes on as soon as it's paid.
        if (PACE) await wait(Math.max(0, began + ((k * REGISTERS + n) * 1000) / PACE - performance.now()))
        const t = performance.now()
        const { confirmed } = await call('/pay', { cborHex })
        took.push(performance.now() - t)
        if (!confirmed) slow++
      }
    }),
  )
  const seconds = (performance.now() - began) / 1000
  took.sort((a, b) => a - b)
  const at = (q: number) => Math.round(took[Math.min(took.length - 1, Math.floor(q * took.length))]!)

  await wait(500)
  const sales = await call('/v1/sales', undefined, chainKey)
  const full = (await call('/v1/drawers', undefined, chainKey)).map(readOut) as Utxo[]
  const inside = full.reduce((n, u) => n + amountOf(u.value, token), 0n)
  const expected = PRICE * BigInt(REGISTERS * EACH)
  if (sales.count !== REGISTERS * EACH || BigInt(sales.sales) !== expected || inside !== expected || full.length !== REGISTERS) throw new Error(`The books don't add up: ${sales.count} sales, ${sales.sales}, ${inside} in ${full.length} drawers`)

  own = (await call(`/utxos?addresses=${office.address}`)).map(readOut)
  const t = performance.now()
  let bytes = 0
  for (let i = 0; i < full.length; i += DRAWERS_AT_ONCE) {
    const tx = buildCollect(full.slice(i, i + DRAWERS_AT_ONCE), own, office.address, rules, costs)
    own = after(own, tx, office.address)
    bytes = Math.max(bytes, tx.hex.length / 2)
    if (!(await call('/pay', { cborHex: office.sign(tx.hex) })).confirmed) slow++
  }
  const collected = performance.now() - t
  const got = own.reduce((n, u) => n + amountOf(u.value, token), 0n) - 1_000_000n
  if (got !== expected) throw new Error(`Collected ${got} instead of ${expected}`)

  say(
    toJson({
      machine: `${cpus()[0]!.model}, ${availableParallelism()} cores for the node, the server and the customers together`,
      node: `hydra-node 2.5.0, ${OPERATORS ? `${OPERATORS} operators, each with a node` : 'one operator, offline mode'}`, registers: REGISTERS, sales: took.length, seconds: +seconds.toFixed(1), salesPerSecond: +(took.length / seconds).toFixed(0),
      paidAfterMs: { half: at(0.5), p95: at(0.95), p99: at(0.99), slowest: at(1) }, unconfirmed: slow, transactionBytes: decodeTx(lanes[0]![0]!) && lanes[0]![0]!.length / 2, collectedMs: Math.round(collected), collectBytes: bytes,
    }).replace(/,"/g, ',\n "'),
  )
} catch (e) {
  console.error(e)
  process.exitCode = 1
} finally {
  server?.kill()
  if (OPERATORS) stopDevnet()
  else docker('rm', '-f', NODE)
  process.exit()
}
