import { type FormEvent, useMemo, useState } from 'react'
import { renderSVG } from 'uqr'
import type { Activity } from '../core/ledger'
import { formatAmount, parseAmount } from '../core/value'
import { MAX_REQUEST_NOTE, MAX_SPLIT, type PaymentRequest, newRequest, paymentNote, requestLink, shareOf } from './paymentLink'
import { Copy, Field, type Say, shorten } from './ui'
import type { Wallet } from './wallets'

interface Props {
  wallet: Wallet
  activity: Activity[]
  say: Say
  request: PaymentRequest | null
  setRequest: (r: PaymentRequest | null) => void
  contacts: { name: string; address: string }[]
  /** Practice mode: hand the request to someone else on this page. */
  tryAs: { name: string; open: () => void }[]
}

export function Request({ wallet, activity, say, request, setRequest, contacts, tryAs }: Props) {
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [split, setSplit] = useState(1)
  const [sharing, setSharing] = useState(true)
  const link = request && requestLink(request, location.origin + location.pathname)
  const code = useMemo(() => (link ? renderSVG(link, { border: 2 }) : ''), [link])

  if (request && link) {
    const payers = activity.filter((a) => a.kind === 'payment' && a.amount >= request.amount && a.note === paymentNote(request)).map((a) => a.others[0] ?? '')
    const paid = payers.length >= request.people
    const nameOf = (address: string) => contacts.find((c) => c.address === address)?.name ?? shorten(address)
    const canShare = typeof navigator.share === 'function'
    return (
      <section className="ticket" aria-live="polite">
        <p>{request.note || (request.people > 1 ? 'Split bill' : 'Payment request')}</p>
        <strong>
          {formatAmount(request.amount)} <span>USDCx{request.people > 1 && ' each'}</span>
        </strong>
        {request.people > 1 && (
          <p>
            {payers.length} of {request.people} paid{payers.length > 0 && `: ${payers.map(nameOf).join(', ')}`}
          </p>
        )}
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
            <p className="chips">
              {canShare && (
                <button type="button" onClick={() => void navigator.share({ url: link, title: request.note || 'Payment request' }).catch(() => {})}>
                  Share link
                </button>
              )}
              <Copy text={link}>Copy payment link</Copy>
            </p>
          ))}
        {!paid && <small>{request.people > 1 ? 'Send everyone this same link. Payments tick off by themselves.' : 'Waiting for payment. This turns to “Paid” by itself.'}</small>}
        <button type="button" className="main" onClick={() => setRequest(null)}>
          New request
        </button>
      </section>
    )
  }

  const payers = split - (split > 1 && sharing ? 1 : 0)
  const share = (() => {
    try {
      return shareOf(parseAmount(amount), split)
    } catch {
      return null
    }
  })()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    try {
      setRequest(newRequest(wallet.address, shareOf(parseAmount(amount), split), note, payers))
      setAmount('')
      setNote('')
      setSplit(1)
      say(null)
    } catch (err) {
      say({ text: (err as Error).message, bad: true })
    }
  }
  return (
    <form onSubmit={submit}>
      <Field id="ask-amount" label={split > 1 ? 'Total bill' : 'Amount to collect'} inputMode="decimal" placeholder="0.00" suffix="USDCx" value={amount} onChange={(e) => setAmount(e.target.value)} required />
      <Field id="ask-note" label="What it’s for (optional)" placeholder="Table 4" maxLength={MAX_REQUEST_NOTE} value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="field">
        <label htmlFor="ask-split">Split the bill</label>
        <span className="input">
          <select id="ask-split" value={split} onChange={(e) => setSplit(Number(e.target.value))}>
            <option value={1}>No, one person pays</option>
            {Array.from({ length: MAX_SPLIT - 1 }, (_, i) => i + 2).map((n) => (
              <option key={n} value={n}>
                Between {n} people
              </option>
            ))}
          </select>
        </span>
        {split > 1 && (
          <label className="check">
            <input type="checkbox" checked={sharing} onChange={(e) => setSharing(e.target.checked)} /> I’m one of the {split}
          </label>
        )}
        {split > 1 && share !== null && (
          <small>
            {formatAmount(share)} each, from {payers} {payers === 1 ? 'person' : 'people'}
          </small>
        )}
      </div>
      <button className="main">{split > 1 ? 'Split it' : 'Create request'}</button>
      <small>You get a QR code and a link. Use it at a till, on an invoice, or in a group chat.</small>
    </form>
  )
}
