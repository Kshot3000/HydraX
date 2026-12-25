import type { Head } from '../core/api'
import { buildWithdrawal } from '../core/payments'
import { type UnsignedTx, addSignatures } from '../core/tx'
import type { Utxo } from '../core/value'
import type { Wallet } from './wallets'

/** Moves one output from the head to an address on Cardano, splitting it off first when needed. */
export async function leaveHead(head: Head, wallet: Wallet, { split, output }: { split: UnsignedTx | null; output: Utxo }, toAddress: string, progress: (label: string) => void) {
  if (split) {
    progress('Signature 1 of 2')
    const confirmed = await head.pay(addSignatures(split.hex, await wallet.sign(split.hex)))
    if (!confirmed) throw new Error('The head is slow to answer. Nothing was sent, so try again in a minute.')
  }
  progress(split ? 'Signature 2 of 2' : 'Waiting for your wallet')
  const tx = buildWithdrawal(output, toAddress)
  const signed = addSignatures(tx.hex, await wallet.sign(tx.hex))
  progress('Sending')
  await head.withdraw(signed)
}
