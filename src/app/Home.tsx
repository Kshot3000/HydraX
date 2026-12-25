import type { ReactNode } from 'react'
import { formatAmount, parseAmount } from '../core/value'

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'back']
const VALID = /^\d{0,7}(\.\d{0,6})?$/

export function readAmount(text: string): bigint {
  try {
    return parseAmount(text)
  } catch {
    return 0n
  }
}

interface Props {
  amount: string
  setAmount: (text: string) => void
  held: bigint | null
  ready: boolean
  pay: () => void
  ask: () => void
  split: () => void
  add: () => void
  /** Only paying makes sense, because it's already clear who gets it. */
  payOnly?: boolean
  children?: ReactNode
}

/** The first screen: how much, then pay or request. */
export function Home({ amount, setAmount, held, ready, pay, ask, split, add, payOnly, children }: Props) {
  const change = (next: string) => {
    const text = next.replace(',', '.').replace(/^0+(?=\d)/, '').replace(/^\./, '0.')
    if (VALID.test(text)) setAmount(text)
  }
  const n = readAmount(amount)
  const short = held !== null && n > held
  return (
    <form
      className="home"
      onSubmit={(e) => {
        e.preventDefault()
        if (n > 0n && !short && ready) pay()
      }}
    >
      {children}
      <div className="amount" style={{ '--digits': Math.max(amount.length, 3) } as React.CSSProperties}>
        <label htmlFor="amount">Amount in USDCx</label>
        {/* The page has its own keys, so a phone needn't open its keyboard. */}
        <input id="amount" inputMode="none" autoComplete="off" placeholder="0" value={amount} onChange={(e) => change(e.target.value)} autoFocus />
        {short ? (
          <p className="short">
            You have {formatAmount(held)}.{' '}
            <button type="button" className="quiet" onClick={add}>
              Add money
            </button>
          </p>
        ) : (
          <p>USDCx</p>
        )}
      </div>
      <div className="keys">
        {KEYS.map((k) => (
          <button type="button" key={k} aria-label={k === 'back' ? 'Delete' : k === '.' ? 'Decimal point' : k} onClick={() => change(k === 'back' ? amount.slice(0, -1) : amount + k)}>
            {k === 'back' ? (
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M9 5h11v14H9l-6-7zM12 9.5l5 5M17 9.5l-5 5" />
              </svg>
            ) : (
              k
            )}
          </button>
        ))}
      </div>
      <div className={payOnly ? 'ways only' : 'ways'}>
        {!payOnly && (
          <>
            <button type="button" className="main plain" disabled={n <= 0n} onClick={split}>
              Split
            </button>
            <button type="button" className="main plain" disabled={n <= 0n} onClick={ask}>
              Request
            </button>
          </>
        )}
        <button className="main" disabled={n <= 0n || short || !ready}>
          Pay
        </button>
      </div>
    </form>
  )
}
