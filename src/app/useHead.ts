import { useCallback, useEffect, useRef, useState } from 'react'
import type { Head, PendingDeposit, Status } from '../core/api'
import type { Activity } from '../core/ledger'
import type { Utxo } from '../core/value'
import type { Wallet } from './wallets'

export interface Account {
  utxos: Utxo[]
  activity: Activity[]
  deposits: PendingDeposit[]
  /** Null while unknown, for example when the wallet is locked. */
  cardano: Utxo[] | null
}

const SAFETY_REFRESH = 20_000

/** Loads what the wallet owns, and reloads it whenever the head reports a change. */
export function useHead(head: Head, wallet: Wallet | null) {
  const [status, setStatus] = useState<Status | null>(null)
  const [account, setAccount] = useState<Account | null>(null)
  const [error, setError] = useState<string | null>(null)
  const latest = useRef(0)

  const refresh = useCallback(async () => {
    const run = ++latest.current
    try {
      const s = await head.status()
      if (run !== latest.current) return
      setStatus(s)
      if (wallet) {
        const [utxos, activity, deposits, cardano] = await Promise.all([
          s.ready ? head.utxos(wallet.addresses) : s.empty ? [] : null,
          head.activity(wallet.addresses),
          head.deposits(wallet.addresses),
          wallet.cardanoUtxos().catch(() => null),
        ])
        if (run !== latest.current) return
        setAccount((was) => ({ utxos: utxos ?? was?.utxos ?? [], activity, deposits, cardano }))
      }
      setError(null)
    } catch (e) {
      if (run === latest.current) setError((e as Error).message)
    }
  }, [head, wallet])

  useEffect(() => {
    setAccount(null)
    void refresh()
    const stop = head.onChange(() => void refresh(), wallet?.addresses)
    const timer = setInterval(() => void refresh(), SAFETY_REFRESH)
    return () => {
      latest.current++
      stop()
      clearInterval(timer)
    }
  }, [head, wallet, refresh])

  return { status, account, error, refresh }
}
