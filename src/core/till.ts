import { sha256 } from '@noble/hashes/sha2.js'
import { fromHex, toHex } from './bytes'

/** The bill a shop is showing at its till. Who it pays is on the sticker, so a server can't redirect the money. */
export interface Bill {
  amount: bigint
  note: string
  ref: string
  people: number
}

export const newTillKey = () => toHex(crypto.getRandomValues(new Uint8Array(16)))

/** The id on the sticker. Only the shop's device has the key behind it, so only the shop can set the bill. */
export function tillId(key: string): string {
  if (!/^[0-9a-f]{32}$/.test(key)) throw new Error('Unknown till')
  return toHex(sha256(fromHex(key)).slice(0, 12))
}

export function readBill(b: any): Bill {
  const amount = /^\d{1,18}$/.test(String(b?.amount)) ? BigInt(b.amount) : 0n
  const ok = amount > 0n && typeof b.note === 'string' && b.note.length <= 40 && /^[0-9a-f]{10}$/.test(b.ref) && Number.isInteger(b.people) && b.people >= 1 && b.people <= 30
  if (!ok) throw new Error('Badly formed bill')
  return { amount, note: b.note, ref: b.ref, people: b.people }
}
