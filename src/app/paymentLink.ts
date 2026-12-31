import type { Activity } from '../core/ledger'
import { type Network, checkAddress } from '../core/network'
import { type Every, MAX_TIMES, type RepeatPlan, refOf } from '../core/repeat'
import { tillId } from '../core/till'
import { MAX_NOTE_BYTES } from '../core/tx'
import { formatAmount, parseAmount } from '../core/value'

/** A request to be paid. `ref` is unique, and comes back in the payment so it can be matched. */
export interface PaymentRequest {
  to: string
  /** What each person pays, or the sum of `shares`. */
  amount: bigint
  note: string
  ref: string
  /** How many people this is sent to, when a bill is split. Each pays `amount`. */
  people: number
  /** How many ways the bill was split, counting the person asking. Not part of the link. */
  split?: number
  /** Asks one person to pay `amount` again and again, a set number of times. */
  repeat?: RepeatPlan
  /** Who pays what, when the shares differ. */
  shares?: Share[]
  /** The register this is for. If it has a cash drawer, the money goes in there. */
  till?: string
}

export interface Share {
  name: string
  amount: bigint
}
export const MAX_SHARES = 12
export const MAX_SHARE_NAME = 20

export const MAX_SPLIT = 30
const CENT = 10_000n

/** One person's share of a bill. Rounded up to a cent, so the shares always cover it. */
export function shareOf(total: bigint, people: number): bigint {
  const n = BigInt(people)
  return total % n === 0n ? total / n : ((total + n * CENT - 1n) / (n * CENT)) * CENT
}

const SEPARATOR = ' #'
export const MAX_REQUEST_NOTE = 40

export function newRequest(to: string, amount: bigint, note: string, people = 1): PaymentRequest {
  if (amount <= 0n) throw new Error('Enter an amount above zero')
  const ref = Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => b.toString(16).padStart(2, '0')).join('')
  const request = { to, amount, note: note.trim(), ref, people }
  if (new TextEncoder().encode(paymentNote(request)).length > MAX_NOTE_BYTES) throw new Error('That description is too long')
  return request
}

/** One person's part of an unequal split, as a request of its own. The end of its reference says whose it is. */
export const shareRequest = (r: PaymentRequest, i: number): PaymentRequest => ({ to: r.to, amount: r.shares![i]!.amount, note: r.note, ref: refOf(r.ref, i), people: 1 })

/** Who has paid a request, found by the reference that comes back in the payment's note. */
export function payersOf(r: PaymentRequest, activity: Activity[]): string[] {
  if (r.shares) return paidShares(r, activity).filter((a) => a !== null)
  const { ref } = r.repeat ? { ref: refOf(r.ref, 0) } : r
  return activity.filter((a) => a.kind === 'payment' && a.amount >= r.amount && a.note?.endsWith(`#${ref}`)).map((a) => a.others[0] ?? '')
}
/** For each share, the address that paid it. */
export const paidShares = (r: PaymentRequest, activity: Activity[]): (string | null)[] => r.shares!.map((_, i) => payersOf(shareRequest(r, i), activity)[0] ?? null)

/** What to send to friends who haven't paid yet. */
export function reminder(r: PaymentRequest, activity: Activity[]): string {
  const what = r.note && ` for ${r.note}`
  if (r.shares) {
    const paid = paidShares(r, activity)
    return `Still to pay${what}: ${r.shares.filter((_, i) => paid[i] === null).map((s) => `${s.name} ${formatAmount(s.amount)}`).join(', ')} USDCx`
  }
  const left = r.people - payersOf(r, activity).length
  return `${left === 1 ? 'One person still needs' : `${left} people still need`} to pay ${formatAmount(r.amount)} USDCx${what}`
}

export const paymentNote = (r: PaymentRequest) => `${r.note}${SEPARATOR}${r.ref}`.trim()
export const showNote = (note: string) => note.replace(/ ?#[0-9a-f]{10}$/, '')

export const splitUp = (shares: Share[]) => ({ shares, amount: shares.reduce((n, s) => n + s.amount, 0n), people: shares.length })

export function requestLink(r: PaymentRequest, base: string): string {
  const plain = (n: bigint) => formatAmount(n, 0).replace(/,/g, '')
  const q = new URLSearchParams({ to: r.to, ...(!r.shares && { amount: plain(r.amount) }), note: r.note, ref: r.ref, ...(!r.shares && r.people > 1 && { people: String(r.people) }), ...(r.repeat && { every: r.repeat.every, times: String(r.repeat.times) }), ...(r.till && { till: r.till }) })
  for (const s of r.shares ?? []) {
    q.append('who', s.name)
    q.append('owes', plain(s.amount))
  }
  return `${base}#pay?${q}`
}

export function readRequest(hash: string, network: Network): PaymentRequest | null {
  if (!hash.startsWith('#pay?')) return null
  const q = new URLSearchParams(hash.slice(5))
  const ref = q.get('ref') ?? ''
  if (!/^[0-9a-f]{10}$/.test(ref)) throw new Error('This payment link is incomplete')
  const base = { to: checkAddress(q.get('to') ?? '', network), note: (q.get('note') ?? '').slice(0, MAX_REQUEST_NOTE), ref }
  const owes = q.getAll('owes')
  if (owes.length) {
    const who = q.getAll('who')
    const shares = owes.map((amount, i) => ({ name: (who[i] ?? '').trim().slice(0, MAX_SHARE_NAME), amount: parseAmount(amount) }))
    if (who.length !== owes.length || owes.length > MAX_SHARES || shares.some((s) => !s.name || s.amount <= 0n)) throw new Error('This payment link is incomplete')
    return { ...base, ...splitUp(shares) }
  }
  const request = { ...base, amount: parseAmount(q.get('amount') ?? ''), people: Math.min(Math.max(Math.trunc(Number(q.get('people'))) || 1, 1), MAX_SPLIT) }
  if (request.amount <= 0n) throw new Error('This payment link has no amount')
  const every = q.get('every')
  const till = q.get('till')
  if (till !== null && !/^[0-9a-f]{24}$/.test(till)) throw new Error('This payment link is incomplete')
  if (every === null) return { ...request, ...(till && { till }) }
  // Taking it for a single payment would hide what is being asked.
  const times = Number(q.get('times'))
  if (!['week', 'month'].includes(every) || !Number.isInteger(times) || times < 2 || times > MAX_TIMES) throw new Error('This payment link is incomplete')
  return { ...request, people: 1, repeat: { every: every as Every, times } }
}

/** What a till's sticker says. It never changes, so the same sticker serves every sale. */
export interface TillLink {
  to: string
  id: string
  name: string
}
export const MAX_TILL_NAME = 30

export const tillLink = (till: { key: string; name: string }, to: string, base: string) => `${base}#till?${new URLSearchParams({ to, id: tillId(till.key), name: till.name })}`

export function readTill(hash: string, network: Network): TillLink | null {
  if (!hash.startsWith('#till?')) return null
  const q = new URLSearchParams(hash.slice(6))
  const id = q.get('id') ?? ''
  const name = (q.get('name') ?? '').trim().slice(0, MAX_TILL_NAME)
  if (!/^[0-9a-f]{24}$/.test(id) || !name) throw new Error('This till sticker is incomplete')
  return { to: checkAddress(q.get('to') ?? '', network), id, name }
}
