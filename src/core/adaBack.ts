import type { Head } from './api'
import { parseAddress } from './network'
import type { Rules } from './payments'
import { type UnsignedTx, buildTx, decodeTx, minLovelace } from './tx'
import { type TxOut, type Utxo, addValues, amountOf, hasNegative, isZero, subtract } from './value'

/** The note on ada that is sent back. */
export const ADA_BACK = 'Ada back'
/** Enough to go on paying: about 1.2 ada travels with a payment, and as much stays with the change. */
export const KEEP = 3_000_000n

const keyOf = (address: string) => {
  try {
    return parseAddress(address).paymentKeyHash
  } catch {
    return null
  }
}

/**
 * Who paid an output, proven by the payment itself and not by what a server says. The transaction must hash to the
 * output's own id, and its body names the keys that had to sign it, which nobody can change afterwards.
 */
export function payerOf(txHex: string, u: Utxo, mine: string[]): string | null {
  const tx = decodeTx(txHex)
  const [id, index] = u.ref.split('#')
  const out = tx.outputs[Number(index)]
  if (tx.txId !== id || !out || out.address !== u.address || !isZero(subtract(out.value, u.value))) return null
  // In a trade, the ada is part of the price.
  if (tx.runs.length) return null
  const own = new Set(mine.map(keyOf))
  if (!tx.signers.length || tx.signers.some((s) => own.has(s))) return null
  return tx.outputs.find((o) => tx.signers.includes(keyOf(o.address) ?? ''))?.address ?? null
}

/**
 * Cardano makes ada travel with every payment. This sends it back to whoever paid, once the receiver has enough to
 * do without. It spends the very output that the payment made, so the same ada can never go back twice.
 */
export async function findAdaBack(head: Head, address: string, addresses: string[], rules: Rules, skip: Set<string>): Promise<UnsignedTx | null> {
  const held = (await head.utxos(addresses)).filter((u) => !u.special)
  const ada = held.reduce((n, u) => n + amountOf(u.value, 'lovelace'), 0n)
  for (const u of held) {
    if (skip.has(u.ref) || amountOf(u.value, rules.token) <= 0n || Object.keys(u.value).length !== 2) continue
    const came = amountOf(u.value, 'lovelace')
    const least = minLovelace(u, rules.coinsPerByte)
    const amount = came < least ? came : least
    if (ada - amount < KEEP) continue
    const txHex = await head.transaction(u.ref.split('#')[0]!)
    const payer = txHex && payerOf(txHex, u, addresses)
    const back: TxOut = { address: payer || '', value: { lovelace: amount } }
    if (!payer || amount < minLovelace(back, rules.coinsPerByte)) {
      skip.add(u.ref)
      continue
    }
    const inputs = [u]
    const others = held.filter((x) => x !== u).sort((a, b) => (amountOf(b.value, 'lovelace') > amountOf(a.value, 'lovelace') ? 1 : -1))
    for (;;) {
      const rest = { address, value: subtract(addValues(...inputs.map((x) => x.value)), back.value) }
      if (!hasNegative(rest.value) && amountOf(rest.value, 'lovelace') >= minLovelace(rest, rules.coinsPerByte)) return buildTx(inputs, [back, rest], ADA_BACK)
      const next = others.shift()
      if (!next) break
      inputs.push(next)
    }
  }
  return null
}
