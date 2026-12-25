import { type Network, checkAddress } from '../core/network'
import { MAX_NOTE_BYTES } from '../core/tx'
import { formatAmount, parseAmount } from '../core/value'

/** A request to be paid. `ref` is unique, and comes back in the payment so it can be matched. */
export interface PaymentRequest {
  to: string
  amount: bigint
  note: string
  ref: string
}

const SEPARATOR = ' #'
export const MAX_REQUEST_NOTE = 40

export function newRequest(to: string, amount: bigint, note: string): PaymentRequest {
  if (amount <= 0n) throw new Error('Enter an amount above zero')
  const ref = Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => b.toString(16).padStart(2, '0')).join('')
  const request = { to, amount, note: note.trim(), ref }
  if (new TextEncoder().encode(paymentNote(request)).length > MAX_NOTE_BYTES) throw new Error('That description is too long')
  return request
}

export const paymentNote = (r: PaymentRequest) => `${r.note}${SEPARATOR}${r.ref}`.trim()
export const showNote = (note: string) => note.replace(/ ?#[0-9a-f]{10}$/, '')

export function requestLink(r: PaymentRequest, base: string): string {
  const q = new URLSearchParams({ to: r.to, amount: formatAmount(r.amount, 0).replace(/,/g, ''), note: r.note, ref: r.ref })
  return `${base}#pay?${q}`
}

export function readRequest(hash: string, network: Network): PaymentRequest | null {
  if (!hash.startsWith('#pay?')) return null
  const q = new URLSearchParams(hash.slice(5))
  const ref = q.get('ref') ?? ''
  if (!/^[0-9a-f]{10}$/.test(ref)) throw new Error('This payment link is incomplete')
  const request = { to: checkAddress(q.get('to') ?? '', network), amount: parseAmount(q.get('amount') ?? ''), note: (q.get('note') ?? '').slice(0, MAX_REQUEST_NOTE), ref }
  if (request.amount <= 0n) throw new Error('This payment link has no amount')
  return request
}
