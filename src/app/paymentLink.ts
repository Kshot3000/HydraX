import { type Network, checkAddress } from '../core/network'
import { tillId } from '../core/till'
import { MAX_NOTE_BYTES } from '../core/tx'
import { formatAmount, parseAmount } from '../core/value'

/** A request to be paid. `ref` is unique, and comes back in the payment so it can be matched. */
export interface PaymentRequest {
  to: string
  amount: bigint
  note: string
  ref: string
  /** How many people this is sent to, when a bill is split. Each pays `amount`. */
  people: number
  /** How many ways the bill was split, counting the person asking. Not part of the link. */
  split?: number
}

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

export const paymentNote = (r: PaymentRequest) => `${r.note}${SEPARATOR}${r.ref}`.trim()
export const showNote = (note: string) => note.replace(/ ?#[0-9a-f]{10}$/, '')

export function requestLink(r: PaymentRequest, base: string): string {
  const q = new URLSearchParams({ to: r.to, amount: formatAmount(r.amount, 0).replace(/,/g, ''), note: r.note, ref: r.ref, ...(r.people > 1 && { people: String(r.people) }) })
  return `${base}#pay?${q}`
}

export function readRequest(hash: string, network: Network): PaymentRequest | null {
  if (!hash.startsWith('#pay?')) return null
  const q = new URLSearchParams(hash.slice(5))
  const ref = q.get('ref') ?? ''
  if (!/^[0-9a-f]{10}$/.test(ref)) throw new Error('This payment link is incomplete')
  const request = { to: checkAddress(q.get('to') ?? '', network), amount: parseAmount(q.get('amount') ?? ''), note: (q.get('note') ?? '').slice(0, MAX_REQUEST_NOTE), ref, people: Math.min(Math.max(Math.trunc(Number(q.get('people'))) || 1, 1), MAX_SPLIT) }
  if (request.amount <= 0n) throw new Error('This payment link has no amount')
  return request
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
