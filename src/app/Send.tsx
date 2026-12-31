import { type FormEvent, useEffect, useState } from 'react'
import type { Head, Status } from '../core/api'
import { payRegister } from '../core/checkout'
import { USDCX, checkAddress } from '../core/network'
import { buildPayment, buildSend } from '../core/payments'
import type { RepeatPlan } from '../core/repeat'
import { MAX_NOTE_BYTES, addSignatures } from '../core/tx'
import { type Utxo, amountOf, formatAmount } from '../core/value'
import { spending } from './exclusive'
import { leaveHead } from './leave'
import { type PaymentRequest, newRequest, paymentNote } from './paymentLink'
import { RepeatChoice, promise } from './Repeats'
import type { Contact } from './saved'
import { Face, Field, Message, type Say, Top, shorten, useAction } from './ui'
import type { RepeatPayments } from './useRepeats'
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
  repeats: RepeatPayments
  people: Contact[]
  nameOf: (address: string) => string
  back: () => void
  done: (r: Receipt) => void
}

const MAX_PEOPLE = 20
const isAddress = (text: string, network: Status['network']) => {
  try {
    return !!checkAddress(text, network)
  } catch {
    return false
  }
}

export function Send({ head, status, wallet, utxos, amount, request, repeats, people, nameOf, back, done }: Props) {
  const [picked, setPicked] = useState<string[]>([])
  const [typed, setTyped] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const [known, setKnown] = useState<Record<string, boolean>>({})
  const [place, setPlace] = useState<Record<string, 'head' | 'cardano'>>({})
  const [chosen, choosePlan] = useState<RepeatPlan | null>(null)
  const [message, say] = useState<Parameters<Say>[0]>(null)
  const { busy, run } = useAction(say)
  const rules = rulesFor(status)
  const list = (a: string[]) => (a.length > 2 ? `${a.length} people` : a.map(nameOf).join(' and '))

  // One address or several, as they come out of a list or a chat.
  let typedAddresses: string[] = []
  let typedProblem: string | null = null
  const parts = typed.split(/[\s,;]+/).filter(Boolean)
  try {
    typedAddresses = parts.map((a) => checkAddress(a, status.network))
  } catch (e) {
    typedProblem = parts.length > 1 ? `${(e as Error).message}: ${shorten(parts.find((a) => !isAddress(a, status.network))!)}` : (e as Error).message
  }
  const to = request ? [request.to] : [...new Set([...picked, ...typedAddresses])]
  const each = request?.amount ?? amount
  const total = each * BigInt(to.length || 1)
  const tooMany = to.length > MAX_PEOPLE

  // Someone who has never used this head wouldn't see money sent to them there.
  const unknown = request ? '' : to.filter((a) => !(a in known)).join()
  useEffect(() => {
    for (const a of unknown.split(',').filter(Boolean))
      Promise.all([head.utxos([a]), head.activity([a])]).then(
        ([held, past]) => setKnown((k) => ({ ...k, [a]: held.length + past.length > 0 })),
        () => {},
      )
  }, [head, unknown])
  // A chain's register has a cash drawer, which takes a payment without any ada.
  const [drawer, setDrawer] = useState(false)
  const till = request?.till
  const owner = request?.to
  useEffect(() => {
    if (till && owner) head.drawer(till, owner).then((d) => setDrawer(!!d), () => {})
  }, [head, till, owner])
  const only = !request && to.length === 1 ? to[0]! : null
  const checking = !request && to.some((a) => !(a in known))
  const goesToCardano = (a: string) => !request && (place[a] ?? (known[a] === false ? 'cardano' : 'head')) === 'cardano'
  const outside = to.filter(goesToCardano)
  const inside = to.filter((a) => !goesToCardano(a))

  // Withdrawals cost the head a Cardano transaction, so only payments inside it repeat.
  const plan = request ? request.repeat : only && !outside.length ? chosen : null
  const text = request ? paymentNote(request) : note?.trim() || undefined
  const paying = (people: string[]) => people.map((address) => ({ address, amount: each }))
  const build = (from = utxos) => buildPayment(from, paying(to), wallet.address, rules, text)
  const send = (from = utxos) => buildSend(from, paying(outside), wallet.address, rules, paying(inside), inside.length ? text : undefined)

  const ada = (() => {
    if (!to.length) return null
    try {
      const { split, withdrawal } = outside.length ? send() : { split: build(), withdrawal: null }
      const given = [...(withdrawal?.outputs ?? []), ...(split?.outputs ?? []).slice(withdrawal ? 1 : 0).slice(0, inside.length)]
      return given.reduce((n, o) => n + amountOf(o.value, 'lovelace'), 0n)
    } catch {
      return null
    }
  })()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void run('Checking', async (progress) => {
      const who = to.length === 1 ? nameOf(to[0]!) : `${to.length} people`
      const stranger = only && nameOf(only) === shorten(only) ? { stranger: only } : {}
      if (plan) {
        const { ref, note: what } = request ?? newRequest(only!, amount, note ?? '')
        progress('Paying')
        const confirmed = await repeats.start(wallet, { ref, to: to[0]!, amount: each, note: what, ...plan, start: repeats.now(), done: 0 })
        const detail = `${confirmed ? `The first of ${plan.times} payments. The next one is due in a ${plan.every}.` : 'The first payment isn’t confirmed yet. HydraX will look into it by itself.'} You can stop at any time under your balance.`
        return done({ amount: each, title: `${confirmed ? 'Paid to' : 'Sent to'} ${who}`, detail, ...stranger })
      }
      if (outside.length) {
        let paid = false
        try {
          await spending(wallet.address, async () => leaveHead(head, wallet, send(await head.utxos(wallet.addresses)), progress, () => (paid = true)))
        } catch (e) {
          if (!paid || !inside.length) throw e
          // Trying again must not pay the others twice.
          setPicked(outside)
          setTyped('')
          throw new Error(`${list(inside)} got paid, but the rest may not have been sent: ${(e as Error).message}. Check your history before you try again.`)
        }
        const detail = only ? 'It arrives in their Cardano wallet, usually within minutes.' : inside.length ? `${list(inside)} got it right away. ${list(outside)} will get it in a Cardano wallet, usually within minutes.` : 'It arrives in their Cardano wallets, usually within minutes.'
        return done({ amount: total, title: `On its way to ${who}`, detail, ...stranger })
      }
      const confirmed = await spending(wallet.address, async () => {
        if (request?.till) {
          const sign = async (hex: string) => {
            progress('Confirm in your wallet')
            const signed = addSignatures(hex, await wallet.sign(hex))
            progress('Paying')
            return signed
          }
          const paid = await payRegister(head, status, rules, { ...request, till: request.till, note: paymentNote(request) }, { address: wallet.address, addresses: wallet.addresses, sign })
          if (paid) return paid.confirmed
        }
        const tx = build(await head.utxos(wallet.addresses))
        progress('Confirm in your wallet')
        const signed = addSignatures(tx.hex, await wallet.sign(tx.hex))
        progress('Paying')
        return head.pay(signed)
      })
      done(confirmed ? { amount: total, title: `Paid to ${who}`, ...stranger } : { amount: total, title: `Sent to ${who}`, detail: 'It isn’t confirmed yet. Check your history before you try again.', ...stranger })
    })
  }

  const button = !to.length ? 'Choose who to pay' : plan ? `Pay ${formatAmount(each)} every ${plan.every}` : request || to.length === 1 ? `Pay ${request ? formatAmount(total) : nameOf(to[0]!)}` : `Pay ${to.length} people, ${formatAmount(total)}`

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
        {plan && <p className="promise">{promise(each, plan)}</p>}
        {drawer ? <p className="cost">No payment fee, and none of your ada goes with it.</p> : <Cost ada={ada} stays />}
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
        label={people.length ? 'Or any Cardano address, or several' : 'Cardano address, or several'}
        placeholder={status.network === 'mainnet' ? 'addr1…' : 'addr_test1…'}
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        aria-invalid={!!typedProblem || tooMany}
        hint={typedProblem ?? (tooMany ? `You can pay up to ${MAX_PEOPLE} people at once` : typedAddresses.length === 1 && 'Paste more addresses after it to pay several people.')}
        suffix={
          <button type="button" className="quiet" onClick={() => (typed ? setTyped('') : void paste())}>
            {typed ? 'Clear' : 'Paste'}
          </button>
        }
      />
      {(!to.length || inside.length > 0) &&
        (note === null ? (
          <button type="button" className="quiet start" onClick={() => setNote('')}>
            Add a note
          </button>
        ) : (
          <Field id="note" label="Note" maxLength={MAX_NOTE_BYTES} value={note} onChange={(e) => setNote(e.target.value)} hint="They and the head’s operators can read this." autoFocus />
        ))}
      {only && !checking && !outside.length && <RepeatChoice plan={chosen} change={choosePlan} />}
      <div className="foot">
        <Message message={message} />
        {plan && <p className="promise">{promise(each, plan)}</p>}
        {only && !checking && (
          <p className="where">
            {outside.length ? 'Goes to their Cardano wallet, usually within minutes.' : known[only] ? 'Arrives in their HydraX right away.' : 'Stays in HydraX until they open it with this address.'}{' '}
            <button type="button" className="quiet" onClick={() => setPlace({ ...place, [only]: outside.length ? 'head' : 'cardano' })}>
              {outside.length ? 'Send to HydraX instead' : 'Send to Cardano instead'}
            </button>
          </p>
        )}
        {!only && outside.length > 0 && !checking && (
          <p className="where">
            {inside.length > 0 && `${list(inside)} ${inside.length === 1 ? 'gets' : 'get'} it right away. `}
            {list(outside)} {outside.length === 1 ? 'gets' : 'get'} it in a Cardano wallet, usually within minutes.
          </p>
        )}
        <Cost ada={ada} stays={!outside.length} />
        <button className="main" disabled={!to.length || !!typedProblem || tooMany || checking || !!busy || !status.ready}>
          {busy ?? button}
        </button>
      </div>
    </form>
  )
}

/** Ada that stays in HydraX comes back if the receiver has a phone wallet and enough ada. Ada that goes to Cardano doesn't. */
const Cost = ({ ada, stays }: { ada: bigint | null; stays: boolean }) => (
  <p className="cost">
    {ada === null ? 'No payment fee' : `No payment fee. About ${formatAmount(((ada + 9_999n) / 10_000n) * 10_000n)} ada goes with it, as Cardano requires, ${stays ? 'and may come back to you.' : 'and is theirs to keep.'}`}
  </p>
)
