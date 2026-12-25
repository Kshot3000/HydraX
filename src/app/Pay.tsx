import { type FormEvent, useEffect, useState } from 'react'
import type { Head, Status } from '../core/api'
import { type Network, USDCX, checkAddress } from '../core/network'
import { type Payment, balance, buildPayment, buildSend } from '../core/payments'
import { MAX_NOTE_BYTES, addSignatures } from '../core/tx'
import { type Utxo, amountOf, formatAmount, parseAmount } from '../core/value'
import { type PaymentRequest, paymentNote } from './paymentLink'
import { leaveHead } from './leave'
import { Field, type Say, shorten, useAction } from './ui'
import type { Wallet } from './wallets'

interface Props {
  head: Head
  status: Status
  wallet: Wallet
  utxos: Utxo[]
  request: PaymentRequest | null
  clearRequest: () => void
  contacts: { name: string; address: string }[]
  say: Say
  done: () => void
}

interface Row {
  key: number
  to: string
  amount: string
}
let nextKey = 0
const emptyRow = (): Row => ({ key: nextKey++, to: '', amount: '' })
const MAX_PEOPLE = 20

export const rulesFor = (s: Status) => ({ token: USDCX[s.network as Network], coinsPerByte: s.coinsPerByte })

export function Pay({ head, status, wallet, utxos, request, clearRequest, contacts, say, done }: Props) {
  const [rows, setRows] = useState<Row[]>([emptyRow()])
  const [note, setNote] = useState('')
  const [known, setKnown] = useState<Record<string, boolean>>({})
  const [chosen, setChosen] = useState<{ to: string; cardano: boolean } | null>(null)
  const { busy, run } = useAction(say)
  const rules = rulesFor(status)
  const nameOf = (address: string) => contacts.find((c) => c.address === address)?.name ?? shorten(address)

  // Someone who has never used this head wouldn't see money sent to them there.
  const valid = (text: string) => {
    try {
      return checkAddress(text, status.network)
    } catch {
      return null
    }
  }
  const recipients = request ? [] : rows.flatMap((r) => valid(r.to) ?? [])
  const wanted = recipients.join()
  useEffect(() => {
    for (const a of recipients) {
      if (a in known) continue
      Promise.all([head.utxos([a]), head.activity([a])]).then(
        ([held, past]) => setKnown((k) => ({ ...k, [a]: held.length + past.length > 0 })),
        () => {},
      )
    }
  }, [head, wanted])
  const only = rows.length === 1 ? recipients[0] : undefined
  const toCardano = !!only && (chosen?.to === only ? chosen.cardano : known[only] === false)

  const payments = (): Payment[] =>
    request ? [{ address: request.to, amount: request.amount }] : rows.map((r) => ({ address: checkAddress(r.to, status.network), amount: parseAmount(r.amount) }))
  const build = () => buildPayment(utxos, payments(), wallet.address, rules, request ? paymentNote(request) : note.trim() || undefined)

  const send = () => buildSend(utxos, payments()[0]!, wallet.address, rules)

  // While the form is incomplete this simply shows nothing.
  const ada = (() => {
    try {
      if (toCardano) return amountOf(send().output.value, 'lovelace')
      const n = payments().length
      return build().outputs.slice(0, n).reduce((sum, o) => sum + amountOf(o.value, 'lovelace'), 0n)
    } catch {
      return null
    }
  })()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void run('Checking', async (progress) => {
      const list = payments()
      if (toCardano) {
        const [p] = list
        await leaveHead(head, wallet, send(), p!.address, progress)
        setRows([emptyRow()])
        done()
        return `${formatAmount(p!.amount)} USDCx is on its way to ${nameOf(p!.address)} on Cardano`
      }
      const stranger = request ? undefined : list.find((p) => known[p.address] === false)
      if (stranger) throw new Error(`${nameOf(stranger.address)} hasn’t used HydraX yet. Pay them on their own, so it goes to their Cardano wallet.`)
      const tx = build()
      progress('Waiting for your wallet')
      const signed = addSignatures(tx.hex, await wallet.sign(tx.hex))
      progress('Paying')
      const confirmed = await head.pay(signed)
      setRows([emptyRow()])
      setNote('')
      if (request) clearRequest()
      done()
      const who = list.length === 1 ? nameOf(list[0]!.address) : `${list.length} people`
      const sum = formatAmount(list.reduce((n, p) => n + p.amount, 0n))
      return confirmed ? `Paid ${sum} USDCx to ${who}` : `Sent ${sum} USDCx to ${who}. It is not confirmed yet, so check your activity before trying again.`
    })
  }
  const change = (key: number, patch: Partial<Row>) => setRows(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)))

  return (
    <form onSubmit={submit}>
      {request ? (
        <div className="bill">
          <p>{request.note || 'Payment request'}</p>
          <strong>
            {formatAmount(request.amount)} <span>USDCx</span>
          </strong>
          <p>
            to {nameOf(request.to)}
            <small className="address">{request.to}</small>
          </p>
        </div>
      ) : (
        <>
          {rows.map((r, i) => (
            <fieldset key={r.key}>
              {rows.length > 1 && (
                <legend>
                  Person {i + 1}
                  <button type="button" className="quiet" onClick={() => setRows(rows.filter((x) => x.key !== r.key))}>
                    Remove
                  </button>
                </legend>
              )}
              <Field id={`to-${i}`} label="Pay to" placeholder={status.network === 'mainnet' ? 'addr1…' : 'addr_test1…'} value={r.to} onChange={(e) => change(r.key, { to: e.target.value })} required />
              {contacts.length > 0 && (
                <p className="chips">
                  {contacts.map((c) => (
                    <button type="button" key={c.address} aria-pressed={r.to === c.address} onClick={() => change(r.key, { to: c.address })}>
                      {c.name}
                    </button>
                  ))}
                </p>
              )}
              <Field id={`amount-${i}`} label="Amount" inputMode="decimal" placeholder="0.00" suffix="USDCx" value={r.amount} onChange={(e) => change(r.key, { amount: e.target.value })} required />
            </fieldset>
          ))}
          {rows.length < MAX_PEOPLE && (
            <button type="button" className="quiet add" onClick={() => setRows([...rows, emptyRow()])}>
              Pay someone else at the same time
            </button>
          )}
          {only && only in known && (
            <div className="field">
              <div className="switch" role="group" aria-label="Where it arrives">
                <button type="button" aria-pressed={!toCardano} onClick={() => setChosen({ to: only, cardano: false })}>
                  Their HydraX
                </button>
                <button type="button" aria-pressed={toCardano} onClick={() => setChosen({ to: only, cardano: true })}>
                  Their Cardano wallet
                </button>
              </div>
              <small>
                {toCardano
                  ? 'Arrives in any Cardano wallet, usually within minutes. They don’t need HydraX.'
                  : known[only]
                    ? 'Arrives right away.'
                    : 'They haven’t used HydraX yet, and will only see this once they open HydraX with this address.'}
              </small>
            </div>
          )}
          {!toCardano && <Field id="note" label="Note (optional)" placeholder="Lunch on Friday" maxLength={MAX_NOTE_BYTES} value={note} onChange={(e) => setNote(e.target.value)} hint="The people you pay and the head’s operators can read this." />}
        </>
      )}
      <dl className="costs">
        <div>
          <dt>Payment fee</dt>
          <dd>None</dd>
        </div>
        <div>
          <dt>Ada that travels with it</dt>
          <dd>{ada === null ? 'About 1.2 per person' : formatAmount(ada)}</dd>
        </div>
      </dl>
      <button className="main" disabled={!!busy || !status.ready}>
        {busy ?? 'Pay'}
      </button>
      {request && (
        <button type="button" className="quiet" onClick={clearRequest}>
          Don’t pay this
        </button>
      )}
      <small>You have {formatAmount(balance(utxos, rules.token))} USDCx to spend. Cardano requires a little ada in every payment, and the person you pay keeps it.</small>
    </form>
  )
}
