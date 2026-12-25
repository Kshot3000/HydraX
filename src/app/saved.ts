import { toJson } from '../core/api'
import type { PaymentRequest } from './paymentLink'

// Conveniences kept in this browser. Everything still works when storage is refused, as in private windows.
function read<T>(key: string, empty: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T | null) ?? empty
  } catch {
    return empty
  }
}
function write(key: string, value: unknown) {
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

/** Open requests, newest first, by the address they pay. */
export type Requests = Record<string, PaymentRequest[]>
export const savedRequests = (): Requests =>
  Object.fromEntries(Object.entries(read<Requests>('hydrax-open-requests', {})).map(([k, list]) => [k, list.map((r) => ({ ...r, amount: BigInt(r.amount) }))]))
export const saveRequests = (r: Requests) => write('hydrax-open-requests', r)
