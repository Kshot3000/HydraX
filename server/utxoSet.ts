import { decodeTx } from '../src/core/tx'
import type { Utxo } from '../src/core/value'

/**
 * Who holds what in the head, kept up to date from the node's events. Asking the node for everything after each
 * payment would cost more the more people use it. When something other than a payment moves money, it asks again.
 */
export class UtxoSet {
  private byRef = new Map<string, Utxo>()
  private byAddress = new Map<string, Map<string, Utxo>>()
  private stale = true
  private loading?: Promise<void>
  /** Payments that were confirmed while the node was being asked, which its answer may or may not include. */
  private meanwhile: string[] | null = null

  constructor(
    private readonly load: () => Promise<Utxo[]>,
    private readonly loaded: (all: Utxo[]) => void = () => {},
  ) {}

  /** Something else than a payment happened. */
  doubt() {
    this.stale = true
  }

  apply(txHex: string) {
    this.meanwhile?.push(txHex)
    const { txId, inputs, outputs } = decodeTx(txHex)
    for (const ref of inputs) if (!this.remove(ref)) this.stale = true
    outputs.forEach((o, i) => this.put({ ...o, ref: `${txId}#${i}` }))
  }

  async ready(): Promise<void> {
    while (this.stale || this.loading) await (this.loading ??= this.reload().finally(() => (this.loading = undefined)))
  }

  async at(addresses: Iterable<string>): Promise<Utxo[]> {
    await this.ready()
    return [...new Set(addresses)].flatMap((a) => [...(this.byAddress.get(a)?.values() ?? [])])
  }

  private async reload() {
    this.stale = false
    this.meanwhile = []
    try {
      const all = await this.load()
      const since = this.meanwhile
      this.byRef.clear()
      this.byAddress.clear()
      all.forEach((u) => this.put(u))
      this.loaded(all)
      this.meanwhile = null
      const { stale } = this
      since.forEach((hex) => this.apply(hex))
      // Inputs can be missing here only because the answer already had them spent.
      this.stale = stale
    } catch (e) {
      this.stale = true
      throw e
    } finally {
      this.meanwhile = null
    }
  }

  private put(u: Utxo) {
    this.byRef.set(u.ref, u)
    let there = this.byAddress.get(u.address)
    if (!there) this.byAddress.set(u.address, (there = new Map()))
    there.set(u.ref, u)
  }

  private remove(ref: string): boolean {
    const u = this.byRef.get(ref)
    if (!u) return false
    this.byRef.delete(ref)
    const there = this.byAddress.get(u.address)!
    there.delete(ref)
    if (!there.size) this.byAddress.delete(u.address)
    return true
  }
}
