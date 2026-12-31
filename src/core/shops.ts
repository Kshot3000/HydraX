import { drawerDatum, isDrawer } from './drawer'
import { type Entry, refOf } from './ledger'
import { type Network, checkAddress } from './network'
import { MAX_NOTE_BYTES } from './tx'
import { type Bill, tillId } from './till'
import { type TxOut, type Utxo, amountOf, formatAmount } from './value'

// Chains of shops: their stores, registers, items and sales. The server and practice mode share this.

export interface Item {
  code: string
  name: string
  price: bigint
  group?: string
  /** Sold without sales tax. */
  untaxed?: boolean
}
export interface Register {
  /** Comes from the register's key, like the id of a till. Also marks its drawer. */
  id: string
  /** Which of the chain's keys it uses. */
  n: number
  name: string
  /** The register's own address, which holds a little money for refunds. */
  float: string
}
export interface Store {
  id: string
  name: string
  /** In thousandths of a percent, so 8875 is 8.875%. */
  tax: number
  registers: Register[]
}
export interface Chain {
  id: string
  name: string
  /** Head office: the only address that can empty the drawers. */
  owner: string
  stores: Store[]
  items: Item[]
  /** The next register's number. Numbers are never used twice. */
  next: number
  hook?: { url: string; secret: string }
}

export interface Line {
  name: string
  count: number
  /** For one. */
  price: bigint
}
export type ChargeState = 'open' | 'paid' | 'cancelled' | 'expired'
export interface Charge {
  /** Ends the note of its payment. */
  id: string
  register: string
  store: string
  at: number
  amount: bigint
  /** The part of the amount that is sales tax. */
  tax: bigint
  /** What the customer sees. */
  note: string
  /** The shop's own number for this sale. */
  order?: string
  cashier?: string
  lines?: Line[]
  cancelled?: boolean
  payments: { tx: string; at: number; amount: bigint; from: string }[]
  refunds: { tx: string; at: number; amount: bigint }[]
}
export interface NewCharge {
  amount: bigint
  tax?: bigint
  register?: string
  note?: string
  order?: string
  cashier?: string
  lines?: Line[]
  /** The same key never makes a second charge, so a request can be sent again safely. */
  idempotencyKey?: string
}
export interface Totals {
  count: number
  sales: bigint
  tax: bigint
  refunds: bigint
}
export interface Summary extends Totals {
  stores: Record<string, Totals>
  registers: Record<string, Totals>
  /** Sales for each hour since the start, at most a month of them. */
  hours: bigint[]
  recent: Charge[]
}
export type ShopEvent = { type: 'charge.created' | 'charge.paid' | 'charge.cancelled' | 'charge.refunded'; charge: Charge }

/** What the register and head office need from a server, whether real or simulated. It belongs to one key. */
export interface Desk {
  /** Null if the key opens nothing. For a register, the chain has only that register in it. */
  chain(): Promise<Chain | null>
  save(chain: Omit<Chain, 'id'>): Promise<Chain>
  charge(n: NewCharge): Promise<Charge>
  cancel(id: string): Promise<void>
  /** The newest charges, at most 500. */
  charges(from: number, to: number): Promise<Charge[]>
  sales(from: number, to: number): Promise<Summary>
  csv(from: number, to: number): Promise<Blob>
  drawers(): Promise<Utxo[]>
  /** `online` hears whether news is coming in. After a gap, whatever was missed has to be asked for. */
  follow(heard: (e: ShopEvent) => void, online: (yes: boolean) => void): () => void
}

/** What a key opens: all of a chain, or one of its registers. */
export interface Access {
  chain: Chain
  register?: Register
  store?: Store
}

export const CHARGE_LIFETIME = 15 * 60_000
const LIMITS = { stores: 5_000, registers: 20_000, items: 20_000, chains: 1_000, lines: 200 }
const MAX_CHARGES = 300_000
const HOUR = 3_600_000
const RECENT = 40

