import { useCallback, useEffect, useRef, useState } from 'react'
import type { Head } from '../core/api'
import { left } from '../core/payout'
import type { Rules } from '../core/payments'
import { type Repeat, dueNow, payNext } from '../core/repeat'
import { addSignatures } from '../core/tx'
import { exclusive, spending } from './exclusive'
import { type Repeats, saveRepeats, savedPayout, savedRepeats } from './saved'
import type { Account } from './useHead'
import type { Wallet } from './wallets'

const RETRY = 60_000

/** Payments that repeat. A wallet that can sign without asking makes them by itself while the app is open. */
export function useRepeats(head: Head, wallets: Wallet[], rules: Rules | null, account: Account | null, practice: boolean) {
  const memory = useRef<Repeats>({})
  const load = useCallback(() => (practice ? memory.current : savedRepeats()), [practice])
  const [all, setAll] = useState(load)
  const [problems, setProblems] = useState<Record<string, string>>({})
  const [ahead, setAhead] = useState(0)
  const tried = useRef<Record<string, number>>({})
  const latest = useRef({ wallets, rules })
  latest.current = { wallets, rules }

  /** Always starts from what is kept, because another window may have changed it. */
  const change = useCallback(
    (address: string, edit: (list: Repeat[]) => Repeat[]) => {
      const was = load()
      const next = { ...was, [address]: edit(was[address] ?? []).filter((r) => r.done < r.times) }
      if (practice) memory.current = next
      else if (!saveRepeats(next)) throw new Error('This browser can’t keep repeat payments. Private windows often can’t.')
      setAll(next)
    },
    [load, practice],
  )

  /** Makes the next payment. Call it only while nothing else spends this wallet's money. */
  const now = useCallback(() => Date.now() + ahead, [ahead])
  const pay = useCallback(
    async (w: Wallet, ref: string) => {
      const repeat = load()[w.address]?.find((r) => r.ref === ref)
      // Another window may just have paid it.
      if (!repeat || !latest.current.rules || !dueNow(repeat, now())) return
      const { done } = await payNext(repeat, {
        head,
        address: w.address,
        addresses: w.addresses,
        rules: latest.current.rules,
        sign: async (tx) => addSignatures(tx.hex, await w.sign(tx.hex)),
        save: (r) => {
          // Stopped in the meantime, so nothing new may go out.
          if (!load()[w.address]?.some((x) => x.ref === ref)) throw new Error('This repeat payment was stopped')
          change(w.address, (list) => list.map((x) => (x.ref === ref ? r : x)))
        },
      })
      setProblems(({ [ref]: _, ...rest }) => rest)
      if (done > repeat.done) delete tried.current[ref]
      return done > repeat.done
    },
    [head, load, change, now],
  )

  useEffect(() => {
    if (!account) return
    // After missing several dates, the payer decides whether to make up for them.
    const ready = (w: Wallet) => (load()[w.address] ?? []).filter((r) => dueNow(r, now()) === 1 && Date.now() - (tried.current[r.ref] ?? 0) >= RETRY)
    const work = async (w: Wallet) => {
      // The transactions of an unfinished list are signed already, and count on this money.
      const list = savedPayout(w.address)
      if (list && left(list).length) return
      for (const r of ready(w)) {
        tried.current[r.ref] = Date.now()
        try {
          await pay(w, r.ref)
        } catch (e) {
          setProblems((p) => ({ ...p, [r.ref]: (e as Error).message }))
        }
      }
    }
    for (const w of latest.current.wallets) if ((w.phrase || practice) && ready(w).length) void exclusive(`spend-${w.address}`, () => work(w), false).catch(() => {})
  }, [account, load, pay, now, practice])

  return {
    all,
    problems,
    now,
    /** Practice mode: moves the clock, so nobody has to wait a month to see the next payment. */
    skipTo: (time: number) => setAhead(time - Date.now()),
    /** Starts a repeat and makes its first payment. Resolves with false while that isn't confirmed yet. */
    start: async (w: Wallet, r: Repeat): Promise<boolean> =>
      spending(w.address, async () => {
        if (load()[w.address]?.some((x) => x.ref === r.ref)) throw new Error('You already approved this one. It’s under Repeat payments.')
        change(w.address, (list) => [...list, r])
        tried.current[r.ref] = Date.now()
        try {
          return !!(await pay(w, r.ref))
        } catch (e) {
          // Nothing was signed, so nothing can have been sent.
          if (load()[w.address]?.find((x) => x.ref === r.ref)?.sending) return false
          change(w.address, (list) => list.filter((x) => x.ref !== r.ref))
          throw e
        }
      }),
    payNow: (w: Wallet, ref: string) => spending(w.address, () => pay(w, ref)),
    /** The payer has looked at the history and says this one wasn't paid. */
    payAgain: (w: Wallet, ref: string) =>
      spending(w.address, async () => {
        change(w.address, (list) => list.map((r) => (r.ref === ref ? { ...r, sending: undefined } : r)))
        return pay(w, ref)
      }),
    skip: (w: Wallet, ref: string) =>
      spending(w.address, async () => {
        change(w.address, (list) => list.map((r) => (r.ref === ref ? { ...r, done: r.done + 1, sending: undefined } : r)))
        setProblems(({ [ref]: _, ...rest }) => rest)
      }),
    stop: (w: Wallet, ref: string) => change(w.address, (list) => list.filter((r) => r.ref !== ref)),
  }
}
export type RepeatPayments = ReturnType<typeof useRepeats>
