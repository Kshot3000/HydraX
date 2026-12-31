import { toHex } from './bytes'
import { type Cbor, Tag } from './cbor'

// How Plutus data writes the constructors of a type, in their order.
export const constr = (n: number, ...fields: Cbor[]) => new Tag(121 + n, fields)

export const fieldsOf = (v: Cbor | undefined, n: number, count: number): Cbor[] => {
  if (!(v instanceof Tag) || v.tag !== 121 + n || !Array.isArray(v.value) || v.value.length !== count) throw new Error('Unexpected contract data')
  return v.value
}
export const hexOf = (v: Cbor | undefined) => {
  if (!(v instanceof Uint8Array)) throw new Error('Unexpected contract data')
  return toHex(v)
}