export const sum = <T>(list: T[], of: (x: T) => bigint) => list.reduce((n, x) => n + of(x), 0n)
export const receivedOf = (c: Charge) => sum(c.payments, (p) => p.amount)
export const refundedOf = (c: Charge) => sum(c.refunds, (r) => r.amount)
/** Money counts whenever it comes, also after a charge was cancelled. */
export const stateOf = (c: Charge, now: number): ChargeState => (receivedOf(c) >= c.amount ? 'paid' : c.cancelled ? 'cancelled' : c.at + CHARGE_LIFETIME < now ? 'expired' : 'open')
export const paidAt = (c: Charge) => c.payments.at(-1)?.at ?? c.at
export const chargeNote = (c: Pick<Charge, 'note' | 'id'>) => `${c.note} #${c.id}`

/** Sales tax on a sum, rounded half up to the cent. */
export function taxOn(amount: bigint, tax: number): bigint {
  const CENT = 10_000n
  const scale = 100_000n * CENT
  return ((amount * BigInt(tax) + scale / 2n) / scale) * CENT
}

export const newChargeId = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => b.toString(16).padStart(2, '0')).join('')

class Wrong extends Error {}
const need = (ok: unknown, message: string) => {
  if (!ok) throw new Wrong(message)
}
const text = (v: unknown, max: number, what: string): string => {
  need(typeof v === 'string' && v.trim() && v.length <= max, `${what} must be 1 to ${max} characters`)
  return (v as string).trim()
}
const maybe = (v: unknown, max: number, what: string) => (v === undefined || v === null || v === '' ? undefined : text(v, max, what))
const money = (v: unknown, what: string): bigint => {
  need(/^\d{1,15}$/.test(String(v)), `${what} must be a whole number of millionths of a USDCx`)
  return BigInt(v as string)
}
const list = (v: unknown, max: number, what: string): any[] => {
  need(Array.isArray(v) && v.length <= max, `A chain can have up to ${max} ${what}`)
  return v as any[]
}

/** Reads a chain that someone sent, and leaves out whatever doesn't belong. */
export function readChain(raw: any, id: string, network: Network): Chain {
  const ids = new Set<string>()
  const once = (x: string, what: string) => {
    need(!ids.has(x), `Two ${what} have the same number: ${x}`)
    ids.add(x)
    return x
  }
  let registers = 0
  const stores = list(raw?.stores, LIMITS.stores, 'stores').map((s): Store => ({
    id: once(text(s?.id, 20, 'A store number'), 'stores'),
    name: text(s.name, 40, 'A store name'),
    tax: Number.isInteger(s.tax) && s.tax >= 0 && s.tax <= 50_000 ? s.tax : need(false, 'Sales tax must be between 0% and 50%')!,
    registers: list(s.registers, LIMITS.registers, 'registers').map((r): Register => {
      need(++registers <= LIMITS.registers, `A chain can have up to ${LIMITS.registers} registers`)
      need(/^[0-9a-f]{24}$/.test(r?.id) && Number.isInteger(r.n) && r.n >= 0, 'Badly formed register')
      return { id: once(r.id, 'registers'), n: r.n, name: text(r.name, 30, 'A register name'), float: checkAddress(String(r.float), network) }
    }),
  }))
  const codes = new Set<string>()
  const items = list(raw.items, LIMITS.items, 'items').map((i): Item => {
    const code = text(i?.code, 40, 'An item code')
    need(!codes.has(code), `Two items have the code ${code}`)
    codes.add(code)
    const group = maybe(i.group, 30, 'A group')
    return { code, name: text(i.name, 60, 'An item name'), price: money(i.price, 'A price'), ...(group && { group }), ...(i.untaxed === true && { untaxed: true }) }
  })
  const numbers = stores.flatMap((s) => s.registers.map((r) => r.n))
  need(new Set(numbers).size === numbers.length, 'Two registers use the same key')
  const chain: Chain = { id, name: text(raw.name, 30, 'The name'), owner: checkAddress(String(raw.owner), network), stores, items, next: Math.max(Number.isInteger(raw.next) ? raw.next : 0, ...numbers.map((n) => n + 1)) }
  need(new TextEncoder().encode(chargeNote({ note: chain.name, id: '0'.repeat(10) })).length <= MAX_NOTE_BYTES, 'That name is too long')
  if (raw.hook) {
    let url: URL | undefined
    try {
      url = new URL(raw.hook.url)
    } catch {}
    need(url?.protocol === 'https:' && !url.username && url.href.length <= 300, 'The address for notifications must start with https://')
    need(/^[0-9a-f]{32,64}$/.test(raw.hook.secret), 'Badly formed secret')
    chain.hook = { url: url!.href, secret: raw.hook.secret }
  }
  return chain
}

