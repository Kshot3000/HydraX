import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { toJson } from '../src/core/api'
import { drawerAddress, drawerDatum } from '../src/core/drawer'
import type { Network } from '../src/core/network'
import { type Access, type Chain, type Charge, type ShopEvent, type Shops, receivedOf, refundedOf, stateOf } from '../src/core/shops'
import type { Utxo } from '../src/core/value'

const MAX_CHAIN = 8 * 1024 * 1024
const DAY = 86_400_000
const MAX_LIST = 500

export class Unauthorized extends Error {}
export class NotFound extends Error {}

export interface Tools {
  network: Network
  token: string
  shops: Shops
  utxosAt: (addresses: string[]) => Promise<Utxo[]>
  limit: (key: string, perMinute: number) => void
  body: (req: IncomingMessage, max?: number) => Promise<any>
  /** Turns a complaint about what someone sent into an answer for them. */
  input: <T>(read: () => T) => T
}

/** How a charge looks to the outside, with its state worked out. */
export const showCharge = (c: Charge) => ({ ...c, state: stateOf(c, Date.now()), received: receivedOf(c), refunded: refundedOf(c) })

/** The API for shops: the register, head office and a chain's own systems all use it. See docs/retail.md. */
export class ShopApi {
  private streams = new Set<{ res: ServerResponse; chain: string; register?: string }>()

  constructor(private readonly t: Tools) {}

  tell(chain: Chain, e: ShopEvent) {
    if (!this.streams.size) return
    const line = `data: ${toJson({ type: e.type, charge: showCharge(e.charge) })}\n\n`
    for (const s of this.streams) if (s.chain === chain.id && (!s.register || s.register === e.charge.register)) s.res.write(line)
  }
  beat() {
    for (const s of this.streams) s.res.write(': still here\n\n')
  }
  stop() {
    for (const s of this.streams) s.res.end()
  }

  async handle(req: IncomingMessage, res: ServerResponse, url: URL, who: string): Promise<unknown> {
    const { shops, limit, input, body } = this.t
    // A key must come with each request, so any website may ask.
    res.setHeader('access-control-allow-origin', '*')
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'access-control-allow-headers': 'authorization, content-type, idempotency-key', 'access-control-allow-methods': 'GET, POST, PUT', 'access-control-max-age': '86400' }).end()
      return undefined
    }
    const key = /^Bearer ([0-9a-f]{32})$/.exec(req.headers.authorization ?? '')?.[1]
    const access = key ? shops.open(key) : null
    const path = url.pathname.replace(/^\/api\/v1/, '')
    const route = `${req.method} ${path}`

    if (route === 'PUT /chain' && key && !access?.register) {
      limit(`chain ${who}`, access ? 60 : 5)
      const raw = await body(req, MAX_CHAIN)
      return input(() => shops.save(key, raw))
    }
    if (!access) {
      limit(`wrong key ${who}`, 30)
      throw new Unauthorized('Send a key of this chain or register')
    }
    limit(`key ${key}`, access.register ? 600 : 6_000)

    const [from, to] = input(() => {
      const at = (name: string, otherwise: number) => {
        const v = url.searchParams.get(name)
        const n = v === null ? otherwise : /^\d+$/.test(v) ? Number(v) : Date.parse(v)
        if (!Number.isFinite(n)) throw new Error(`“${name}” must be a date like 2027-01-31T00:00:00Z`)
        return n
      }
      return [at('from', Date.now() - DAY), at('to', Date.now() + 1)] as const
    })
    const one = /^\/charges\/([0-9a-f]{10})(\/cancel)?$/.exec(path)
    if (one) {
      const c = shops.get(access, one[1]!)
      if (!c) throw new NotFound('Unknown charge')
      if (req.method === 'GET' && !one[2]) return showCharge(c)
      if (req.method === 'POST' && one[2]) return showCharge(shops.cancel(access, c.id))
    }
    switch (route) {
      case 'GET /chain':
        return access.register ? registerView(access) : access.chain
      case 'POST /charges': {
        const raw = await body(req)
        const idempotencyKey = req.headers['idempotency-key'] ?? raw.idempotencyKey
        return input(() => showCharge(shops.create(access, { ...raw, idempotencyKey })))
      }
      case 'GET /charges': {
        const all = shops.list(access, from, to)
        return { charges: all.slice(-MAX_LIST).reverse().map(showCharge), more: all.length > MAX_LIST }
      }
      case 'GET /sales':
        return shops.summary(access, from, to)
      case 'GET /sales.csv': {
        limit(`csv ${key}`, 10)
        res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="hydrax-sales.csv"' })
        const lines = shops.csv(access, from, to)
        Readable.from((function* () {
          yield '\uFEFF'
          for (const l of lines) yield `${l}\r\n`
        })()).pipe(res)
        return undefined
      }
      case 'GET /drawers': {
        const { chain, register } = access
        const mine = new Set(chain.stores.flatMap((s) => s.registers).filter((r) => !register || r.id === register.id).map((r) => drawerDatum(chain.owner, r.id, this.t.token)))
        return (await this.t.utxosAt([drawerAddress(this.t.network)])).filter((u) => mine.has(u.datum ?? ''))
      }
      case 'GET /events': {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' })
        res.write(': connected\n\n')
        const stream = { res, chain: access.chain.id, register: access.register?.id }
        this.streams.add(stream)
        res.on('close', () => this.streams.delete(stream))
        return undefined
      }
    }
    throw new NotFound('Not found')
  }
}

/** A register learns about itself and what it sells, not about the rest of the chain. */
const registerView = ({ chain, store, register }: Access) => ({ id: chain.id, name: chain.name, owner: chain.owner, items: chain.items, stores: [{ ...store!, registers: [register!] }], next: chain.next })
