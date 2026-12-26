import { type DecodedTx, decodeTx } from './tx'
import { type TxOut, type Value, addValues, amountOf, subtract } from './value'

export interface Activity {
  id: string
  kind: 'payment' | 'deposit' | 'withdrawal'
  time: number
  /** Change to the viewer's balance: negative when they paid. */
  amount: bigint
  lovelace: bigint
  /** Who was on the other side of a payment. */
  others: string[]
  /** What each of them got, when one payment went to several people. */
  parts?: { address: string; amount: bigint; lovelace: bigint }[]
  note?: string
  /** A withdrawal that Cardano hasn't settled yet. */
  pending?: boolean
}

export interface Entry {
  id: string
  kind: Activity['kind']
  time: number
  from: TxOut[]
  to: TxOut[]
  note?: string
  pending?: boolean
  /** Where a withdrawal goes on Cardano. */
  sentTo?: TxOut[]
}

/** The reference of a payment request, which ends the note of its payment. */
export const refOf = (note: string | undefined) => /#([0-9a-f]{10})$/.exec(note ?? '')?.[1]

const held = (outs: TxOut[], mine: Set<string>): Value => addValues(...outs.filter((o) => mine.has(o.address)).map((o) => o.value))

/** One transaction as seen by the owner of `mine`, or null if it doesn't involve them. */
export function viewEntry(e: Entry, mine: Set<string>, token: string): Activity | null {
  const spent = e.from.some((o) => mine.has(o.address))
  if (!spent && !e.to.some((o) => mine.has(o.address))) return null
  const delta = subtract(held(e.to, mine), held(e.from, mine))
  const amount = amountOf(delta, token)
  const lovelace = amountOf(delta, 'lovelace')
  // Splitting your own balance before a withdrawal moves nothing.
  if (amount === 0n && lovelace === 0n) return null
  const others = [...new Set([...(spent ? e.to : e.from), ...(e.sentTo ?? [])].map((o) => o.address).filter((a) => !mine.has(a)))]
  const parts =
    spent && others.length > 1
      ? others.map((address) => {
          const got = held([...e.to, ...(e.sentTo ?? [])], new Set([address]))
          return { address, amount: amountOf(got, token), lovelace: amountOf(got, 'lovelace') }
        })
      : undefined
  return { id: e.id, kind: e.kind, time: e.time, amount, lovelace, others, ...(parts && { parts }), ...(e.note && { note: e.note }), ...(e.pending && { pending: true }) }
}

/** Remembers outputs and transactions, so that past payments can be shown. */
export class History {
  private outputs = new Map<string, TxOut>()
  private entries: Entry[] = []
  private seen = new Set<string>()
  /** Payments by the reference that ends their note. */
  private byRef = new Map<string, Entry[]>()

  constructor(private limit = 20_000) {}

  know(utxos: Iterable<[string, TxOut]>) {
    for (const [ref, out] of utxos) this.outputs.set(ref, out)
  }

  addTx(txHex: string, time: number, kind: Activity['kind'] = 'payment'): DecodedTx {
    const tx = decodeTx(txHex)
    const from = tx.inputs.flatMap((ref) => this.outputs.get(ref) ?? [])
    for (const ref of tx.inputs) this.outputs.delete(ref)
    if (kind === 'payment') this.know(tx.outputs.map((o, i) => [`${tx.txId}#${i}`, o]))
    this.add({ id: tx.txId, kind, time, from, to: kind === 'payment' ? tx.outputs : [], note: tx.note, ...(kind === 'withdrawal' && { pending: true, sentTo: tx.outputs }) })
    return tx
  }

  add(e: Entry) {
    if (this.seen.has(e.id)) return
    this.seen.add(e.id)
    this.entries.push(e)
    const ref = e.kind === 'payment' && refOf(e.note)
    if (ref) this.byRef.set(ref, [...(this.byRef.get(ref) ?? []), e])
    if (this.entries.length > this.limit) {
      const old = this.entries.shift()!
      this.seen.delete(old.id)
      const oldRef = refOf(old.note)
      const left = oldRef && this.byRef.get(oldRef)?.filter((x) => x !== old)
      if (oldRef && left) left.length ? this.byRef.set(oldRef, left) : this.byRef.delete(oldRef)
    }
  }

  /** A head settles one withdrawal at a time, so there is only ever one to mark. Returns whether there was. */
  settleWithdrawal(): boolean {
    const pending = this.entries.filter((e) => e.pending)
    for (const e of pending) e.pending = false
    return pending.length > 0
  }

  /** What an address was paid with a reference. Payments from the address itself don't count. */
  paidWith(ref: string, address: string, token: string): { id: string; time: number; amount: bigint }[] {
    return (this.byRef.get(ref) ?? [])
      .filter((e) => !e.from.some((o) => o.address === address))
      .map((e) => ({ id: e.id, time: e.time, amount: amountOf(held(e.to, new Set([address])), token) }))
      .filter((p) => p.amount > 0n)
  }

  has = (id: string) => this.seen.has(id)

  view(addresses: string[], token: string, max = 50): Activity[] {
    const mine = new Set(addresses)
    const out: Activity[] = []
    for (let i = this.entries.length - 1; i >= 0 && out.length < max; i--) {
      const a = viewEntry(this.entries[i]!, mine, token)
      if (a) out.push(a)
    }
    return out
  }
}
