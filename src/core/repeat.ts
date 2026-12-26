import type { Head } from './api'
import { type Rules, buildPayment } from './payments'
import type { UnsignedTx } from './tx'
import { amountOf } from './value'

export type Every = 'week' | 'month'
export const MAX_TIMES = 60

export interface RepeatPlan {
  every: Every
  times: number
}

/** A payment that repeats. What the payer approved is `amount`, `times` times, and never more. */
export interface Repeat extends RepeatPlan {
  /** Ten hex digits. The last two make room for the number of the payment. */
  ref: string
  to: string
  amount: bigint
  note: string
  /** When the first payment was due. The others follow from it. */
  start: number
  /** How many dates are behind us, paid or skipped. */
  done: number
  /** The next payment, signed and maybe sent. Until its fate is known, nothing else may be signed for that date. */
  sending?: { hex: string; txId: string; inputs: string[]; after?: string }
}

/** The date of payment `n`, counted from 0. A month without that day uses its last day. */
export function dateOf({ start, every }: Pick<Repeat, 'start' | 'every'>, n: number): number {
  const d = new Date(start)
  if (every === 'week') return d.setDate(d.getDate() + 7 * n)
  const day = d.getDate()
  d.setDate(1)
  d.setMonth(d.getMonth() + n)
  return d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()))
}

/** How many payments are due and not made yet. */
export function dueNow(r: Repeat, now: number): number {
  let n = r.done
  while (n < r.times && dateOf(r, n) <= now) n++
  return n - r.done
}

export const refOf = (ref: string, n: number) => ref.slice(0, 8) + n.toString(16).padStart(2, '0')
export const noteOf = (r: Repeat) => `${r.note} #${refOf(r.ref, r.done)}`.trim()

export const UNSURE = 'The head doesn’t say whether this was paid. Check your history, then pay or skip it.'

export interface Payer {
  head: Head
  address: string
  addresses: string[]
  rules: Rules
  sign: (tx: UnsignedTx) => Promise<string>
  /** Must keep it somewhere safe before it returns, because that is what prevents paying twice. */
  save: (r: Repeat) => void
  /** How long the history may lag behind the balance, in milliseconds. */
  lag?: number
}

/**
 * Makes the next payment. It is signed and kept before it is sent, and after an interruption the very same
 * transaction is sent again, which the head accepts only once. Returns the repeat as it is afterwards.
 */
export async function payNext(repeat: Repeat, { head, address, addresses, rules, sign, save, lag = 3_000 }: Payer): Promise<Repeat> {
  let r = repeat
  const keep = (change: Partial<Repeat>) => {
    const next = { ...r, ...change }
    save(next)
    r = next
  }
  const paid = () => keep({ done: r.done + 1, sending: undefined })
  if (r.done >= r.times) return r

  if (r.sending) {
    const { txId, inputs, after } = r.sending
    const held = new Set((await head.utxos(addresses)).map((u) => u.ref))
    const gone = !inputs.every((ref) => held.has(ref))
    if (gone) await new Promise((done) => setTimeout(done, lag))
    const past = await head.activity(addresses, true)
    if (past.some((a) => a.id === txId)) {
      paid()
      return r
    }
    if (gone) {
      // It can't go through any more. That is only certain if the history shows what spent the money instead.
      const then = after === undefined ? past.length : past.findIndex((a) => a.id === after)
      if (!past.slice(0, Math.max(then, 0)).some((a) => a.amount < 0n || a.lovelace < 0n)) throw new Error(UNSURE)
      keep({ sending: undefined })
    }
  }
  if (!r.sending) {
    const [utxos, past] = await Promise.all([head.utxos(addresses), head.activity(addresses, true)])
    if (utxos.reduce((n, u) => n + amountOf(u.value, rules.token), 0n) < r.amount) throw new Error('There isn’t enough USDCx for this payment')
    const tx = buildPayment(utxos, [{ address: r.to, amount: r.amount }], address, rules, noteOf(r))
    keep({ sending: { hex: await sign(tx), txId: tx.txId, inputs: tx.inputs.map((u) => u.ref), ...(past[0] && { after: past[0].id }) } })
  }
  if (await head.pay(r.sending!.hex)) paid()
  return r
}
