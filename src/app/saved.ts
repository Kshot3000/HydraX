import { toJson } from '../core/api'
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

/** Open requests, newest first, by the address they pay. */
export type Requests = Record<string, PaymentRequest[]>
export const savedRequests = (): Requests =>
  Object.fromEntries(Object.entries(read<Requests>('hydrax-open-requests', {})).map(([k, list]) => [k, list.map((r) => ({ ...r, amount: BigInt(r.amount), ...(r.shares && { shares: r.shares.map((s) => ({ ...s, amount: BigInt(s.amount) })) }) }))]))
export const saveRequests = (r: Requests) => write('hydrax-open-requests', r)
