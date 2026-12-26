import { useEffect, useRef } from 'react'
import { findAdaBack } from '../core/adaBack'
import type { Head } from '../core/api'
import { left } from '../core/payout'
import type { Rules } from '../core/payments'
import { addSignatures } from '../core/tx'
import { exclusive } from './exclusive'
import { savedPayout } from './saved'
import type { Account } from './useHead'
import type { Wallet } from './wallets'

const AT_ONCE = 20

/** Sends back the ada that came with payments, for wallets that can sign without asking. */
export function useAdaBack(head: Head, wallets: Wallet[], rules: Rules | null, account: Account | null) {
  const skip = useRef(new Set<string>())
  const latest = useRef({ wallets, rules })
  latest.current = { wallets, rules }
  useEffect(() => {
    const { wallets, rules } = latest.current
    if (!rules || !account) return
    const work = async (w: Wallet) => {
      // The transactions of an unfinished list are signed already, and count on this money.
      const list = savedPayout(w.address)
      if (list && left(list).length) return
      for (let i = 0; i < AT_ONCE; i++) {
        const tx = await findAdaBack(head, w.address, w.addresses, rules, skip.current)
        if (!tx || !(await head.pay(addSignatures(tx.hex, await w.sign(tx.hex))))) return
      }
    }
    // Nobody is waiting for this, so a failure can wait for the next change.
    for (const w of wallets) void exclusive(`spend-${w.address}`, () => work(w), false).catch(() => {})
  }, [head, account])
}
