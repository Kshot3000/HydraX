import { toJson } from '../core/api'
import type { Payout } from '../core/payout'
import type { Repeat } from '../core/repeat'
import type { PaymentRequest } from './paymentLink'

// Conveniences kept in this browser. Everything still works when storage is refused, as in private windows.
export function read<T>(key: string, empty: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T | null) ?? empty
  } catch {
    return empty
  }
}
export function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, toJson(value))
  } catch {}
}

export interface Contact {
  name: string
  address: string
}
export const savedContacts = () => read<Contact[]>('hydrax-contacts', [])
export const saveContacts = (c: Contact[]) => write('hydrax-contacts', c)

const BACKED_UP = 'hydrax-backed-up'
export const isBackedUp = (address: string) => read<string[]>(BACKED_UP, []).includes(address)
export const markBackedUp = (address: string) => write(BACKED_UP, [...new Set([...read<string[]>(BACKED_UP, []), address])])

/** A shop's till. The key lets this device set the bill that customers see. */
export interface Till {
  key: string
  name: string
}
export const savedTills = () => read<Record<string, Till>>('hydrax-tills', {})
export const saveTills = (t: Record<string, Till>) => write('hydrax-tills', t)

/** A list of payments that is under way, by the address that pays. It holds what is needed to go on without paying anyone twice. */
type Payouts = Record<string, Payout>
export function savedPayout(address: string): Payout | null {
  const p = read<Payouts>('hydrax-payouts', {})[address]
  return p ? { ...p, rows: p.rows.map((r) => ({ ...r, amount: BigInt(r.amount) })) } : null
}
/** Returns whether it was really kept, because it must not go on without. */
export function savePayout(address: string, p: Payout | null): boolean {
  const { [address]: _, ...rest } = read<Payouts>('hydrax-payouts', {})
  try {
    localStorage.setItem('hydrax-payouts', toJson(p ? { ...rest, [address]: p } : rest))
    return true
  } catch {
    return false
  }
}

/** Payments that repeat, by the address that pays. */
export type Repeats = Record<string, Repeat[]>
export const savedRepeats = (): Repeats => Object.fromEntries(Object.entries(read<Repeats>('hydrax-repeats', {})).map(([k, list]) => [k, list.map((r) => ({ ...r, amount: BigInt(r.amount) }))]))
/** Returns whether they were really kept, because nothing may be paid without. */
export function saveRepeats(r: Repeats): boolean {
  try {
    localStorage.setItem('hydrax-repeats', toJson(r))
    return true
  } catch {
    return false
  }
}

/** Open requests, newest first, by the address they pay. */
export type Requests = Record<string, PaymentRequest[]>
export const savedRequests = (): Requests =>
  Object.fromEntries(Object.entries(read<Requests>('hydrax-open-requests', {})).map(([k, list]) => [k, list.map((r) => ({ ...r, amount: BigInt(r.amount), ...(r.shares && { shares: r.shares.map((s) => ({ ...s, amount: BigInt(s.amount) })) }) }))]))
export const saveRequests = (r: Requests) => write('hydrax-open-requests', r)
