import { type FormEvent, useMemo, useState } from 'react'
import { renderSVG } from 'uqr'
import type { Activity } from '../core/ledger'
import { formatAmount, parseAmount } from '../core/value'
import { MAX_REQUEST_NOTE, type PaymentRequest, newRequest, paymentNote, requestLink } from './paymentLink'
import { Copy, Field, type Say } from './ui'
import type { Wallet } from './wallets'

interface Props {
  wallet: Wallet
  activity: Activity[]
  say: Say
  request: PaymentRequest | null
  setRequest: (r: PaymentRequest | null) => void
  /** Practice mode: hand the request to someone else on this page. */
  tryAs: { name: string; open: () => void }[]
}

export function Request({ wallet, activity, say, request, setRequest, tryAs }: Props) {
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const link = request && requestLink(request, location.origin + location.pathname)
  const code = useMemo(() => (link ? renderSVG(link, { border: 2 }) : ''), [link])

  if (request && link) {
    const paid = activity.some((a) => a.kind === 'payment' && a.amount >= request.amount && a.note === paymentNote(request))
    return (
      <section className="ticket" aria-live="polite">
        <p>{request.note || 'Payment request'}</p>
        <strong>
          {formatAmount(request.amount)} <span>USDCx</span>
        </strong>
        {paid ? <p className="paid">Paid</p> : <div className="qr" role="img" aria-label="QR code of the payment link" dangerouslySetInnerHTML={{ __html: code }} />}
        {!paid &&
          (tryAs.length ? (
            <p className="chips">
              {tryAs.map((t) => (
                <button type="button" key={t.name} onClick={t.open}>
                  Pay it as {t.name}
                </button>
              ))}
            </p>
          ) : (
            <Copy text={link}>Copy payment link</Copy>
          ))}
        {!paid && <small>Waiting for payment. This turns to “Paid” by itself.</small>}
        <button type="button" className="main" onClick={() => setRequest(null)}>
          New request
        </button>
      </section>
    )
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    try {
      setRequest(newRequest(wallet.address, parseAmount(amount), note))
      setAmount('')
      setNote('')
      say(null)
    } catch (err) {
      say({ text: (err as Error).message, bad: true })
    }
  }
  return (
    <form onSubmit={submit}>
      <Field id="ask-amount" label="Amount to collect" inputMode="decimal" placeholder="0.00" suffix="USDCx" value={amount} onChange={(e) => setAmount(e.target.value)} required />
      <Field id="ask-note" label="What it’s for (optional)" placeholder="Table 4" maxLength={MAX_REQUEST_NOTE} value={note} onChange={(e) => setNote(e.target.value)} />
      <button className="main">Create request</button>
      <small>You get a QR code and a link. Use it at a till, on an invoice, or to split a bill.</small>
    </form>
  )
}
