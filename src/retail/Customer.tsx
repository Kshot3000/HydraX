import { useEffect, useState } from 'react'
import { Message, type Say, useAction } from '../app/ui'
import type { Wallet } from '../app/wallets'
import type { Head, Status } from '../core/api'
import { payRegister } from '../core/checkout'
import { type Rules, balance } from '../core/payments'
import { chargeNote } from '../core/shops'
import type { Bill } from '../core/till'
import { addSignatures } from '../core/tx'
import { formatAmount } from '../core/value'

/** The customer's phone next to the register, in practice mode. It does what the app does after tapping a sticker. */
export function Customer({ head, status, rules, wallet, register, owner, shop, back }: { head: Head; status: Status; rules: Rules; wallet: Wallet; register: string; owner: string; shop: string; back?: () => void }) {
  const [held, setHeld] = useState({ usdcx: 0n, ada: 0n })
  const [ready, setReady] = useState(false)
  const [bill, setBill] = useState<Bill | null>(null)
  const [paid, setPaid] = useState<{ amount: bigint; took: number } | null>(null)
  const [message, say] = useState<Parameters<Say>[0]>(null)
  const { busy, run } = useAction(say)

  useEffect(() => {
    const look = async () => {
      const utxos = await head.utxos([wallet.address])
      setHeld({ usdcx: balance(utxos, rules.token), ada: balance(utxos, 'lovelace') })
    }
    void look()
    return head.onChange(() => void look(), [wallet.address])
  }, [head, wallet, rules.token])
  // The register's light comes on when there is something to pay.
  useEffect(() => {
    const look = () => void head.tillBill(register).then((b) => setReady(!!b))
    look()
    const t = setInterval(look, 400)
    return () => clearInterval(t)
  }, [head, register])

  const tap = () =>
    run('Opening', async () => {
      const b = await head.tillBill(register)
      if (!b) throw new Error('The register has no bill yet')
      setBill(b)
    })
  const pay = () =>
    run('Paying', async () => {
      const began = performance.now()
      const sign = async (hex: string) => addSignatures(hex, await wallet.sign(hex))
      await payRegister(head, status, rules, { to: owner, till: register, amount: bill!.amount, ref: bill!.ref, note: chargeNote({ note: bill!.note, id: bill!.ref }) }, { address: wallet.address, addresses: wallet.addresses, sign })
      setPaid({ amount: bill!.amount, took: Math.max(1, Math.round(performance.now() - began)) })
      setBill(null)
    })

  return (
    <div className={paid ? 'handset is-paid' : 'handset'}>
      {paid ? (
        <>
          <svg viewBox="0 0 48 48" aria-hidden="true"><path d="M10 25l10 10 19-22" /></svg>
          <strong>{formatAmount(paid.amount)}</strong>
          <p>Paid to {shop}</p>
          <small>No fee, and all {formatAmount(held.ada)} of your ada is still here.</small>
          <button type="button" className="main" onClick={() => (setPaid(null), back?.())}>Done</button>
        </>
      ) : bill ? (
        <>
          <p className="who">{shop}</p>
          <strong>{formatAmount(bill.amount)}</strong>
          <p>USDCx</p>
          <Message message={message} />
          <button type="button" className="main" disabled={!!busy} onClick={() => void pay()}>{busy ?? `Pay ${formatAmount(bill.amount)}`}</button>
          <button type="button" className="quiet" onClick={() => setBill(null)}>Not now</button>
        </>
      ) : (
        <>
          <p className="who">Your phone</p>
          <strong className="purse-size">{formatAmount(held.usdcx)}</strong>
          <p>USDCx and {formatAmount(held.ada)} ada</p>
          <Message message={message} />
          <button type="button" className={ready ? 'main tap ready' : 'main tap'} disabled={!ready || !!busy} onClick={() => void tap()}>
            {ready ? 'Tap the register' : 'Waiting for the register'}
          </button>
          {back && <button type="button" className="quiet" onClick={back}>Back to the register</button>}
        </>
      )}
    </div>
  )
}
