import { useState } from 'react'
import { ADA_BACK } from '../core/adaBack'
import type { Head } from '../core/api'
import type { Activity } from '../core/ledger'
import { formatAmount } from '../core/value'
import { showNote } from './paymentLink'
import { type Money, historyCsv, partsOf, receiptText } from './receipts'
import { Copy, Message, type Say, useAction } from './ui'
import type { Wallet } from './wallets'

interface Props {
  head: Head
  wallet: Wallet
  activity: Activity[] | undefined
  nameOf: (address: string) => string
  money: Money
}

export function History({ head, wallet, activity, nameOf, money }: Props) {
  const [message, say] = useState<Parameters<Say>[0]>(null)
  const { busy, run } = useAction(say)
  const title = (a: Activity) => {
    if (a.kind === 'deposit') return 'Added from Cardano'
    if (a.kind === 'withdrawal') {
      const who = a.others.length > 1 ? `${a.others.length} people, on Cardano` : a.others.length ? `${nameOf(a.others[0]!)}, on Cardano` : 'Cardano'
      return a.pending ? `On its way to ${who}` : a.others.length ? who : 'Withdrawn to Cardano'
    }
    if (!a.others.length) return 'Unknown'
    if (a.trade) return `Trade with ${a.others.map(nameOf).join(' and ')}`
    return a.others.length === 1 ? nameOf(a.others[0]!) : `${a.others.length} people`
  }
  const save = () =>
    run('Preparing', async () => {
      const url = URL.createObjectURL(new Blob([historyCsv(await head.activity(wallet.addresses, true), nameOf, money)], { type: 'text/csv' }))
      Object.assign(document.createElement('a'), { href: url, download: 'hydrax-history.csv' }).click()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    })

  // Ada going back and forth isn't a payment. The file still has it, so that the ada adds up.
  const shown = activity?.filter((a) => a.amount !== 0n || a.note !== ADA_BACK)
  if (!shown) return null
  if (!shown.length) return <p className="none">Payments you make and receive show up here.</p>
  return (
    <>
      <ol className="history">
        {shown.map((a) => (
          <li key={a.id}>
            <details>
              <summary>
                <span>
                  {title(a)}
                  <small>
                    {new Date(a.time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                    {a.trade && ` · ${a.lovelace > 0n ? '+' : ''}${formatAmount(a.lovelace)} ada`}
                    {a.note && showNote(a.note) && ` · ${showNote(a.note)}`}
                  </small>
                </span>
                <b className={a.amount > 0n ? 'in' : ''}>
                  {a.amount > 0n && '+'}
                  {a.amount === 0n ? `${formatAmount(a.lovelace)} ada` : formatAmount(a.amount)}
                </b>
              </summary>
              <Receipt activity={a} nameOf={nameOf} money={money} />
            </details>
          </li>
        ))}
      </ol>
      <Message message={message} />
      <button type="button" className="quiet" disabled={!!busy} onClick={() => void save()}>
        {busy ?? 'Save history as a spreadsheet file'}
      </button>
    </>
  )
}

function Receipt({ activity: a, nameOf, money }: { activity: Activity; nameOf: (address: string) => string; money: Money }) {
  const text = receiptText(a, nameOf, money)
  const people = partsOf(a).filter((p) => p.address)
  const ada = a.lovelace < 0n ? -a.lovelace : a.lovelace
  return (
    <div className="receipt">
      <dl>
        {people.map((p) => (
          <div key={p.address}>
            <dt>
              {a.amount > 0n ? 'From' : 'To'}
              {people.length > 1 && ` ${nameOf(p.address)}, ${formatAmount(p.amount)}`}
            </dt>
            <dd>{p.address}</dd>
          </div>
        ))}
        {a.amount !== 0n && ada > 0n && (
          <div>
            <dt>{a.trade ? (a.lovelace > 0n ? 'Ada you got' : 'Ada you gave') : 'Ada that went with it'}</dt>
            <dd>{formatAmount(ada)}</dd>
          </div>
        )}
        <div>
          <dt>Transaction</dt>
          <dd>{a.id}</dd>
        </div>
      </dl>
      {typeof navigator.share === 'function' ? (
        <button type="button" className="quiet" onClick={() => void navigator.share({ title: 'HydraX receipt', text }).catch(() => {})}>
          Send receipt
        </button>
      ) : (
        <Copy text={text}>Copy receipt</Copy>
      )}
    </div>
  )
}
