import { type FormEvent, useEffect, useState } from 'react'
import type { Head, Status } from '../core/api'
import { USDCX, checkAddress } from '../core/network'
import { buildPayment, buildSend } from '../core/payments'
import { MAX_NOTE_BYTES, addSignatures } from '../core/tx'
import { type Utxo, amountOf, formatAmount } from '../core/value'
import { leaveHead } from './leave'
import { type PaymentRequest, paymentNote } from './paymentLink'
import type { Contact } from './saved'
import { Face, Field, Message, type Say, Top, shorten, useAction } from './ui'
import type { Wallet } from './wallets'

export const rulesFor = (s: Status) => ({ token: USDCX[s.network], coinsPerByte: s.coinsPerByte })

export interface Receipt {
  amount: bigint
  title: string
  detail?: string
  /** Someone new, who can be saved by name. */
  stranger?: string
}

interface Props {
  head: Head
  status: Status
  wallet: Wallet
  utxos: Utxo[]
  amount: bigint
  request: PaymentRequest | null
  people: Contact[]
  nameOf: (address: string) => string
  back: () => void
  done: (r: Receipt) => void
}

const MAX_PEOPLE = 20

export function Send({ head, status, wallet, utxos, amount, request, people, nameOf, back, done }: Props) {
  const [picked, setPicked] = useState<string[]>([])
  const [typed, setTyped] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const [known, setKnown] = useState<Record<string, boolean>>({})
  const [place, setPlace] = useState<Record<string, 'head' | 'cardano'>>({})
  const [message, say] = useState<Parameters<Say>[0]>(null)
  const { busy, run } = useAction(say)
  const rules = rulesFor(status)

  let typedAddress: string | null = null
  let typedProblem: string | null = null
  if (typed.trim()) {
    try {
      typedAddress = checkAddress(typed, status.network)
    } catch (e) {
      typedProblem = (e as Error).message
    }
  }
  const to = request ? [request.to] : [...new Set([...picked, ...(typedAddress ? [typedAddress] : [])])]
  const each = request?.amount ?? amount
  const total = each * BigInt(to.length || 1)

  // Someone who has never used this head wouldn't see money sent to them there.
  const unknown = request ? '' : to.filter((a) => !(a in known)).join()
  useEffect(() => {
    for (const a of unknown.split(',').filter(Boolean))
      Promise.all([head.utxos([a]), head.activity([a])]).then(
        ([held, past]) => setKnown((k) => ({ ...k, [a]: held.length + past.length > 0 })),
        () => {},
      )
  }, [head, unknown])
  const only = !request && to.length === 1 ? to[0]! : null
  const checking = only !== null && !(only in known)
  const toCardano = only !== null && (place[only] ?? (known[only] === false ? 'cardano' : 'head')) === 'cardano'

  const text = request ? paymentNote(request) : note?.trim() || undefined
  const build = () => buildPayment(utxos, to.map((address) => ({ address, amount: each })), wallet.address, rules, text)
  const send = () => buildSend(utxos, { address: only!, amount: each }, wallet.address, rules)

  const ada = (() => {
    if (!to.length) return null
    try {
      return toCardano ? amountOf(send().output.value, 'lovelace') : build().outputs.slice(0, to.length).reduce((n, o) => n + amountOf(o.value, 'lovelace'), 0n)
    } catch {
      return null
    }
  })()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void run('Checking', async (progress) => {
      const who = to.length === 1 ? nameOf(to[0]!) : `${to.length} people`
      const stranger = only && nameOf(only) === shorten(only) ? { stranger: only } : {}
      if (toCardano) {
        await leaveHead(head, wallet, send(), only!, progress)
        return done({ amount: total, title: `On its way to ${who}`, detail: 'It arrives in their Cardano wallet, usually within minutes.', ...stranger })
      }
      const newcomer = to.length > 1 && to.find((a) => known[a] === false)
      if (newcomer) throw new Error(`${nameOf(newcomer)} hasn’t used HydraX yet. Pay them on their own, so it goes to their Cardano wallet.`)
      const tx = build()
      progress('Confirm in your wallet')
      const signed = addSignatures(tx.hex, await wallet.sign(tx.hex))
      progress('Paying')
      const confirmed = await head.pay(signed)
      done(confirmed ? { amount: total, title: `Paid to ${who}`, ...stranger } : { amount: total, title: `Sent to ${who}`, detail: 'It isn’t confirmed yet. Check your history before you try again.', ...stranger })
    })
  }

  const button = !to.length ? 'Choose who to pay' : request || to.length === 1 ? `Pay ${request ? formatAmount(total) : nameOf(to[0]!)}` : `Pay ${to.length} people, ${formatAmount(total)}`

  if (request)
    return (
      <form className="sheet bill" onSubmit={submit}>
        <Top title="Payment request" back={back} />
        <div className="figure">
          <Face name={nameOf(request.to)} address={request.to} />
          <p>Requested by {nameOf(request.to)}</p>
          <strong>{formatAmount(request.amount)}</strong>
          <p>USDCx{request.note && ` for ${request.note}`}</p>
          <small className="address">{request.to}</small>
        </div>
        <Message message={message} />
        <Cost ada={ada} />
        <button className="main" disabled={!!busy || !status.ready}>
          {busy ?? button}
        </button>
      </form>
    )

  const toggle = (a: string) => setPicked(picked.includes(a) ? picked.filter((x) => x !== a) : [...picked, a].slice(0, MAX_PEOPLE))
  const paste = async () => {
    try {
      setTyped((await navigator.clipboard.readText()).trim())
    } catch {
      say({ text: 'Your browser didn’t allow pasting. Hold the field to paste instead.', bad: true })
    }
  }
  return (
    <form className="sheet" onSubmit={submit}>
      <Top title={`Pay ${formatAmount(amount)} USDCx${to.length > 1 ? ' each' : ''}`} back={back} />
      {people.length > 0 && (
        <div className="faces" role="group" aria-label="People you can pay">
          {people.map((p) => (
            <button type="button" key={p.address} aria-pressed={to.includes(p.address)} onClick={() => toggle(p.address)}>
              <Face {...p} />
              {p.name}
            </button>
          ))}
        </div>
      )}
      <Field
        id="to"
        label={people.length ? 'Or any Cardano address' : 'Cardano address'}
        placeholder={status.network === 'mainnet' ? 'addr1…' : 'addr_test1…'}
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        aria-invalid={!!typedProblem}
        hint={typedProblem}
        suffix={
          <button type="button" className="quiet" onClick={() => (typed ? setTyped('') : void paste())}>
            {typed ? 'Clear' : 'Paste'}
          </button>
        }
      />
      {!toCardano &&
        (note === null ? (
          <button type="button" className="quiet start" onClick={() => setNote('')}>
            Add a note
          </button>
        ) : (
          <Field id="note" label="Note" maxLength={MAX_NOTE_BYTES} value={note} onChange={(e) => setNote(e.target.value)} hint="They and the head’s operators can read this." autoFocus />
        ))}
      <div className="foot">
        <Message message={message} />
        {only && !checking && (
          <p className="where">
            {toCardano ? 'Goes to their Cardano wallet, usually within minutes.' : known[only] ? 'Arrives in their HydraX right away.' : 'Stays in HydraX until they open it with this address.'}{' '}
            <button type="button" className="quiet" onClick={() => setPlace({ ...place, [only]: toCardano ? 'head' : 'cardano' })}>
              {toCardano ? 'Send to HydraX instead' : 'Send to Cardano instead'}
            </button>
          </p>
        )}
        <Cost ada={ada} />
        <button className="main" disabled={!to.length || checking || !!busy || !status.ready}>
          {busy ?? button}
        </button>
      </div>
    </form>
  )
}

const Cost = ({ ada }: { ada: bigint | null }) => <p className="cost">{ada === null ? 'No payment fee' : `No payment fee. About ${formatAmount(((ada + 9_999n) / 10_000n) * 10_000n)} ada goes with it and is theirs to keep, as Cardano requires.`}</p>
