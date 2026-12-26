import { type FormEvent, useState } from 'react'
import type { Head, PendingDeposit, Status } from '../core/api'
import { balance, buildSplit, buildWithdrawal, checkDraft, planDeposit } from '../core/payments'
import { addSignatures } from '../core/tx'
import { formatAmount, parseAmount } from '../core/value'
import { spending } from './exclusive'
import { leaveHead } from './leave'
import { rulesFor } from './Send'
import type { Account } from './useHead'
import { Field, Message, type Say, useAction } from './ui'
import type { Wallet } from './wallets'

/** Below this much ada, bring all of it, because the rest would be too little to be worth leaving behind. */
const SMALL_ADA = 8_000_000n

interface Props {
  head: Head
  status: Status
  wallet: Wallet
  account: Account
  done: () => void
}

const STAGES: Record<PendingDeposit['stage'], string> = {
  seen: 'Seen on Cardano, waiting to become active',
  active: 'Active, waiting for the head’s operators',
  approved: 'Approved, being added to your balance',
  expired: 'Not taken in time. You can get it back.',
}

export function Move({ head, status, wallet, account, done }: Props) {
  const [way, setWay] = useState<'in' | 'out'>('in')
  const [typed, setAmount] = useState<string | null>(null)
  const [typedAda, setAda] = useState<string | null>(null)
  const [message, say] = useState<Parameters<Say>[0]>(null)
  const { busy, run } = useAction(say)
  const rules = rulesFor(status)
  const practice = status.mode === 'practice'
  const available = way === 'in' ? account.cardano && balance(account.cardano, rules.token) : balance(account.utxos, rules.token)

  // Money that reached the phone wallet on Cardano only has one place to go, so offer all of it.
  const onCardano = way === 'in' && wallet.phrase ? account.cardano : null
  const heldAda = onCardano ? balance(onCardano, 'lovelace') : 0n
  const amount = typed ?? (onCardano && available ? formatAmount(available, 0) : '')
  const ada = typedAda ?? (heldAda > 0n && heldAda < SMALL_ADA ? formatAmount(heldAda, 0) : '5')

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
      setAmount(null)
      setAda(null)
      done()
      return 'Your deposit is on its way. Follow it below.'
    })

  const withdraw = () =>
    run('Preparing', async (progress) => {
      await spending(wallet.address, async () => {
        const { split, output } = buildSplit(await head.utxos(wallet.addresses), parseAmount(amount), wallet.address, rules)
        await leaveHead(head, wallet, { split, withdrawal: buildWithdrawal(output, wallet.address) }, progress)
      })
      setAmount(null)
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
        label={wallet.phrase ? (way === 'in' ? 'From your address on Cardano' : 'To your address on Cardano') : way === 'in' ? 'From your Cardano wallet' : 'To your Cardano wallet'}
        inputMode="decimal"
        placeholder="0.00"
        suffix="USDCx"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        hint={available === null ? (wallet.phrase ? 'Can’t be looked up right now' : 'Unlock your wallet to see what it holds') : `${formatAmount(available)} available`}
        required
      />
      {way === 'in' && (
        <Field id="move-ada" label="Ada to bring along" inputMode="decimal" suffix="ada" value={ada} onChange={(e) => setAda(e.target.value)} hint="Each payment to someone new needs about 1.2 ada. What you don’t use stays yours." required />
      )}
      {wallet.phrase && way === 'in' && available === 0n && <small>Send USDCx and about 5 ada to your address below from any Cardano wallet, and it shows up here. Or press Request and have someone pay you in HydraX.</small>}
      {wallet.phrase && way === 'out' && <small>To send money to another Cardano wallet, use Pay.</small>}
      <Message message={message} />
      <button className="main" disabled={!!busy || !status.ready}>
        {busy ?? (way === 'in' ? 'Add money' : 'Withdraw')}
      </button>
      {!practice && <small>{way === 'in' ? 'With Hydra’s standard settings a deposit takes a little over an hour. After that, payments are instant.' : `A withdrawal settles on Cardano, usually within minutes.${wallet.phrase ? '' : ' If you withdraw part of your balance, your wallet asks twice.'}`}</small>}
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