/** Amounts are strings in JSON. */
export const reviveChain = (c: any): Chain => ({ ...c, items: c.items.map((i: any) => ({ ...i, price: BigInt(i.price) })) })
export const reviveCharge = (c: any): Charge => ({
  ...c,
  amount: BigInt(c.amount),
  tax: BigInt(c.tax),
  ...(c.lines && { lines: c.lines.map((l: any) => ({ ...l, price: BigInt(l.price) })) }),
  payments: c.payments.map((p: any) => ({ ...p, amount: BigInt(p.amount) })),
  refunds: c.refunds.map((r: any) => ({ ...r, amount: BigInt(r.amount) })),
})
const reviveTotals = (t: any): Totals => ({ count: t.count, sales: BigInt(t.sales), tax: BigInt(t.tax), refunds: BigInt(t.refunds) })
const reviveEach = (all: Record<string, any>) => Object.fromEntries(Object.entries(all).map(([k, t]) => [k, reviveTotals(t)]))
export const reviveSummary = (s: any): Summary => ({ ...reviveTotals(s), stores: reviveEach(s.stores), registers: reviveEach(s.registers), hours: s.hours.map(BigInt), recent: s.recent.map(reviveCharge) })

const none = (): Totals => ({ count: 0, sales: 0n, tax: 0n, refunds: 0n })
export function addTo(t: Totals, c: Charge) {
  t.count++
  t.sales += receivedOf(c)
  t.tax += c.tax
  t.refunds += refundedOf(c)
}

/** One line of the file that keeps all of this. */
export type ShopLine = { chain: Chain } | { charge: Charge } | { cancelled: string } | { paid: string; by: Charge['payments'][number] } | { refunded: string; by: Charge['refunds'][number] }

interface Place {
  chain: Chain
  store: Store
  register: Register
}

export class Shops {
  private chains = new Map<string, Chain>()
  private registers = new Map<string, Place>()
  private charges = new Map<string, Charge>()
  /** Each chain's charges, oldest first. */
  private sales = new Map<string, Charge[]>()
  private latest = new Map<string, Charge>()
  private sentBefore = new Map<string, string>()

  constructor(
    private readonly network: Network,
    private readonly token: string,
    private readonly keep: (line: ShopLine) => void = () => {},
    private readonly tell: (chain: Chain, e: ShopEvent) => void = () => {},
    private readonly now: () => number = Date.now,
  ) {}

  /** Reads back what `keep` was given. */
  restore(line: ShopLine) {
    if ('chain' in line) this.setChain(line.chain)
    else if ('charge' in line) this.addCharge(line.charge)
    else if ('cancelled' in line) this.mark(line.cancelled, (c) => (c.cancelled = true))
    else if ('paid' in line) this.mark(line.paid, (c) => c.payments.push(line.by))
    else this.mark(line.refunded, (c) => c.refunds.push(line.by))
  }
  private mark(id: string, change: (c: Charge) => void) {
    const c = this.charges.get(id)
    if (c) change(c)
  }

  save(key: string, raw: unknown): Chain {
    const id = tillId(key)
    if (!this.chains.has(id) && this.chains.size >= LIMITS.chains) throw new Wrong('This server has no room for another chain')
    const chain = readChain(raw, id, this.network)
    for (const s of chain.stores)
      for (const r of s.registers) {
        const known = this.registers.get(r.id)
        if ((known && known.chain.id !== id) || this.chains.has(r.id)) throw new Wrong('That register belongs to another chain')
      }
    this.setChain(chain)
    this.keep({ chain })
    return chain
  }
  private setChain(chain: Chain) {
    for (const s of this.chains.get(chain.id)?.stores ?? []) for (const r of s.registers) this.registers.delete(r.id)
    this.chains.set(chain.id, chain)
    for (const store of chain.stores) for (const register of store.registers) this.registers.set(register.id, { chain, store, register })
  }

