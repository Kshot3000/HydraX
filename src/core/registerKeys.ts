import { ed25519 } from '@noble/curves/ed25519.js'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { concat, fromHex, toHex } from './bytes'
import { encode } from './cbor'
import type { Account } from './keys'
import { type Network, addressFromBytes, networkId } from './network'
import type { Register } from './shops'
import { tillId } from './till'
import { decodeTx, hash224 } from './tx'

// One key opens a whole chain. Each register's key comes from it, so head office can set up a register again, but a
// register can't work out any other key. None of them can empty a drawer: that takes head office's wallet.
// Changing the labels would lock every register out.

const derive = (key: string, what: string, bytes: number) => toHex(hmac(sha256, fromHex(key), new TextEncoder().encode(`HydraX ${what}`)).slice(0, bytes))

export const registerKey = (chainKey: string, n: number) => derive(chainKey, `register ${n}`, 16)
export const hookSecret = (chainKey: string) => derive(chainKey, 'notifications', 32)

/** The register's own wallet, for refunds. It holds as little as a cash drawer's change. */
export function floatWallet(key: string, network: Network): Account {
  const secret = fromHex(derive(key, 'float', 32))
  const publicKey = ed25519.getPublicKey(secret)
  return {
    address: addressFromBytes(concat(Uint8Array.of(0x60 | networkId(network)), fromHex(hash224(publicKey)))),
    sign: (tx) => toHex(encode(new Map([[0n, [[publicKey, ed25519.sign(fromHex(decodeTx(tx).txId), secret)]]]]))),
  }
}

export function newRegister(chainKey: string, n: number, name: string, network: Network): Register {
  const key = registerKey(chainKey, n)
  return { id: tillId(key), n, name, float: floatWallet(key, network).address }
}
