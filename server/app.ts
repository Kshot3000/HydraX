import { readFile } from 'node:fs/promises'
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'
import { HEAD_BUSY, TOO_FAST, type Status, readOut, toJson } from '../src/core/api'
import { type Network, USDCX, checkAddress } from '../src/core/network'
import { refOf } from '../src/core/ledger'
import { offerAddress } from '../src/core/trade'
import { decodeTx } from '../src/core/tx'
import { type Bill, readBill, tillId } from '../src/core/till'
import { type Utxo, amountOf, formatAmount, parseAmount } from '../src/core/value'
import { CardanoLookup } from './cardano'
import { openHistory } from './historyFile'
import { HydraError, HydraNode } from './hydra'
import { HeadMirror } from './mirror'

export interface Config {
  hydraUrl: string
  network: Network
  /** The smallest USDCx deposit. The operator pays Cardano fees for each one. */
  minDeposit: bigint
  staticDir?: string
  /** Overrides the USDCx token, for private test networks. */
  token?: string
  /** How long to wait for a payment to be confirmed before saying that it isn't yet. */
  confirmTimeoutMs?: number
  /** Whether a reverse proxy adds the visitor's address. Without one, visitors could make up their own. */
  behindProxy?: boolean
  /** Keeps the payment history here, so that it outlives this server and the Hydra node. */
  historyFile?: string
  /** A service with the Blockfrost API, to see what phone wallets hold on Cardano. */
  cardano?: { url: string; key: string }
}

class BadRequest extends Error {}

const MAX_BODY = 128 * 1024
const DRAFT_LIFETIME = 15 * 60_000
const BILL_LIFETIME = 15 * 60_000
const MAX_TILLS = 10_000
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' }

