import { type Head, HEAD_BUSY, TOO_FAST } from './api'
import { type Network, checkAddress } from './network'
import { type Payment, type Rules, balance, buildPayment, buildSend, tokenOutput } from './payments'
import type { UnsignedTx } from './tx'
import { amountOf, formatAmount, parseAmount } from './value'

export const MAX_ROWS = 200
// A transaction in the head may take about 10 kB, and a withdrawal also has to fit in one on Cardano.
const IN_HEAD = 50
const ON_CARDANO = 20
const ASK_AT_ONCE = 50

export interface Row extends Payment {
  line: number
}
export interface PayoutList {
  rows: Row[]
  problems: { line: number; text: string }[]
  /** Addresses on more than one line. That can be right, so it's only pointed out. */
  repeated: string[]
}

const ADDRESS = /^addr(_test)?1[0-9a-z]+$/i
const AMOUNT = /^(\d+|\d{1,3}(,\d{3})+)(\.\d{1,6})?$/

/** The cells of one line of a spreadsheet or CSV file. */
function cells(line: string): string[] {
  const separator = line.includes('\t') ? '\t' : line.includes(';') ? ';' : line.includes(',') ? ',' : ' '
  const found: string[] = []
  let cell = ''
  let quoted = false
  for (const c of line) {
    if (c === '"') quoted = !quoted
    else if (c === separator && !quoted) {
      found.push(cell)
      cell = ''
    } else cell += c
  }
  return [...found, cell].map((c) => c.trim())
}

/** Reads a list with an address and an amount on each line, in any order and with any other cells around them. */
export function readList(text: string, network: Network, mine: string[]): PayoutList {
  const list: PayoutList = { rows: [], problems: [], repeated: [] }
  const seen = new Set<string>()
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1
    if (!raw.trim()) return
    const row = cells(raw.replace(/^\uFEFF/, ''))
    const addresses = row.filter((c) => ADDRESS.test(c))
    // The first line may name the columns.
    if (!addresses.length && !list.rows.length && !list.problems.length && !/\d/.test(raw)) return
    const numbers = row.map((c) => c.replace(/^\$\s*|\s*(USDCx?|\$)$/gi, '')).filter((c) => /^-?\d[\d.,]*$/.test(c))
    try {
      if (addresses.length !== 1) throw new Error(addresses.length ? 'More than one address' : 'No Cardano address')
      if (numbers.length !== 1) throw new Error(numbers.length ? 'More than one number, so the amount isn’t clear' : 'No amount')
      if (!AMOUNT.test(numbers[0]!)) throw new Error('Write the amount like 1250.50')
      const address = checkAddress(addresses[0]!, network)
      const amount = parseAmount(numbers[0]!)
      if (amount <= 0n) throw new Error('The amount is zero')
      if (mine.includes(address)) throw new Error('This is your own address')
      if (seen.has(address) && !list.repeated.includes(address)) list.repeated.push(address)
      seen.add(address)
      list.rows.push({ line, address, amount })
    } catch (e) {
      list.problems.push({ line, text: (e as Error).message })
    }
  })
  if (list.rows.length > MAX_ROWS) list.problems.push({ line: 0, text: `A list can have up to ${MAX_ROWS} people` })
  return list
}

/** A signed transaction, and what it spends. */
interface Ready {
  hex: string
  txId: string
  inputs: string[]
}
export interface Batch {
  rows: number[]
  /** Goes to wallets on Cardano, for people who don't use this head. */
  cardano: boolean
  state: 'waiting' | 'sending' | 'sent' | 'unsure'
  pay?: Ready
  withdraw?: Ready
}
export interface Payout {
  rows: Row[]
  batches: Batch[]
}

const chunks = <T>(list: T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size))

/** Decides who is paid inside the head and who on Cardano, and in which batches. */
export async function planPayout(head: Head, rows: Row[]): Promise<Payout> {
  const holders = new Set<string>()
  for (const some of chunks([...new Set(rows.map((r) => r.address))], ASK_AT_ONCE)) for (const u of await head.utxos(some)) holders.add(u.address)
  const all = rows.map((_, i) => i)
  const batches = (cardano: boolean, size: number) => chunks(all.filter((i) => holders.has(rows[i]!.address) !== cardano), size).map((r): Batch => ({ rows: r, cardano, state: 'waiting' }))
  return { rows, batches: [...batches(false, IN_HEAD), ...batches(true, ON_CARDANO)] }
}

