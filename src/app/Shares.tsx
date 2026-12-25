import { type FormEvent, useEffect, useState } from 'react'
import type { Head } from '../core/api'
import { formatAmount, parseAmount } from '../core/value'
import { MAX_SHARE_NAME, MAX_SHARES, type PaymentRequest, type Share, paidShares, shareRequest } from './paymentLink'
import { Face, Top } from './ui'

interface Row {
  name: string
  amount: string
}
const plain = (n: bigint) => formatAmount(n).replace(/,/g, '')
const read = (text: string) => {
  try {
    return parseAmount(text || '0')
  } catch {
    return null
  }
}

/** Gives each friend an amount of their own. What is left of the bill is for the person asking. */
export function EditShares({ total, start, names, save, equal, back }: { total: bigint; start: Share[]; names: string[]; save: (s: Share[]) => void; equal: () => void; back: () => void }) {
  const [rows, setRows] = useState<Row[]>(start.map((s) => ({ name: s.name, amount: plain(s.amount) })))
  const change = (i: number, next: Partial<Row>) => setRows(rows.map((r, k) => (k === i ? { ...r, ...next } : r)))
  const amounts = rows.map((r) => read(r.amount))
  const left = total - amounts.reduce<bigint>((n, a) => n + (a ?? 0n), 0n)
  const problem = amounts.includes(null) ? 'Enter amounts like 12.50' : left < 0n ? `That is ${formatAmount(-left)} more than the bill` : null
  const submit = (e: FormEvent) => {
    e.preventDefault()
    save(rows.map((r, i) => ({ name: r.name.trim() || `Friend ${i + 1}`, amount: amounts[i]! })))
  }
  return (
    <form className="sheet" onSubmit={submit}>
      <Top title={`Split ${formatAmount(total)}`} back={back} />
      <datalist id="share-names">
        {names.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
      <ul className="shares">
        {rows.map((r, i) => (
          <li key={i}>
            <span className="input">
              <input aria-label={`Friend ${i + 1}`} placeholder={`Friend ${i + 1}`} list="share-names" autoComplete="off" maxLength={MAX_SHARE_NAME} value={r.name} onChange={(e) => change(i, { name: e.target.value })} />
            </span>
            <span className="input">
              <input aria-label={`Amount for ${r.name || `friend ${i + 1}`}`} inputMode="decimal" autoComplete="off" value={r.amount} onChange={(e) => change(i, { amount: e.target.value.replace(',', '.') })} onFocus={(e) => e.target.select()} />
            </span>
            <button type="button" className="round" aria-label={`Remove ${r.name || `friend ${i + 1}`}`} disabled={rows.length === 1} onClick={() => setRows(rows.filter((_, k) => k !== i))}>
              −
            </button>
          </li>
        ))}
        <li>
          <b>You</b>
          <output>{formatAmount(left < 0n ? 0n : left)}</output>
        </li>
      </ul>
      <p className="links">
        <button type="button" className="quiet" disabled={rows.length >= MAX_SHARES} onClick={() => setRows([...rows, { name: '', amount: left > 0n ? plain(left) : '' }])}>
          Add a friend
        </button>
        <button type="button" className="quiet" onClick={equal}>
          Split equally
        </button>
      </p>
      <div className="foot">
        {problem && <p className="message bad">{problem}</p>}
        <button className="main" disabled={!!problem || amounts.some((a) => !a)}>
          Done
        </button>
      </div>
    </form>
  )
}

/** The link of an unequal split asks who you are, and then for your amount. */
export function PickShare({ head, request, asker, pick, back }: { head: Head; request: PaymentRequest; asker: string; pick: (r: PaymentRequest) => void; back: () => void }) {
  const [paid, setPaid] = useState<(string | null)[]>([])
  useEffect(() => {
    let on = true
    head.activity([request.to]).then(
      (a) => on && setPaid(paidShares(request, a)),
      () => {},
    )
    return () => {
      on = false
    }
  }, [head, request])
  return (
    <section className="sheet">
      <Top title={request.note || 'Split bill'} back={back} />
      <div>
        <h3>Which one are you?</h3>
        <p className="none">{asker} paid and split the bill.</p>
      </div>
      <ul className="pick">
        {request.shares!.map((s, i) => (
          <li key={i}>
            <button type="button" disabled={!!paid[i]} onClick={() => pick(shareRequest(request, i))}>
              <Face name={s.name} address={s.name} />
              <b>{s.name}</b>
              <span>{paid[i] ? 'Paid' : formatAmount(s.amount)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