export function createApp(config: Config): { server: Server; stop: () => void } {
  const token = config.token ?? USDCX[config.network]
  const node = new HydraNode(config.hydraUrl.replace(/\/$/, ''))
  const mirror = new HeadMirror(token, config.historyFile ? openHistory(config.historyFile) : undefined)
  const streams = new Set<ServerResponse>()
  const drafts = new Map<string, number>()
  const tills = new Map<string, { bill: Bill; until: number }>()
  const limits = new RateLimits()
  const cardano = config.cardano && new CardanoLookup(config.cardano.url, config.cardano.key)
  let rules: Awaited<ReturnType<HydraNode['rules']>> | undefined
  let utxos: Promise<Utxo[]> | undefined

  let notify: NodeJS.Timeout | undefined
  const changed = () => {
    utxos = undefined
    notify ??= setTimeout(() => {
      notify = undefined
      for (const s of streams) s.write('data: changed\n\n')
    }, 30)
  }
  const unfollow = node.follow({
    connected: () => mirror.reset(),
    event: (e) => {
      mirror.handle(e)
      changed()
    },
    lost: () => {
      mirror.connected = false
      changed()
    },
  })

  const currentUtxos = () => {
    if (!utxos) {
      const mine = node.utxo()
      utxos = mine
      mine.catch(() => {
        if (utxos === mine) utxos = undefined
      })
    }
    return utxos
  }

  /** Takes a paid bill off its till, even if the shop's own screen is closed, so the next customer can't pay it again. */
  const paidAtTill = (note: string | undefined) => {
    const ref = refOf(note)
    if (!ref) return
    for (const [id, t] of tills)
      if (t.bill.ref === ref) {
        if (t.bill.people > 1) t.bill.people--
        else tills.delete(id)
      }
  }

  const addressesOf = (url: URL) => {
    const list = (url.searchParams.get('addresses') ?? '').split(',').filter(Boolean)
    if (!list.length || list.length > 50) throw new BadRequest('Give between 1 and 50 addresses')
    return list.map((a) => userInput(() => checkAddress(a, config.network)))
  }

  /** The node's answer doesn't say why it refused. Its events do, and can arrive a moment later. */
  async function withdraw(hex: string) {
    const { txId } = decodeTx(hex)
    mirror.busyFor.delete(txId)
    try {
      await node.decommit(hex)
    } catch (e) {
      await new Promise((r) => setTimeout(r, 250))
      throw mirror.busyFor.delete(txId) ? new HydraError(HEAD_BUSY) : e
    }
  }

  async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<unknown> {
    const route = `${req.method} ${url.pathname.slice(4)}`
    const forwarded = config.behindProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim() : ''
    const who = forwarded || (req.socket.remoteAddress ?? '')
    if (req.method === 'POST') limits.use(`post ${who}`, 60)

    switch (route) {
      case 'GET /status': {
        if (!mirror.problem) rules ??= await node.rules()
        const status: Status = {
          mode: 'live',
          network: config.network,
          ready: !mirror.problem,
          problem: mirror.problem,
          ...(mirror.empty && { empty: true }),
          parties: mirror.parties,
          ...(rules ?? { coinsPerByte: 4310n, contractCosts: [] }),
        }
        return status
      }
      case 'GET /utxos': {
        const mine = new Set(addressesOf(url))
        return (await currentUtxos()).filter((u) => mine.has(u.address))
      }
      case 'GET /cardano': {
        limits.use(`lookup ${who}`, 60)
        if (!cardano) throw new BadRequest('This server can’t look up Cardano wallets')
        const [address, ...more] = addressesOf(url)
        if (more.length) throw new BadRequest('Give one address')
        return cardano.utxos(address!)
      }
      case 'GET /cardano/rules':
        if (!cardano) throw new BadRequest('This server can’t look up Cardano')
        return cardano.rules()
      case 'GET /activity':
        if (url.searchParams.get('all') !== 'yes') return mirror.history.view(addressesOf(url), token)
        limits.use(`history ${who}`, 10)
        return mirror.history.view(addressesOf(url), token, Infinity)
      // For web shops, so any website may ask.
      case 'GET /paid': {
        res.setHeader('access-control-allow-origin', '*')
        limits.use(`paid ${who}`, 300)
        const q = (name: string) => url.searchParams.get(name) ?? ''
        const { to, amount } = userInput(() => ({ to: checkAddress(q('to'), config.network), amount: parseAmount(q('amount')) }))
        if (amount <= 0n) throw new BadRequest('Enter an amount above zero')
        if (!/^[0-9a-f]{10}$/.test(q('ref'))) throw new BadRequest('The ref must be ten characters from 0-9 and a-f')
        const payments = mirror.history.paidWith(q('ref'), to, token)
        const received = payments.reduce((n, p) => n + p.amount, 0n)
        return { paid: received >= amount, received: formatAmount(received).replace(/,/g, ''), payments: payments.map(({ id, time }) => ({ id, time })) }
      }
      case 'GET /transaction':
        limits.use(`transaction ${who}`, 300)
        return { cborHex: mirror.transactions.get(url.searchParams.get('id') ?? '') ?? null }
      case 'GET /deposits':
        return mirror.deposits(addressesOf(url))
      case 'GET /events': {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' })
        res.write(': connected\n\n')
        streams.add(res)
        res.on('close', () => streams.delete(res))
        return undefined
      }
      case 'GET /till': {
        const shown = tills.get(url.searchParams.get('id') ?? '')
        return { bill: shown && shown.until > Date.now() ? shown.bill : null }
      }
      case 'POST /till': {
        const body = await readBody(req)
        const { id, bill } = userInput(() => ({ id: tillId(String(body.key)), bill: body.bill && readBill(body.bill) }))
        tills.delete(id)
        if (!bill) return {}
        if (tills.size >= MAX_TILLS) for (const [k, t] of tills) if (t.until < Date.now()) tills.delete(k)
        if (tills.size >= MAX_TILLS) throw new TooMany('Too many tills are open right now')
        tills.set(id, { bill, until: Date.now() + BILL_LIFETIME })
        return {}
      }
      case 'POST /pay': {
        const hex = txFrom(await readBody(req))
        const tx = decodeTx(hex)
        const confirmed = (await node.submit(hex)) || (await mirror.confirmed(tx.txId, config.confirmTimeoutMs ?? 15_000))
        paidAtTill(tx.note)
        return { confirmed }
      }
      case 'POST /withdraw':
        limits.use(`cardano ${who}`, 6)
        await withdraw(txFrom(await readBody(req)))
        return {}
      case 'POST /deposit/draft': {
        // Every draft can cost the operator a Cardano fee, so these are limited more tightly.
        limits.use(`cardano ${who}`, 6)
        const { plan, blueprint, inputs, deposit } = await readDeposit(req)
        if (amountOf(deposit!.value, token) < config.minDeposit) throw new BadRequest(`The smallest deposit is ${Number(config.minDeposit) / 1e6} USDCx`)
        const hex = await node.draftDeposit({ ...plan.blueprint, hex: blueprint }, inputs, checkAddress(plan.changeAddress, config.network))
        for (const [id, expires] of drafts) if (expires < Date.now()) drafts.delete(id)
        drafts.set(decodeTx(hex).txId, Date.now() + DRAFT_LIFETIME)
        return { cborHex: hex }
      }
      case 'POST /deposit/submit': {
        const hex = txFrom(await readBody(req))
        // Only relay deposits drafted here, not any Cardano transaction.
        if ((drafts.get(decodeTx(hex).txId) ?? 0) < Date.now()) throw new BadRequest('This deposit has expired. Start it again.')
        await node.submitToCardano(hex)
        cardano?.forget()
        return {}
      }
      case 'POST /offer/reclaim': {
        limits.use(`cardano ${who}`, 6)
        if (!cardano) throw new BadRequest('This server can’t look up Cardano')
        const hex = txFrom(await readBody(req))
        // Only relay what takes an offer back, not any Cardano transaction.
        const { inputs } = decodeTx(hex)
        if (!(await cardano.utxos(offerAddress(config.network))).some((u) => inputs.includes(u.ref))) throw new BadRequest('That offer is no longer there')
        await node.submitToCardano(hex)
        cardano.forget()
        return {}
      }
      case 'POST /deposit/recover': {
        limits.use(`cardano ${who}`, 6)
        const { id } = await readBody(req)
        if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) throw new BadRequest('Unknown deposit')
        await node.recover(id)
        return {}
      }
    }
    res.statusCode = 404
    return { error: 'Not found' }
  }

  async function readDeposit(req: IncomingMessage) {
    const plan = await readBody(req)
    return userInput(() => {
      const blueprint = txFrom({ cborHex: plan.blueprint?.hex })
      const tx = decodeTx(blueprint)
      const inputs = (plan.inputs as Utxo[]).map(readOut).map(({ ref, address, value }) => ({ ref, address: checkAddress(address, config.network), value }))
      if (tx.outputs.length !== 1 || inputs.length !== tx.inputs.length || !inputs.every((u) => tx.inputs.includes(u.ref))) throw new Error('Badly formed deposit')
      return { plan, blueprint, inputs, deposit: tx.outputs[0] }
    })
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('referrer-policy', 'no-referrer')
    res.setHeader('x-frame-options', 'DENY')
    try {
      if (!url.pathname.startsWith('/api/')) return await serveFile(config.staticDir, url.pathname, res)
      const out = await api(req, res, url)
      if (out !== undefined) res.setHeader('content-type', 'application/json').end(toJson(out))
    } catch (e) {
      const status = e instanceof HydraError ? e.status : e instanceof TooMany ? 429 : e instanceof BadRequest ? 400 : 500
      if (status === 500) console.error(e)
      if (res.headersSent) return void res.end()
      res.writeHead(status, { 'content-type': 'application/json' }).end(toJson({ error: status === 500 ? 'Something went wrong on the server' : (e as Error).message }))
    }
  })

  return {
    server,
    stop: () => {
      unfollow()
      clearTimeout(notify)
      for (const s of streams) s.end()
      server.close()
    },
  }
}