export const left = (p: Payout) => p.batches.filter((b) => b.state === 'waiting' || b.state === 'sending')
export const totalOf = (rows: Payment[]) => rows.reduce((n, r) => n + r.amount, 0n)

/** What is missing to pay everyone, or null. */
export function shortOf(utxos: Parameters<typeof balance>[0], rows: Payment[], rules: Rules): string | null {
  const money = totalOf(rows) - balance(utxos, rules.token)
  if (money > 0n) return `You need ${formatAmount(money)} more USDCx for this list`
  const ada = rows.reduce((n, r) => n + amountOf(tokenOutput(r.address, r.amount, rules).value, 'lovelace'), 0n) - balance(utxos, 'lovelace')
  return ada > 0n ? `You need ${formatAmount(ada)} more ada for this list. Cardano requires a little ada to travel with every payment.` : null
}

export interface Runner {
  head: Head
  address: string
  addresses: string[]
  rules: Rules
  sign: (tx: UnsignedTx) => Promise<string>
  /** Must keep the payout somewhere safe before it returns, because that is what prevents paying twice. */
  save: (p: Payout) => void
  progress: (label: string) => void
  stopped: () => boolean
  /** Between looks at the head, in milliseconds. */
  wait?: number
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Pays every batch that is left. Each one is signed and saved before it is sent, and after an interruption
 * the very same transactions are sent again. The head accepts those only once, so nobody can be paid twice.
 */
export async function runPayout(payout: Payout, r: Runner): Promise<Payout> {
  let p = payout
  const set = (i: number, b: Partial<Batch>) => {
    p = { ...p, batches: p.batches.map((x, k) => (k === i ? { ...x, ...b } : x)) }
    r.save(p)
  }
  const ready = async (tx: UnsignedTx): Promise<Ready> => ({ hex: await r.sign(tx), txId: tx.txId, inputs: tx.inputs.map((u) => u.ref) })
  for (let i = 0; i < p.batches.length; i++) {
    const b = p.batches[i]!
    if (b.state === 'sent' || b.state === 'unsure') continue
    if (r.stopped()) return p
    const step = p.batches.length > 1 ? ` ${i + 1} of ${p.batches.length}` : ''
    if (b.state === 'waiting') {
      r.progress(`Signing batch${step}`)
      const people = b.rows.map((k) => p.rows[k]!)
      const utxos = await r.head.utxos(r.addresses)
      if (b.cardano) {
        const { split, withdrawal } = buildSend(utxos, people, r.address, r.rules)
        set(i, { ...(split && { pay: await ready(split) }), withdraw: await ready(withdrawal), state: 'sending' })
      } else set(i, { pay: await ready(buildPayment(utxos, people, r.address, r.rules)), state: 'sending' })
    }
    r.progress(`Paying batch${step}`)
    const state = await settle(p.batches[i]!, r, () => r.progress(`Batch${step} waits for the last one to reach Cardano`))
    set(i, { state })
    if (state === 'unsure') throw new Error('The head doesn’t say whether this batch was paid. Check your history. Continue skips it.')
  }
  return p
}

const TRIES = 5
const BUSY_TRIES = 120

/** Goes by what the head holds, not by its answers, because those can get lost. */
async function settle({ pay, withdraw }: Batch, { head, addresses, wait = 8_000 }: Runner, busy: () => void): Promise<'sent' | 'unsure'> {
  const last = (withdraw ?? pay)!
  let tries = 0
  let waits = 0
  for (;;) {
    if ((await head.activity(addresses)).some((a) => a.id === last.txId)) return 'sent'
    const held = new Set((await head.utxos(addresses)).map((u) => u.ref))
    const unspent = (tx: Ready | undefined) => !!tx && tx.inputs.every((ref) => held.has(ref))
    // A withdrawal can only be sent once the payment that prepares it went through.
    const next = unspent(withdraw) ? withdraw : unspent(pay) ? pay : null
    if (!next && ++tries > TRIES) return 'unsure'
    try {
      if (next === pay && pay) {
        if (await head.pay(pay.hex)) continue
      } else if (next) await head.withdraw(next.hex)
    } catch (e) {
      const { message } = e as Error
      // A head settles one withdrawal at a time, and servers limit how often anyone can ask.
      if (message === HEAD_BUSY || message === TOO_FAST) {
        busy()
        if (++waits > BUSY_TRIES) throw e
        await pause(wait)
      } else if (++tries > TRIES) throw e
    }
    await pause(wait)
  }
}
