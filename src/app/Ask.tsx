import { useMemo, useState } from 'react'
import { renderSVG } from 'uqr'
import type { Activity } from '../core/ledger'
import { RepeatChoice } from './Repeats'
import { formatAmount } from '../core/value'
import { MAX_REQUEST_NOTE, MAX_SHARES, MAX_SPLIT, type PaymentRequest, paidShares, payersOf, reminder, requestLink, shareOf, splitUp } from './paymentLink'
import { EditShares } from './Shares'
import { Copy, Face, Top } from './ui'

interface Props {
  request: PaymentRequest
  /** The whole bill, while it can still be split differently. */
  total: bigint | null
  change: (r: PaymentRequest) => void
  activity: Activity[]
  nameOf: (address: string) => string
  /** People already known by name. */
  names: string[]
  back: () => void
  /** Where the links lead. */
  base: string
  /** Whether the shop's till shows this bill too. */
  atTill: 'shown' | 'failed' | null
  /** Practice mode: open the request as someone else on this page. */
  tryAs: { name: string; open: () => void }[]
}

export function Ask({ request, total, change, activity, nameOf, names, back, base, atTill, tryAs }: Props) {
  const [editing, setEditing] = useState(false)
  const link = requestLink(request, base)
  const code = useMemo(() => renderSVG(link, { border: 2 }), [link])
  const payers = payersOf(request, activity)
  const paid = payers.length >= request.people
  const ways = request.split ?? 1
  const split = (n: number) => change({ ...request, amount: shareOf(total!, n), people: Math.max(n - 1, 1), split: n, shares: undefined, repeat: undefined })
  const open = total !== null && payers.length === 0

  const { shares } = request
  const by = shares && paidShares(request, activity)

  if (paid)
    return (
      <Done amount={shares ? request.amount : request.amount * BigInt(request.people)} title={`Paid by ${(shares ? shares.map((s) => s.name) : [...new Set(payers)].map(nameOf)).join(' and ')}`} detail={request.repeat ? `This was the first of ${request.repeat.times} payments. The next one is due in a ${request.repeat.every}.` : request.note} close={back} />
    )
  if (editing && open)
    return (
      <EditShares
        total={total}
        start={shares ?? Array.from({ length: Math.min(ways - 1, MAX_SHARES) }, () => ({ name: '', amount: request.amount }))}
        names={names}
        save={(s) => {
          change({ ...request, ...splitUp(s), split: s.length + 1 })
          setEditing(false)
        }}
        equal={() => {
          split(ways)
          setEditing(false)
        }}
        back={() => setEditing(false)}
      />
    )
  // Once the link is out, sending it again is a reminder.
  const text = open ? null : reminder(request, activity)
  return (
    <section className="sheet">
      <Top title={ways > 1 ? 'Split bill' : 'Request'} back={back} />
      <div className="ticket">
        <div className={shares ? 'qr small' : 'qr'} role="img" aria-label="QR code of the payment link" dangerouslySetInnerHTML={{ __html: code }} />
        <p className="figure">
          <strong>{formatAmount(request.amount)}</strong>
          USDCx{shares ? ' in all' : ways > 1 && ' each'}
          {request.note && !open && ` for ${request.note}`}
          {request.repeat && `, every ${request.repeat.every}, ${request.repeat.times} times`}
        </p>
        {atTill && <p className={atTill === 'failed' ? 'state bad' : 'on-till'}>{atTill === 'shown' ? 'On your till. Ask them to tap the sticker.' : 'Your till can’t be reached. Let them scan this code.'}</p>}
      </div>
      {shares && (
        <ul className="payers" aria-live="polite">
          {shares.map((s, i) => (
            <li key={i}>
              <Face name={s.name} address={s.name} />
              {s.name}
              <span className={by![i] ? 'state-paid' : undefined}>{by![i] ? 'Paid' : formatAmount(s.amount)}</span>
            </li>
          ))}
        </ul>
      )}
      {ways > 1 && !open && !shares && (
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
          {!shares && (
            <div className="stepper" role="group" aria-label="Split the bill">
              <button type="button" className="round" aria-label="Fewer people" disabled={ways <= 1} onClick={() => split(ways - 1)}>
                −
              </button>
              <output>{ways === 1 ? 'Split with friends' : `Split ${ways} ways, you included`}</output>
              <button type="button" className="round" aria-label="More people" disabled={ways >= MAX_SPLIT} onClick={() => split(ways + 1)}>
                +
              </button>
            </div>
          )}
          {ways > 1 && (
            <button type="button" className="quiet center" onClick={() => setEditing(true)}>
              {shares ? 'Change who pays what' : 'Not everyone pays the same?'}
            </button>
          )}
          {ways === 1 && <RepeatChoice plan={request.repeat ?? null} change={(repeat) => change({ ...request, repeat: repeat ?? undefined })} />}
          <input className="line" id="ask-note" aria-label="What it’s for" placeholder="What’s it for?" maxLength={MAX_REQUEST_NOTE} value={request.note} onChange={(e) => change({ ...request, note: e.target.value })} autoComplete="off" />
        </>
      )}
      <div className="foot stay">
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
          <button type="button" className="main" onClick={() => void navigator.share({ url: link, title: request.note || 'Payment request', ...(text && { text }) }).catch(() => {})}>
            {text ? 'Send a reminder' : 'Send the link'}
          </button>
        ) : (
          <Copy text={text ? `${text}\n${link}` : link} className="main">
            {text ? 'Copy a reminder' : 'Copy the link'}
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
