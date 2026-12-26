import { type FormEvent, useEffect, useState } from 'react'
import type { Head, Status } from '../core/api'
import { type Offer, buildAccept, buildOffer, buildTakeBack, offerAddress, rateOf, readOffer } from '../core/trade'
import { type UnsignedTx, addSignatures } from '../core/tx'
import { type Utxo, formatAmount, parseAmount } from '../core/value'
import { spending } from './exclusive'
import { rulesFor } from './Send'
import { Field, Message, type Say, useAction } from './ui'
import type { Account } from './useHead'
import type { Wallet } from './wallets'

const MAX_SHOWN = 20
const size = (n: bigint) => formatAmount(n < 0n ? -n : n)
const rate = (o: Pick<Offer, 'usdcx' | 'ada'>) => `${rateOf(o).toLocaleString(undefined, { maximumSignificantDigits: 4 })} ada for 1 USDCx`

interface Props {
  head: Head
  status: Status
  wallet: Wallet
  account: Account
  nameOf: (address: string) => string
  done: () => void
}

/** Trades with other people in the head, through a contract that moves both sides at once. */
export function Trade({ head, status, wallet, account, nameOf, done }: Props) {
  const [want, setWant] = useState<'ada' | 'usdcx'>('ada')
  const [offers, setOffers] = useState<Offer[] | null>(null)
  const [chosen, choose] = useState<string | null>(null)
  const [usdcx, setUsdcx] = useState('')
  const [ada, setAda] = useState('')
  const [message, say] = useState<Parameters<Say>[0]>(null)
  const { busy, run } = useAction(say)
  const rules = rulesFor(status)
  const { network } = status

  // The account is loaded again whenever something happens in the head.
  useEffect(() => {
    let on = true
    head.utxos([offerAddress(network)]).then(
      (found) => on && setOffers(found.flatMap((u) => readOffer(u, rulesFor(status)) ?? [])),
      () => {},
    )
    return () => void (on = false)
  }, [head, network, account])

  const mine = offers?.filter((o) => wallet.addresses.includes(o.owner)) ?? []
  const open = offers
    ?.filter((o) => !mine.includes(o) && (want === 'ada' ? o.ada : o.usdcx) > 0n)
    .sort((a, b) => (want === 'ada' ? rateOf(b) - rateOf(a) : rateOf(a) - rateOf(b)))
    .slice(0, MAX_SHOWN)

  const act = (text: string, build: (utxos: Utxo[]) => UnsignedTx) =>
    run('Checking', async (progress) => {
      try {
        const confirmed = await spending(wallet.address, async () => {
          const tx = build(await head.utxos(wallet.addresses))
          progress('Confirm in your wallet')
          const signed = addSignatures(tx.hex, await wallet.sign(tx.hex))
          progress('Sending')
          return head.pay(signed)
        })
        choose(null)
        return confirmed ? text : 'It isn’t confirmed yet. Check your history before you try again.'
      } finally {
        done()
      }
    })

  let mineToBe: Pick<Offer, 'usdcx' | 'ada'> | null = null
  try {
    const terms = { usdcx: parseAmount(usdcx), ada: parseAmount(ada) }
    if (terms.usdcx > 0n && terms.ada > 0n) mineToBe = terms
  } catch {}
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void act('Your offer is open. It stays until someone takes it or you take it back.', (utxos) => {
      const tx = buildOffer(utxos, want === 'ada' ? 'usdcx' : 'ada', parseAmount(usdcx), parseAmount(ada), wallet.address, network, rules)
      setUsdcx('')
      setAda('')
      return tx
    })
  }
  const pick = (next: 'ada' | 'usdcx') => {
    setWant(next)
    choose(null)
    say(null)
  }
  const usdcxField = <Field key="usdcx" id="trade-usdcx" label={want === 'ada' ? 'You give' : 'You get'} placeholder="0.00" inputMode="decimal" value={usdcx} onChange={(e) => setUsdcx(e.target.value)} suffix="USDCx" />
  const adaField = <Field key="ada" id="trade-ada" label={want === 'ada' ? 'You get' : 'You give'} placeholder="0.00" inputMode="decimal" value={ada} onChange={(e) => setAda(e.target.value)} suffix="ada" />

  return (
    <div className="phone trade">
      <div className="switch" role="group" aria-label="What you want">
        <button type="button" aria-pressed={want === 'ada'} onClick={() => pick('ada')}>
          Get ada
        </button>
        <button type="button" aria-pressed={want === 'usdcx'} onClick={() => pick('usdcx')}>
          Get USDCx
        </button>
      </div>
      <Message message={busy ? { text: busy } : message} />
      {open && !open.length && <p className="none">Nobody offers {want === 'ada' ? 'ada' : 'USDCx'} right now. Make an offer of your own.</p>}
      <ul className="repeats">
        {open?.map((o) => {
          const [get, give] = want === 'ada' ? [`${size(o.ada)} ada`, `${size(o.usdcx)} USDCx`] : [`${size(o.usdcx)} USDCx`, `${size(o.ada)} ada`]
          return (
            <li key={o.utxo.ref}>
              <b>
                {get} for {give}
              </b>
              <small>
                {rate(o)} · {nameOf(o.owner)}
              </small>
              {chosen === o.utxo.ref ? (
                <button type="button" className="main" disabled={!!busy || !status.ready} onClick={() => void act(`Done. You got ${get}.`, (utxos) => buildAccept(o, utxos, wallet.address, rules, status.contractCosts))}>
                  {busy ?? `Give ${give}`}
                </button>
              ) : (
                <button type="button" className="quiet start" disabled={!!busy} onClick={() => choose(o.utxo.ref)}>
                  Take this offer
                </button>
              )}
            </li>
          )
        })}
        {mine.map((o) => (
          <li key={o.utxo.ref}>
            <b>
              Your offer: {o.usdcx > 0n ? `${size(o.usdcx)} USDCx for ${size(o.ada)} ada` : `${size(o.ada)} ada for ${size(o.usdcx)} USDCx`}
            </b>
            <small>{rate(o)}</small>
            <button type="button" className="quiet start" disabled={!!busy || !status.ready} onClick={() => void act('You have it back.', (utxos) => buildTakeBack(o, utxos, wallet.address, rules, status.contractCosts))}>
              Take it back
            </button>
          </li>
        ))}
      </ul>
      <form onSubmit={submit}>
        <b>Make your own offer</b>
        {want === 'ada' ? [usdcxField, adaField] : [adaField, usdcxField]}
        {mineToBe && <p className="ada">That is {rate(mineToBe)}.</p>}
        <button className="main plain" disabled={!mineToBe || !!busy || !status.ready}>
          Open this offer
        </button>
      </form>
      <p className="ada">People here set their own prices, so compare before you trade. A contract in the head holds each offer, and both sides move at once or not at all.</p>
    </div>
  )
}