  /** Finds what a key opens, or null. */
  open(key: string): Access | null {
    if (!/^[0-9a-f]{32}$/.test(key)) return null
    const id = tillId(key)
    const chain = this.chains.get(id)
    return chain ? { chain } : (this.registers.get(id) ?? null)
  }

  create(a: Access, n: NewCharge): Charge {
    const before = n.idempotencyKey && this.sentBefore.get(`${a.chain.id} ${a.register?.id} ${n.idempotencyKey}`)
    if (before) return this.charges.get(before)!
    const at = this.registers.get(a.register?.id ?? n.register ?? '')
    if (at?.chain.id !== a.chain.id) throw new Wrong('Say which of the chain’s registers this sale is at')
    const amount = money(n.amount, 'The amount')
    need(amount > 0n, 'Enter an amount above zero')
    const tax = money(n.tax ?? 0n, 'The tax')
    need(tax <= amount, 'The tax can’t be more than the amount')
    const note = maybe(n.note, 40, 'The note') ?? a.chain.name
    need(new TextEncoder().encode(chargeNote({ note, id: '0'.repeat(10) })).length <= MAX_NOTE_BYTES, 'That note is too long')
    const lines = n.lines && list(n.lines, LIMITS.lines, 'lines in a sale').map((l): Line => {
      need(Number.isInteger(l?.count) && l.count > 0 && l.count < 100_000, 'Badly formed line')
      return { name: text(l.name, 60, 'An item name'), count: l.count, price: money(l.price, 'A price') }
    })
    const order = maybe(n.order, 60, 'The order number')
    const cashier = maybe(n.cashier, 30, 'The cashier')
    const idempotencyKey = maybe(n.idempotencyKey, 100, 'The idempotency key')
    let id = newChargeId()
    while (this.charges.has(id)) id = newChargeId()
    const charge: Charge = { id, register: at.register.id, store: at.store.id, at: this.now(), amount, tax, note, ...(order && { order }), ...(cashier && { cashier }), ...(lines?.length && { lines }), payments: [], refunds: [] }
    this.addCharge(charge)
    if (idempotencyKey) this.sentBefore.set(`${a.chain.id} ${a.register?.id} ${idempotencyKey}`, id)
    this.keep({ charge })
    this.tell(a.chain, { type: 'charge.created', charge })
    return charge
  }
  private addCharge(c: Charge) {
    const chain = this.registers.get(c.register)?.chain
    if (!chain) return
    this.charges.set(c.id, c)
    this.latest.set(c.register, c)
    const all = this.sales.get(chain.id) ?? []
    this.sales.set(chain.id, all)
    all.push(c)
    // The file keeps everything. Only the newest are at hand.
    if (all.length > MAX_CHARGES) for (const old of all.splice(0, MAX_CHARGES / 10)) this.charges.delete(old.id)
    if (this.sentBefore.size > MAX_CHARGES) this.sentBefore.clear()
  }

  get(a: Access, id: string): Charge | null {
    const c = this.charges.get(id)
    if (!c || this.registers.get(c.register)?.chain.id !== a.chain.id || (a.register && a.register.id !== c.register)) return null
    return c
  }

  cancel(a: Access, id: string): Charge {
    const c = this.get(a, id)
    if (!c) throw new Wrong('Unknown charge')
    if (c.cancelled || stateOf(c, this.now()) === 'paid') return c
    c.cancelled = true
    this.keep({ cancelled: id })
    this.tell(a.chain, { type: 'charge.cancelled', charge: c })
    return c
  }

  /** What a register's sticker leads to, or one bill of that register if it can still be paid. */
  billAt(register: string, id?: string): Bill | null {
    const c = id ? this.charges.get(id) : this.latest.get(register)
    return c?.register === register && stateOf(c, this.now()) === 'open' ? { amount: c.amount - receivedOf(c), note: c.note, ref: c.id, people: 1 } : null
  }

  /** Whether a payment is for a sale that is open now. */
  awaits(note: string | undefined): boolean {
    const c = this.charges.get(refOf(note) ?? '')
    return !!c && stateOf(c, this.now()) === 'open'
  }

