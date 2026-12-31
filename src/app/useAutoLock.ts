import { useEffect, useRef } from 'react'
import type { Wallet } from './wallets'

const LOCK_AFTER = 5 * 60_000

/** A phone wallet left in the background locks itself. */
export function useAutoLock(wallet: Wallet | null, lock: () => void) {
  const latest = useRef(lock)
  latest.current = lock
  useEffect(() => {
    if (!wallet?.phrase) return
    let left = Date.now()
    const check = () => {
      if (document.hidden) left = Date.now()
      else if (Date.now() - left > LOCK_AFTER) latest.current()
    }
    document.addEventListener('visibilitychange', check)
    return () => document.removeEventListener('visibilitychange', check)
  }, [wallet])
}
