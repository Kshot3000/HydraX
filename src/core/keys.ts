import { ed25519 } from '@noble/curves/ed25519.js'
import { hmac } from '@noble/hashes/hmac.js'
import { pbkdf2 } from '@noble/hashes/pbkdf2.js'
import { sha512 } from '@noble/hashes/sha2.js'
import { entropyToMnemonic, mnemonicToEntropy } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english.js'
import { concat, fromHex, toHex } from './bytes'
import { encode } from './cbor'
import { type Network, addressFromBytes, networkId } from './network'
import { decodeTx, hash224 } from './tx'

// The same key derivation as other Cardano wallets (CIP-3 Icarus and CIP-1852), so a recovery phrase works there too.

const HARD = 0x8000_0000
const ORDER = ed25519.Point.Fn.ORDER

interface Key {
  left: Uint8Array
  right: Uint8Array
  chain: Uint8Array
}

const toInt = (b: Uint8Array) => BigInt('0x' + toHex(b.slice().reverse()))
const toBytes = (n: bigint) => fromHex(BigInt.asUintN(256, n).toString(16).padStart(64, '0')).reverse()
const publicKey = (k: Key) => ed25519.Point.BASE.multiply(toInt(k.left) % ORDER).toBytes()

function master(entropy: Uint8Array): Key {
  const k = pbkdf2(sha512, new Uint8Array(), entropy, { c: 4096, dkLen: 96 })
  k[0]! &= 0b1111_1000
  k[31]! = (k[31]! & 0b0001_1111) | 0b0100_0000
  return { left: k.slice(0, 32), right: k.slice(32, 64), chain: k.slice(64) }
}

function child(k: Key, index: number): Key {
  const hard = index >= HARD
  const at = new Uint8Array(4)
  new DataView(at.buffer).setUint32(0, index, true)
  const from = hard ? concat(k.left, k.right) : publicKey(k)
  const mix = (tag: number) => hmac(sha512, k.chain, concat(Uint8Array.of(tag), from, at))
  const z = mix(hard ? 0 : 2)
  return {
    left: toBytes(toInt(z.slice(0, 28)) * 8n + toInt(k.left)),
    right: toBytes(toInt(z.slice(32)) + toInt(k.right)),
    chain: mix(hard ? 1 : 3).slice(32),
  }
}

function sign(k: Key, message: Uint8Array): Uint8Array {
  const a = publicKey(k)
  const r = toInt(sha512(concat(k.right, message))) % ORDER
  const point = ed25519.Point.BASE.multiply(r).toBytes()
  const h = toInt(sha512(concat(point, a, message))) % ORDER
  return concat(point, toBytes((r + h * toInt(k.left)) % ORDER))
}

export interface Account {
  address: string
  /** Returns a CIP-30 witness set. */
  sign(txHex: string): string
}

/** The first address of the first account, which is also the first one other wallets show. */
export function accountFrom(entropy: Uint8Array, network: Network): Account {
  const account = [1852 + HARD, 1815 + HARD, HARD].reduce(child, master(entropy))
  const pay = child(child(account, 0), 0)
  const stake = child(child(account, 2), 0)
  const mine = publicKey(pay)
  return {
    address: addressFromBytes(concat(Uint8Array.of(networkId(network)), fromHex(hash224(mine)), fromHex(hash224(publicKey(stake))))),
    sign: (tx) => toHex(encode(new Map([[0n, [[mine, sign(pay, fromHex(decodeTx(tx).txId))]]]]))),
  }
}

export const phraseFrom = (entropy: Uint8Array) => entropyToMnemonic(entropy, wordlist)

export function entropyFrom(phrase: string): Uint8Array {
  const words = phrase.toLowerCase().match(/[a-z]+/g) ?? []
  const wrong = words.find((w) => !wordlist.includes(w))
  if (wrong) throw new Error(`“${wrong}” isn’t a recovery phrase word. Check its spelling.`)
  if (![12, 15, 18, 21, 24].includes(words.length)) throw new Error(`A recovery phrase has 12, 15 or 24 words. This has ${words.length}.`)
  try {
    return mnemonicToEntropy(words.join(' '), wordlist)
  } catch {
    throw new Error('Those words don’t fit together. Check their order.')
  }
}
