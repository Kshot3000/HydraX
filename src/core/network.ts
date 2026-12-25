import { bech32 } from '@scure/base'
import { fromHex, toHex } from './bytes'

export type Network = 'mainnet' | 'preprod'

const ASSET_NAME = '5553444378' // "USDCx"

/** Published by Circle: https://developers.circle.com/xreserve/references/supported-blockchains-and-domains */
export const USDCX: Record<Network, string> = {
  mainnet: '1f3aec8bfe7ea4fe14c5f121e2a92e301afe414147860d557cac7e34' + ASSET_NAME,
  preprod: '31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf66' + ASSET_NAME,
}

export const networkId = (n: Network) => (n === 'mainnet' ? 1 : 0)

export interface Address {
  bytes: Uint8Array
  networkId: number
  /** Hash of the key that spends from this address, or null for a script. */
  paymentKeyHash: string | null
}

export function parseAddress(text: string): Address {
  let bytes: Uint8Array
  try {
    const { prefix, words } = bech32.decode(text.trim() as `${string}1${string}`, 200)
    bytes = Uint8Array.from(bech32.fromWords(words))
    if (prefix !== (bytes[0]! & 15 ? 'addr' : 'addr_test')) throw new Error()
  } catch {
    throw new Error('That is not a valid Cardano address')
  }
  const type = bytes[0]! >> 4
  // Base (0-3) and enterprise (6-7) addresses. Pointer and reward addresses can't be used here.
  if (!((type <= 3 && bytes.length === 57) || ((type === 6 || type === 7) && bytes.length === 29)))
    throw new Error('That type of Cardano address is not supported')
  return { bytes, networkId: bytes[0]! & 15, paymentKeyHash: type & 1 ? null : toHex(bytes.slice(1, 29)) }
}

/** Checks an address someone typed, so that money can't go to the wrong network. */
export function checkAddress(text: string, network: Network): string {
  const a = parseAddress(text)
  if (a.networkId !== networkId(network))
    throw new Error(network === 'mainnet' ? 'That is a test network address' : 'That is a mainnet address, and this is a test network')
  return text.trim()
}

export function addressFromBytes(bytes: Uint8Array): string {
  return bech32.encode(bytes[0]! & 15 ? 'addr' : 'addr_test', bech32.toWords(bytes), 200)
}
export const addressFromHex = (hex: string) => addressFromBytes(fromHex(hex))
