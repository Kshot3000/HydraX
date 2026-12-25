import { type FormEvent, useState } from 'react'
import type { Head, PendingDeposit, Status } from '../core/api'
import { balance, buildSplit, buildWithdrawal, checkDraft, planDeposit } from '../core/payments'
import { addSignatures } from '../core/tx'
import { formatAmount, parseAmount } from '../core/value'
import { rulesFor } from './Pay'
import type { Account } from './useHead'
import { Field, type Say, useAction } from './ui'
import type { Wallet } from './wallets'

interface Props {
  head: Head
  status: Status
  wallet: Wallet
  account: Account
  say: Say
  done: () => void
}

const STAGES: Record<PendingDeposit['stage'], string> = {
  seen: 'Seen on Cardano, waiting to become active',
  active: 'Active, waiting for the head’s operators',
  approved: 'Approved, being added to your balance',
  expired: 'Not taken in time. You can get it back.',
}

export function Move({ head, status, wallet, account, say, done }: Props) {
  const [way, setWay] = useState<'in' | 'out'>('in')
  const [amount, setAmount] = useState('')
  const [ada, setAda] = useState('5')
  const { busy, run } = useAction(say)
  const rules = rulesFor(status)
  const practice = status.mode === 'practice'
  const available = way === 'in' ? account.cardano && balance(account.cardano, rules.token) : balance(account.utxos, rules.token)

  const deposit = () =>
    run('Preparing', async (progress) => {
      const utxos = await wallet.cardanoUtxos()
      const plan = planDeposit(utxos, parseAmount(amount), parseAmount(ada), wallet.address, rules)
      const draft = await head.draftDeposit(plan)
      checkDraft(draft, plan, utxos.map((u) => u.ref))
      progress('Waiting for your wallet')
      const signed = addSignatures(draft, await wallet.sign(draft))
      progress('Sending to Cardano')
      await head.submitDeposit(signed)
      setAmount('')
      done()
      return 'Your deposit is on its way. Follow it below.'
    })

  const withdraw = () =>
    run('Preparing', async (progress) => {
      const { split, output } = buildSplit(account.utxos, parseAmount(amount), wallet.address, rules)
      if (split) {
        progress('Signature 1 of 2')
        if (!(await head.pay(addSignatures(split.hex, await wallet.sign(split.hex))))) throw new Error('The head is slow to answer. Nothing was withdrawn, so try again in a minute.')
      }
      progress(split ? 'Signature 2 of 2' : 'Waiting for your wallet')
      const tx = buildWithdrawal(output, wallet.address)
      const signed = addSignatures(tx.hex, await wallet.sign(tx.hex))
      progress('Withdrawing')
      await head.withdraw(signed)
      setAmount('')
      done()
      return 'Your withdrawal is on its way to your Cardano wallet.'
    })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void (way === 'in' ? deposit() : withdraw())
  }

  return (
    <form onSubmit={submit}>
      <div className="switch" role="group" aria-label="Direction">
        <button type="button" aria-pressed={way === 'in'} onClick={() => setWay('in')}>
          Add money
        </button>
        <button type="button" aria-pressed={way === 'out'} onClick={() => setWay('out')}>
          Withdraw
        </button>
      </div>
      <Field
        id="move-amount"
        label={way === 'in' ? 'From your Cardano wallet' : 'To your Cardano wallet'}
        inputMode="decimal"
        placeholder="0.00"
        suffix="USDCx"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        hint={available === null ? 'Unlock your wallet to see what it holds' : `${formatAmount(available)} available`}
        required
      />
      {way === 'in' && (
        <Field id="move-ada" label="Ada to bring along" inputMode="decimal" suffix="ada" value={ada} onChange={(e) => setAda(e.target.value)} hint="Each payment to someone new needs about 1.2 ada. What you don’t use stays yours." required />
      )}
      <button className="main" disabled={!!busy || !status.ready}>
        {busy ?? (way === 'in' ? 'Add money' : 'Withdraw')}
      </button>
      {!practice && <small>{way === 'in' ? 'With Hydra’s standard settings a deposit takes a little over an hour. After that, payments are instant.' : 'A withdrawal settles on Cardano, usually within minutes. If you withdraw part of your balance, your wallet asks twice.'}</small>}
      {account.deposits.length > 0 && (
        <ul className="pending">
          {account.deposits.map((d) => (
            <li key={d.id}>
              <strong>{formatAmount(d.amount)} USDCx</strong>
              <span>{STAGES[d.stage]}</span>
              {!practice && d.deadline < Date.now() && (
                <button type="button" className="quiet" disabled={!!busy} onClick={() => void run('Recovering', async () => (await head.recoverDeposit(d.id), 'Your deposit is going back to your Cardano wallet.'))}>
                  Get it back
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </form>
  )
}
