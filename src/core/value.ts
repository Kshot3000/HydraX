/** Amounts by unit: 'lovelace', or a token's policy id and asset name in hex. */
export type Value = Record<string, bigint>

export interface TxOut {
  address: string
  value: Value
  /** Has a datum or reference script, so this app leaves it alone. */
  special?: boolean
  /** Data stored with it, as hex. Contracts read this. */
  datum?: string
}
export interface Utxo extends TxOut {
  /** `<transaction id>#<output index>` */
  ref: string
}

export function addValues(...values: Value[]): Value {
  const out: Value = {}
  for (const v of values) for (const [unit, n] of Object.entries(v)) out[unit] = (out[unit] ?? 0n) + n
  return clean(out)
}

export function subtract(a: Value, b: Value): Value {
  return addValues(a, Object.fromEntries(Object.entries(b).map(([u, n]) => [u, -n])))
}

const clean = (v: Value): Value => Object.fromEntries(Object.entries(v).filter(([, n]) => n !== 0n))
export const isZero = (v: Value) => Object.values(v).every((n) => n === 0n)
export const hasNegative = (v: Value) => Object.values(v).some((n) => n < 0n)
export const amountOf = (v: Value, unit: string) => v[unit] ?? 0n

// Both ada and USDCx have six decimals.
const DECIMALS = 6

export function parseAmount(text: string): bigint {
  const m = /^(\d{0,12})(?:\.(\d{0,6}))?$/.exec(text.trim().replace(/,/g, ''))
  if (!m || !(m[1] || m[2])) throw new Error('Enter an amount like 12.50')
  return BigInt(m[1] || '0') * 10n ** BigInt(DECIMALS) + BigInt((m[2] ?? '').padEnd(DECIMALS, '0'))
}

export function formatAmount(n: bigint, minDecimals = 2): string {
  const sign = n < 0n ? '-' : ''
  const digits = (n < 0n ? -n : n).toString().padStart(DECIMALS + 1, '0')
  const whole = digits.slice(0, -DECIMALS).replace(/\B(?=(\d{3})+$)/g, ',')
  const fraction = digits.slice(-DECIMALS).replace(/0+$/, '').padEnd(minDecimals, '0')
  return sign + whole + (fraction && '.' + fraction)
}
