import type { Utxo, Value } from '../src/core/value'
import { HydraError } from './hydra'

const PAGE = 100
const MAX_PAGES = 5
const FRESH_MS = 15_000
const UNAVAILABLE = 'What this wallet holds on Cardano can’t be looked up right now'

/** Looks up addresses on Cardano itself, through any service with the Blockfrost API. The answers are kept for a moment, because the service counts requests. */
export class CardanoLookup {
  private recent = new Map<string, { at: number; utxos: Promise<Utxo[]> }>()

  constructor(
    private readonly url: string,
    private readonly key: string,
  ) {}

  utxos(address: string): Promise<Utxo[]> {
    const now = Date.now()
    for (const [a, r] of this.recent) if (now - r.at > FRESH_MS) this.recent.delete(a)
    const known = this.recent.get(address)
    if (known) return known.utxos
    const utxos = this.load(address)
    this.recent.set(address, { at: now, utxos })
    utxos.catch(() => this.recent.delete(address))
    return utxos
  }

  /** After a deposit, the old answer is wrong. */
  forget() {
    this.recent.clear()
  }

  private async load(address: string): Promise<Utxo[]> {
    const found: Utxo[] = []
    for (let page = 1; page <= MAX_PAGES; page++) {
      let list: any[]
      try {
        const res = await fetch(`${this.url}/api/v0/addresses/${address}/utxos?count=${PAGE}&page=${page}`, { headers: { project_id: this.key }, signal: AbortSignal.timeout(10_000) })
        if (res.status === 404) break // Never used on Cardano
        if (!res.ok) throw new Error(`answered ${res.status}`)
        list = (await res.json()) as any[]
      } catch (e) {
        console.error('Cardano service:', (e as Error).message)
        throw new HydraError(UNAVAILABLE)
      }
      for (const u of list) {
        const value: Value = Object.fromEntries(u.amount.map((a: { unit: string; quantity: string }) => [a.unit, BigInt(a.quantity)]))
        found.push({ ref: `${u.tx_hash}#${u.output_index}`, address, value, ...((u.data_hash || u.inline_datum || u.reference_script_hash) && { special: true }) })
      }
      if (list.length < PAGE) break
    }
    return found
  }
}