function userInput<T>(read: () => T): T {
  try {
    return read()
  } catch (e) {
    throw new BadRequest(e instanceof TypeError ? 'Badly formed request' : (e as Error).message)
  }
}

function txFrom(body: any): string {
  const hex = body?.cborHex
  if (typeof hex !== 'string') throw new BadRequest('Missing transaction')
  userInput(() => decodeTx(hex))
  return hex
}

async function readBody(req: IncomingMessage): Promise<any> {
  const parts: Buffer[] = []
  let size = 0
  for await (const part of req) {
    if ((size += part.length) > MAX_BODY) throw new BadRequest('Request too large')
    parts.push(part)
  }
  return userInput(() => {
    const body = JSON.parse(Buffer.concat(parts).toString())
    if (typeof body !== 'object' || !body) throw new Error('Badly formed request')
    return body
  })
}

async function serveFile(dir: string | undefined, path: string, res: ServerResponse) {
  const file = dir && join(dir, normalize(path === '/' ? '/index.html' : path))
  try {
    const data = await readFile(file!)
    res.writeHead(200, { 'content-type': TYPES[extname(file!)] ?? 'application/octet-stream' }).end(data)
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found')
  }
}

class TooMany extends Error {}

class RateLimits {
  private counts = new Map<string, { n: number; until: number }>()
  use(key: string, perMinute: number) {
    const now = Date.now()
    if (this.counts.size > 10_000) for (const [k, c] of this.counts) if (c.until < now) this.counts.delete(k)
    let c = this.counts.get(key)
    if (!c || c.until < now) this.counts.set(key, (c = { n: 0, until: now + 60_000 }))
    if (++c.n > perMinute) throw new TooMany(TOO_FAST)
  }
}
