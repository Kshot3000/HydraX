// The small part of CBOR that Cardano transactions use. `split*` return the raw
// bytes of each item, so a transaction body can be hashed and passed on unchanged.
import { concat } from './bytes'

export class Tag {
  constructor(
    readonly tag: number,
    readonly value: Cbor,
  ) {}
}
export type Cbor = bigint | string | boolean | null | Uint8Array | Tag | Cbor[] | Map<Cbor, Cbor>

function head(major: number, n: bigint): Uint8Array {
  const m = major << 5
  if (n < 24n) return Uint8Array.of(m | Number(n))
  const size = n < 0x100n ? 1 : n < 0x10000n ? 2 : n < 0x100000000n ? 4 : 8
  if (n >= 1n << 64n) throw new Error('Number too large')
  const out = new Uint8Array(1 + size)
  out[0] = m | { 1: 24, 2: 25, 4: 26, 8: 27 }[size]!
  for (let i = size; i > 0; i--, n >>= 8n) out[i] = Number(n & 0xffn)
  return out
}

export function encode(v: Cbor): Uint8Array {
  if (typeof v === 'bigint') return v >= 0n ? head(0, v) : head(1, -1n - v)
  if (typeof v === 'boolean') return Uint8Array.of(v ? 0xf5 : 0xf4)
  if (v === null) return Uint8Array.of(0xf6)
  if (typeof v === 'string') {
    const b = new TextEncoder().encode(v)
    return concat(head(3, BigInt(b.length)), b)
  }
  if (v instanceof Uint8Array) return concat(head(2, BigInt(v.length)), v)
  if (v instanceof Tag) return concat(head(6, BigInt(v.tag)), encode(v.value))
  if (Array.isArray(v)) return concat(head(4, BigInt(v.length)), ...v.map(encode))
  return concat(head(5, BigInt(v.size)), ...[...v].flatMap(([k, x]) => [encode(k), encode(x)]))
}

const INDEFINITE = -1n
const MAX_DEPTH = 64

class Reader {
  at = 0
  constructor(readonly b: Uint8Array) {}

  byte(): number {
    if (this.at >= this.b.length) throw new Error('CBOR ended early')
    return this.b[this.at++]!
  }
  take(n: bigint): Uint8Array {
    if (n > BigInt(this.b.length - this.at)) throw new Error('CBOR ended early')
    const out = this.b.slice(this.at, this.at + Number(n))
    this.at += Number(n)
    return out
  }
  head(): [major: number, arg: bigint, info: number] {
    const first = this.byte()
    const info = first & 31
    if (info < 24) return [first >> 5, BigInt(info), info]
    if (info === 31) return [first >> 5, INDEFINITE, info]
    if (info > 27) throw new Error('Invalid CBOR')
    let n = 0n
    for (const x of this.take(1n << BigInt(info - 24))) n = (n << 8n) | BigInt(x)
    return [first >> 5, n, info]
  }
  /** Runs `item` once per entry of an array or map. */
  each(n: bigint, item: () => void) {
    if (n !== INDEFINITE) {
      for (let i = 0n; i < n; i++) item()
      return
    }
    while (this.b[this.at] !== 0xff) item()
    this.at++
  }
  value(depth = 0): Cbor {
    if (depth > MAX_DEPTH) throw new Error('CBOR nested too deeply')
    const [major, n, info] = this.head()
    switch (major) {
      case 0:
        return n
      case 1:
        return -1n - n
      case 2:
      case 3: {
        let bytes: Uint8Array
        if (n === INDEFINITE) {
          const parts: Uint8Array[] = []
          this.each(n, () => {
            const [m, len] = this.head()
            if (m !== major || len === INDEFINITE) throw new Error('Invalid CBOR string')
            parts.push(this.take(len))
          })
          bytes = concat(...parts)
        } else bytes = this.take(n)
        return major === 2 ? bytes : new TextDecoder().decode(bytes)
      }
      case 4: {
        const out: Cbor[] = []
        this.each(n, () => out.push(this.value(depth + 1)))
        return out
      }
      case 5: {
        const out = new Map<Cbor, Cbor>()
        this.each(n, () => {
          const k = this.value(depth + 1)
          out.set(k, this.value(depth + 1))
        })
        return out
      }
      case 6:
        return new Tag(Number(n), this.value(depth + 1))
      default:
        if (info === 20 || info === 21) return info === 21
        if (info === 22 || info === 23) return null
        throw new Error('Unsupported CBOR value')
    }
  }
  raw(): Uint8Array {
    const start = this.at
    this.value()
    return this.b.slice(start, this.at)
  }
}

function whole<T>(b: Uint8Array, read: (r: Reader) => T): T {
  const r = new Reader(b)
  const out = read(r)
  if (r.at !== b.length) throw new Error('Unexpected bytes after CBOR')
  return out
}

export const decode = (b: Uint8Array): Cbor => whole(b, (r) => r.value())

export const splitArray = (b: Uint8Array): Uint8Array[] =>
  whole(b, (r) => {
    const [major, n] = r.head()
    if (major !== 4) throw new Error('Expected a CBOR array')
    const out: Uint8Array[] = []
    r.each(n, () => out.push(r.raw()))
    return out
  })

export const splitMap = (b: Uint8Array): [Uint8Array, Uint8Array][] =>
  whole(b, (r) => {
    const [major, n] = r.head()
    if (major !== 5) throw new Error('Expected a CBOR map')
    const out: [Uint8Array, Uint8Array][] = []
    r.each(n, () => out.push([r.raw(), r.raw()]))
    return out
  })

/** Joins raw items back into an array or map without re-encoding them. */
export const joinArray = (items: Uint8Array[]) => concat(head(4, BigInt(items.length)), ...items)
export const joinMap = (items: [Uint8Array, Uint8Array][]) => concat(head(5, BigInt(items.length)), ...items.flat())