  /** Hears about every confirmed payment, and may hear about one twice. */
  saw(e: Entry) {
    const c = e.kind === 'payment' ? this.charges.get(refOf(e.note) ?? '') : undefined
    const at = c && this.registers.get(c.register)
    if (!c || !at || c.payments.some((p) => p.tx === e.id) || c.refunds.some((r) => r.tx === e.id)) return
    const { chain, register } = at
    const drawer = drawerDatum(chain.owner, register.id, this.token)
    const isOurs = (o: TxOut) => isDrawer(o.address) && o.datum === drawer
    const tokens = (outs: TxOut[], which: (o: TxOut) => boolean) => sum(outs.filter(which), (o) => amountOf(o.value, this.token))
    const shop = [chain.owner, register.float]
    const others = (o: TxOut) => !shop.includes(o.address) && !isOurs(o)
    if (e.from.some((o) => shop.includes(o.address))) {
      const amount = tokens(e.to, others)
      if (amount <= 0n) return
      const by = { tx: e.id, at: e.time, amount }
      c.refunds.push(by)
      this.keep({ refunded: c.id, by })
      return this.tell(chain, { type: 'charge.refunded', charge: c })
    }
    // A drawer counts by what was added. Without the drawer that was there before, that can't be known.
    const drawn = e.from.some(isOurs) ? tokens(e.to, isOurs) - tokens(e.from, isOurs) : 0n
    const amount = drawn + tokens(e.to, (o) => o.address === chain.owner)
    if (amount <= 0n) return
    const by = { tx: e.id, at: e.time, amount, from: e.from.find(others)?.address ?? '' }
    const already = stateOf(c, this.now()) === 'paid'
    c.payments.push(by)
    this.keep({ paid: c.id, by })
    if (already || receivedOf(c) >= c.amount) this.tell(chain, { type: 'charge.paid', charge: c })
  }

  /** What was charged from one moment to another, oldest first. */
  list(a: Access, from: number, to: number): Charge[] {
    const all = this.sales.get(a.chain.id) ?? []
    let [low, high] = [0, all.length]
    while (low < high) {
      const mid = (low + high) >> 1
      if (all[mid]!.at < from) low = mid + 1
      else high = mid
    }
    const out: Charge[] = []
    for (let i = low; i < all.length && all[i]!.at < to; i++) if (!a.register || all[i]!.register === a.register.id) out.push(all[i]!)
    return out
  }

  summary(a: Access, from: number, to: number): Summary {
    const paid = this.list(a, from, to).filter((c) => c.payments.length && receivedOf(c) >= c.amount)
    const s: Summary = { ...none(), stores: {}, registers: {}, hours: Array<bigint>(Math.max(1, Math.min(744, Math.ceil((to - from) / HOUR)))).fill(0n), recent: paid.slice(-RECENT).reverse() }
    for (const c of paid) {
      addTo(s, c)
      addTo((s.stores[c.store] ??= none()), c)
      addTo((s.registers[c.register] ??= none()), c)
      const hour = Math.floor((c.at - from) / HOUR)
      if (hour < s.hours.length) s.hours[hour]! += receivedOf(c)
    }
    return s
  }

  /** For the chain's own books. */
  *csv(a: Access, from: number, to: number): Generator<string> {
    yield 'time,store number,store,register,cashier,order,charge,state,amount,tax,received,refunded,transactions'
    const plain = (n: bigint) => formatAmount(n).replace(/,/g, '')
    const place = new Map(a.chain.stores.flatMap((store) => store.registers.map((register) => [register.id, { store, register }] as const)))
    for (const c of this.list(a, from, to)) {
      const at = place.get(c.register)
      const txs = [...c.payments, ...c.refunds].map((p) => p.tx).join(' ')
      yield [new Date(c.at).toISOString(), c.store, at?.store.name ?? '', at?.register.name ?? '', c.cashier ?? '', c.order ?? '', c.id, stateOf(c, this.now()), plain(c.amount), plain(c.tax), plain(receivedOf(c)), plain(refundedOf(c)), txs].map(cell).join(',')
    }
  }
}

/** Quotes what needs it. A leading sign would make a spreadsheet run it as a formula. */
const cell = (v: string) => {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}
