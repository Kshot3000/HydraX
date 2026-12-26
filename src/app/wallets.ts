import { ed25519 } from '@noble/curves/ed25519.js'
import { concat, fromHex, toHex } from '../core/bytes'
import { encode } from '../core/cbor'
import { type Network, USDCX, addressFromBytes, addressFromHex, networkId, parseAddress } from '../core/network'
import type { PracticeHead } from '../core/practiceHead'
import { buildOffer } from '../core/trade'
import { addSignatures, decodeTx, decodeWalletUtxo, hash224 } from '../core/tx'
import type { Utxo } from '../core/value'

export interface Wallet {
  name: string
  /** Where this wallet receives. */
  address: string
  /** Every address whose money counts as this wallet's. */
  addresses: string[]
  /** Returns a CIP-30 witness set. */
  sign(txHex: string): Promise<string>
  /** What the wallet holds on Cardano itself, outside the head. */
  cardanoUtxos(): Promise<Utxo[]>
  /** The recovery phrase. Only the wallet on this phone has one to show. */
  phrase?(): Promise<string>
}

interface Cip30Api {
  getNetworkId(): Promise<number>
  getUsedAddresses(): Promise<string[]>
  getUnusedAddresses(): Promise<string[]>
  getChangeAddress(): Promise<string>
  getUtxos(): Promise<string[] | null | undefined>
  signTx(tx: string, partialSign: boolean): Promise<string>
}
export interface WalletOption {
  id: string
  name: string
  icon: string
  enable(): Promise<Cip30Api>
}

export function installedWallets(): WalletOption[] {
  const found = (window as { cardano?: Record<string, Partial<WalletOption>> }).cardano ?? {}
  return Object.entries(found)
    .filter(([, w]) => typeof w?.enable === 'function' && typeof w.name === 'string')
    .map(([id, w]) => ({ id, name: w.name!, icon: typeof w.icon === 'string' && w.icon.startsWith('data:image/') ? w.icon : '', enable: () => w.enable!() }))
}

/** Wallets report problems as plain objects, so turn them into something readable. */
async function ask<T>(request: Promise<T>): Promise<T> {
  try {
    return await request
  } catch (e) {
    const { code, info, message } = (e ?? {}) as { code?: number; info?: string; message?: string }
    if (code === 2 || code === -3 || /declin|reject|cancel/i.test(info ?? message ?? '')) throw new Error('You cancelled this in your wallet')
    throw new Error(`Your wallet reported a problem: ${info ?? message ?? 'unknown error'}`)
  }
}

export async function connectWallet(option: WalletOption, network: Network): Promise<Wallet> {
  const api = await ask(option.enable())
  if ((await ask(api.getNetworkId())) !== networkId(network))
    throw new Error(`Switch your wallet to ${network === 'mainnet' ? 'Cardano mainnet' : 'the preprod test network'} and connect again`)
  const [used, unused, change] = await Promise.all([ask(api.getUsedAddresses()), ask(api.getUnusedAddresses()), ask(api.getChangeAddress())])
  const usable = [...new Set([...used, change, ...unused])].map(addressFromHex).filter((a) => {
    try {
      return parseAddress(a).paymentKeyHash !== null
    } catch {
      return false
    }
  })
  if (!usable.length) throw new Error('This wallet has no address that can be used here')
  return {
    name: option.name,
    address: usable[0]!,
    addresses: usable.slice(0, 50),
    sign: (tx) => ask(api.signTx(tx, true)),
    cardanoUtxos: async () => ((await ask(api.getUtxos())) ?? []).map(decodeWalletUtxo),
  }
}

/** A throwaway wallet for practice mode. Its key lives only as long as the page. */
export function practiceWallet(name: string, head: PracticeHead): Wallet {
  const key = ed25519.utils.randomSecretKey()
  const publicKey = ed25519.getPublicKey(key)
  const address = addressFromBytes(concat(Uint8Array.of(0x60), fromHex(hash224(publicKey))))
  return {
    name,
    address,
    addresses: [address],
    sign: async (tx) => toHex(encode(new Map([[0n, [[publicKey, ed25519.sign(fromHex(decodeTx(tx).txId), key)]]]]))),
    cardanoUtxos: async () => head.cardanoUtxos([address]),
  }
}

/** Something to trade with in practice mode. */
export async function practiceOffers(cafe: Wallet, head: PracticeHead) {
  const rules = { token: USDCX.preprod, coinsPerByte: (await head.status()).coinsPerByte }
  for (const [give, usdcx, ada] of [['ada', 4_000_000n, 10_000_000n], ['ada', 1_000_000n, 2_400_000n], ['usdcx', 2_000_000n, 5_200_000n]] as const) {
    const tx = buildOffer(await head.utxos(cafe.addresses), give, usdcx, ada, cafe.address, 'preprod', rules)
    await head.pay(addSignatures(tx.hex, await cafe.sign(tx.hex)))
  }
}

export function practicePeople(head: PracticeHead): Wallet[] {
  const [you, maya, cafe] = ['You', 'Maya', 'Corner Café'].map((n) => practiceWallet(n, head))
  const token = USDCX.preprod
  head.give(you!.address, 'head', { lovelace: 12_000_000n, [token]: 240_000_000n })
  head.give(you!.address, 'cardano', { lovelace: 60_000_000n, [token]: 500_000_000n })
  head.give(maya!.address, 'head', { lovelace: 9_000_000n, [token]: 85_500_000n })
  head.give(maya!.address, 'cardano', { lovelace: 30_000_000n, [token]: 40_000_000n })
  head.give(cafe!.address, 'head', { lovelace: 40_000_000n, [token]: 1_310_250_000n })
  return [you!, maya!, cafe!]
}
