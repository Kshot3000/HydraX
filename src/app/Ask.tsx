import { useMemo } from 'react'
import { renderSVG } from 'uqr'
import type { Activity } from '../core/ledger'
import { formatAmount } from '../core/value'
import { MAX_REQUEST_NOTE, MAX_SPLIT, type PaymentRequest, paymentNote, requestLink, shareOf } from './paymentLink'
import { Copy, Face, Top } from './ui'

/** Who has paid a request, found by the reference that comes back in the payment's note. */
export const payersOf = (r: PaymentRequest, activity: Activity[]) => activity.filter((a) => a.kind === 'payment' && a.amount >= r.amount && a.note?.endsWith(`#${r.ref}`)).map((a) => a.others[0] ?? '')

interface Props {
  request: PaymentRequest
  /** The whole bill, while it can still be split differently. */
  total: bigint | null
  change: (r: PaymentRequest) => void
  activity: Activity[]
  nameOf: (address: string) => string
  back: () => void
  /** Where the links lead. */
  base: string
  /** Whether the shop's till shows this bill too. */
  atTill: 'shown' | 'failed' | null
  /** Practice mode: open the request as someone else on this page. */
  tryAs: { name: string; open: () => void }[]
}

export function Ask({ request, total, change, activity, nameOf, back, base, atTill, tryAs }: Props) {
  const link = requestLink(request, base)
  const code = useMemo(() => renderSVG(link, { border: 2 }), [link])
  const payers = payersOf(request, activity)
  const paid = payers.length >= request.people
  const ways = request.split ?? 1
  const split = (n: number) => change({ ...request, amount: shareOf(total!, n), people: Math.max(n - 1, 1), split: n })
  const open = total !== null && payers.length === 0

  if (paid)
    return (
      <Done amount={request.amount * BigInt(request.people)} title={`Paid by ${[...new Set(payers)].map(nameOf).join(' and ')}`} detail={request.note} close={back} />
    )
  return (
    <section className="sheet">
      <Top title={ways > 1 ? 'Split bill' : 'Request'} back={back} />
      <div className="ticket">
        <div className="qr" role="img" aria-label="QR code of the payment link" dangerouslySetInnerHTML={{ __html: code }} />
        <p className="figure">
          <strong>{formatAmount(request.amount)}</strong>
          USDCx{ways > 1 && ' each'}
          {request.note && !open && ` for ${request.note}`}
        </p>
        {atTill && <p className={atTill === 'failed' ? 'state bad' : 'on-till'}>{atTill === 'shown' ? 'On your till. Ask them to tap the sticker.' : 'Your till can’t be reached. Let them scan this code.'}</p>}
      </div>
      {ways > 1 && !open && (
        <ul className="payers" aria-live="polite">
          {payers.map((a, i) => (
            <li key={i}>
              <Face name={nameOf(a)} address={a} />
              {nameOf(a)} paid
            </li>
          ))}
          <li>
            <span className="face waiting" aria-hidden="true">
              {request.people - payers.length}
            </span>
            still to pay
          </li>
        </ul>
      )}
      {open && (
        <>
          <div className="stepper" role="group" aria-label="Split the bill">
            <button type="button" className="round" aria-label="Fewer people" disabled={ways <= 1} onClick={() => split(ways - 1)}>
              −
            </button>
            <output>{ways === 1 ? 'Split with friends' : `Split ${ways} ways, you included`}</output>
            <button type="button" className="round" aria-label="More people" disabled={ways >= MAX_SPLIT} onClick={() => split(ways + 1)}>
              +
            </button>
          </div>
          <input className="line" id="ask-note" aria-label="What it’s for" placeholder="What’s it for?" maxLength={MAX_REQUEST_NOTE} value={request.note} onChange={(e) => change({ ...request, note: e.target.value })} autoComplete="off" />
        </>
      )}
      <div className="foot">
        {tryAs.length > 0 && (
          <p className="chips">
            {tryAs.map((t) => (
              <button type="button" key={t.name} onClick={t.open}>
                Pay it as {t.name}
              </button>
            ))}
          </p>
        )}
        {typeof navigator.share === 'function' && !tryAs.length ? (
          <button type="button" className="main" onClick={() => void navigator.share({ url: link, title: request.note || 'Payment request' }).catch(() => {})}>
            Send the link
          </button>
        ) : (
          <Copy text={link} className="main">
            Copy the link
          </Copy>
        )}
      </div>
    </section>
  )
}

export function Done({ amount, title, detail, close, children }: { amount: bigint; title: string; detail?: string; close: () => void; children?: React.ReactNode }) {
  return (
    <section className="done" role="status">
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle cx="60" cy="60" r="56" />
        <path d="M34 62l18 18 36-40" />
      </svg>
      <strong>{formatAmount(amount)}</strong>
      <h2>{title}</h2>
      {detail && <p>{detail}</p>}
      {children}
      <button type="button" className="main" onClick={close} autoFocus>
        Done
      </button>
    </section>
  )
}
