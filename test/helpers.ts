import { ed25519 } from '@noble/curves/ed25519.js'
import { concat, fromHex, toHex } from '../src/core/bytes'
import { encode } from '../src/core/cbor'
import { USDCX, addressFromBytes } from '../src/core/network'
import { addSignatures, decodeTx, hash224 } from '../src/core/tx'
import type { Utxo, Value } from '../src/core/value'

export const token = USDCX.preprod
export const rules = { token, coinsPerByte: 4310n }

export function person(seed: number) {
  const key = new Uint8Array(32).fill(seed)
  const publicKey = ed25519.getPublicKey(key)
  const address = addressFromBytes(concat(Uint8Array.of(0x60), fromHex(hash224(publicKey))))
  const sign = (tx: string) => addSignatures(tx, toHex(encode(new Map([[0n, [[publicKey, ed25519.sign(fromHex(decodeTx(tx).txId), key)]]]]))))
  return { address, sign }
}

let n = 0
export const utxo = (address: string, value: Value): Utxo => ({ ref: `${(++n).toString(16).padStart(64, '0')}#0`, address, value })
