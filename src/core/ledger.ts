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
  sentTo?: string[]
}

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
  const others = [...new Set([...(spent ? e.to : e.from).map((o) => o.address), ...(e.sentTo ?? [])].filter((a) => !mine.has(a)))]
  return { id: e.id, kind: e.kind, time: e.time, amount, lovelace, others, ...(e.note && { note: e.note }), ...(e.pending && { pending: true }) }
}

/** Remembers outputs and transactions, so that past payments can be shown. */
export class History {
  private outputs = new Map<string, TxOut>()
  private entries: Entry[] = []
  private seen = new Set<string>()

  constructor(private limit = 20_000) {}

  know(utxos: Iterable<[string, TxOut]>) {
    for (const [ref, out] of utxos) this.outputs.set(ref, out)
  }

  addTx(txHex: string, time: number, kind: Activity['kind'] = 'payment'): DecodedTx {
    const tx = decodeTx(txHex)
    const from = tx.inputs.flatMap((ref) => this.outputs.get(ref) ?? [])
    for (const ref of tx.inputs) this.outputs.delete(ref)
    if (kind === 'payment') this.know(tx.outputs.map((o, i) => [`${tx.txId}#${i}`, o]))
    this.add({ id: tx.txId, kind, time, from, to: kind === 'payment' ? tx.outputs : [], note: tx.note, ...(kind === 'withdrawal' && { pending: true, sentTo: tx.outputs.map((o) => o.address) }) })
    return tx
  }

  add(e: Entry) {
    if (this.seen.has(e.id)) return
    this.seen.add(e.id)
    this.entries.push(e)
    if (this.entries.length > this.limit) this.seen.delete(this.entries.shift()!.id)
  }

  /** A head settles one withdrawal at a time, so there is only ever one to mark. Returns whether there was. */
  settleWithdrawal(): boolean {
    const pending = this.entries.filter((e) => e.pending)
    for (const e of pending) e.pending = false
    return pending.length > 0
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
