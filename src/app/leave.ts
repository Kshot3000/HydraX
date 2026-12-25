import type { Head } from '../core/api'
import { type UnsignedTx, addSignatures } from '../core/tx'
import type { Wallet } from './wallets'

/** Moves money from the head to Cardano, splitting it off first when needed. */
export async function leaveHead(head: Head, wallet: Wallet, { split, withdrawal }: { split: UnsignedTx | null; withdrawal: UnsignedTx }, progress: (label: string) => void, splitDone?: () => void) {
  if (split) {
    progress('Signature 1 of 2')
    const confirmed = await head.pay(addSignatures(split.hex, await wallet.sign(split.hex)))
    if (!confirmed) throw new Error('The head is slow to answer. Check your history before you try again.')
    splitDone?.()
  }
  progress(split ? 'Signature 2 of 2' : 'Waiting for your wallet')
  const signed = addSignatures(withdrawal.hex, await wallet.sign(withdrawal.hex))
  progress('Sending')
  await head.withdraw(signed)
}
