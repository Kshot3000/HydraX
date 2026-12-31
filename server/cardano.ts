import { parseAddress } from '../src/core/network'
import { type CardanoRules, PRICE_SCALE } from '../src/core/trade'
import type { Utxo, Value } from '../src/core/value'
import { HydraError } from './hydra'

const PAGE = 100
const MAX_PAGES = 5
/** Everyone's drawers and offers wait at the same address after a head closes. */
const MAX_SCRIPT_PAGES = 200
const FRESH_MS = 15_000
const RULES_MS = 60 * 60_000
const UNAVAILABLE = 'Cardano can’t be looked up right now'

/** Looks up addresses on Cardano itself, through any service with the Blockfrost API. The answers are kept for a moment, because the service counts requests. */
export class CardanoLookup {
  private recent = new Map<string, { at: number; utxos: Promise<Utxo[]> }>()

  private latest?: { at: number; rules: Promise<CardanoRules> }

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

  rules(): Promise<CardanoRules> {
    if (this.latest && Date.now() - this.latest.at < RULES_MS) return this.latest.rules
    const rules = this.loadRules()
    this.latest = { at: Date.now(), rules }
    rules.catch(() => (this.latest = undefined))
    return rules
  }

  private async loadRules(): Promise<CardanoRules> {
    const p = await this.get('/epochs/latest/parameters')
    const costs = p?.cost_models_raw?.PlutusV3
    if (!Array.isArray(costs)) throw new HydraError(UNAVAILABLE)
    const price = (n: number) => BigInt(Math.ceil(n * Number(PRICE_SCALE)))
    return {
      coinsPerByte: BigInt(p.coins_per_utxo_size),
      feePerByte: BigInt(p.min_fee_a),
      feeFixed: BigInt(p.min_fee_b),
      memoryPrice: price(p.price_mem),
      stepsPrice: price(p.price_step),
      collateralPercent: BigInt(p.collateral_percent),
      contractCosts: costs.map(BigInt),
    }
  }

  /** Null when the service knows nothing about it. */
  private async get(path: string): Promise<any> {
    try {
      const res = await fetch(`${this.url}/api/v0${path}`, { headers: { project_id: this.key }, signal: AbortSignal.timeout(10_000) })
      if (res.status === 404) return null
      if (!res.ok) throw new Error(`answered ${res.status}`)
      return await res.json()
    } catch (e) {
      console.error('Cardano service:', (e as Error).message)
      throw new HydraError(UNAVAILABLE)
    }
  }

  private async load(address: string): Promise<Utxo[]> {
    const found: Utxo[] = []
    for (let page = 1; page <= (parseAddress(address).paymentKeyHash ? MAX_PAGES : MAX_SCRIPT_PAGES); page++) {
      const list: any[] | null = await this.get(`/addresses/${address}/utxos?count=${PAGE}&page=${page}`)
      if (!list) break // Never used on Cardano
      for (const u of list) {
        const value: Value = Object.fromEntries(u.amount.map((a: { unit: string; quantity: string }) => [a.unit, BigInt(a.quantity)]))
        found.push({ ref: `${u.tx_hash}#${u.output_index}`, address, value, ...((u.data_hash || u.inline_datum || u.reference_script_hash) && { special: true }), ...(u.inline_datum && { datum: u.inline_datum }) })
      }
      if (list.length < PAGE) break
    }
    return found
  }
}
