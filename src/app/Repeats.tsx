import { useState } from 'react'
import { type Every, type Repeat, type RepeatPlan, UNSURE, dateOf, dueNow } from '../core/repeat'
import { formatAmount } from '../core/value'
import { Message, type Say, useAction } from './ui'
import type { RepeatPayments } from './useRepeats'
import type { Wallet } from './wallets'

const TIMES = [2, 3, 4, 6, 12, 24, 52]
export const day = (time: number) => new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })

/** What the payer agrees to, in full. */
export const promise = (amount: bigint, { every, times }: RepeatPlan) => `${formatAmount(amount)} now and then every ${every}. It stops after ${times} payments, ${formatAmount(amount * BigInt(times))} in all.`

export function RepeatChoice({ plan, change }: { plan: RepeatPlan | null; change: (p: RepeatPlan | null) => void }) {
  return (
    <div className="repeat">
      <select aria-label="Repeat" value={plan?.every ?? ''} onChange={(e) => change(e.target.value ? { every: e.target.value as Every, times: plan?.times ?? 12 } : null)}>
        <option value="">Just once</option>
        <option value="week">Every week</option>
        <option value="month">Every month</option>
      </select>
      {plan && (
        <select aria-label="How many payments" value={plan.times} onChange={(e) => change({ ...plan, times: Number(e.target.value) })}>
          {TIMES.map((n) => (
            <option key={n} value={n}>
              {n} payments
            </option>
          ))}
        </select>
      )}
    </div>
  )
}

/** Whether a repeat waits for its payer, and won't go on by itself. */
export function needsYou(r: Repeat, wallet: Wallet, practice: boolean, { now, problems }: RepeatPayments): boolean {
  const due = dueNow(r, now())
  return due > 1 || (due === 1 && (!!problems[r.ref] || !(wallet.phrase || practice)))
}

interface Props {
  repeats: RepeatPayments
  wallet: Wallet
  nameOf: (address: string) => string
  practice: boolean
  refresh: () => void
}

export function RepeatList({ repeats, wallet, nameOf, practice, refresh }: Props) {
  const [message, say] = useState<Parameters<Say>[0]>(null)
  const { busy, run } = useAction(say)
  const list = repeats.all[wallet.address] ?? []
  const act = (label: string, action: () => Promise<unknown>) =>
    run(label, async () => {
      try {
        if ((await action()) === false) return 'It isn’t confirmed yet. HydraX checks that before it pays anything else.'
      } finally {
        refresh()
      }
    })
  return (
    <div className="phone">
      <p className="ada">{wallet.phrase || practice ? 'Each one is paid when HydraX is open on its date, or the next time you open it.' : 'HydraX shows each one when it’s due, and your wallet asks you to sign.'} They are kept on this device only.</p>
      <ul className="repeats">
        {list.map((r) => {
          const due = dueNow(r, repeats.now())
          const problem = repeats.problems[r.ref]
          return (
            <li key={r.ref}>
              <b>
                {formatAmount(r.amount)} to {nameOf(r.to)}
              </b>
              <small>
                Every {r.every}
                {r.note && ` for ${r.note}`} · {r.done} of {r.times} done
              </small>
              <small className={due > 1 || problem ? 'late' : undefined}>
                {due > 1 ? `${due} payments are due since ${day(dateOf(r, r.done))}` : due ? `Due since ${day(dateOf(r, r.done))}` : `Next on ${day(dateOf(r, r.done))}`}
                {problem && `. ${problem}`}
              </small>
              <div className="links">
                {needsYou(r, wallet, practice, repeats) && (
                  <>
                    <button type="button" className="quiet" disabled={!!busy} onClick={() => void act('Paying', () => (problem === UNSURE ? repeats.payAgain : repeats.payNow)(wallet, r.ref))}>
                      Pay {due > 1 ? 'one' : ''} now
                    </button>
                    <button type="button" className="quiet" disabled={!!busy} onClick={() => void act('Skipping', () => repeats.skip(wallet, r.ref))}>
                      Skip {due > 1 ? 'one' : 'it'}
                    </button>
                  </>
                )}
                {practice && !due && (
                  <button type="button" className="quiet" onClick={() => repeats.skipTo(dateOf(r, r.done))}>
                    Jump to that day
                  </button>
                )}
                <button type="button" className="quiet" disabled={!!busy} onClick={() => repeats.stop(wallet, r.ref)}>
                  Stop
                </button>
              </div>
            </li>
          )
        })}
      </ul>
      <Message message={busy ? { text: busy } : message} />
    </div>
  )
}
