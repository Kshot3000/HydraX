import { useEffect, useRef, useState } from 'react'
import type { Head, Status } from '../core/api'
import { type Payout, type PayoutList, left, planPayout, readList, runPayout, shortOf, totalOf } from '../core/payout'
import { addSignatures } from '../core/tx'
import { type Utxo, formatAmount } from '../core/value'
import { exclusive, spending } from './exclusive'
import { rulesFor } from './Send'
import { savePayout, savedPayout } from './saved'
import { Message, type Say, useAction } from './ui'
import type { Wallet } from './wallets'

const STATES = { waiting: '', sending: 'Not confirmed', sent: 'Paid', unsure: 'Check this' }
const MAX_FILE = 200_000

/** Only one page at a time may work on a list, or two of them could each pay the next batch. */
async function alone(address: string, work: () => Promise<string>) {
  const done = await exclusive(`payout-${address}`, () => spending(address, work), false)
  if (done === null) throw new Error('This list is already being paid in another window')
}

export function PayList({ head, status, wallet, utxos, nameOf, practice }: { head: Head; status: Status; wallet: Wallet; utxos: Utxo[]; nameOf: (address: string) => string; practice: boolean }) {
  const [text, setText] = useState('')
  const [list, setList] = useState<PayoutList | null>(null)
  const [payout, setPayout] = useState<Payout | null>(() => (practice ? null : savedPayout(wallet.address)))
  const [message, say] = useState<Parameters<Say>[0]>(null)
  const { busy, run } = useAction(say)
  const gone = useRef(false)
  useEffect(() => {
    gone.current = false
    return () => void (gone.current = true)
  }, [])
  const rules = rulesFor(status)

  const review = (input: string) => {
    const read = readList(input, status.network, wallet.addresses)
    if (!read.rows.length && !read.problems.length) return say({ text: 'There are no payments in this list', bad: true })
    say(null)
    setList(read)
  }
  const open = async (file: File | undefined) => {
    if (!file) return
    if (file.size > MAX_FILE) return say({ text: 'That file is too large for a list of payments', bad: true })
    const input = await file.text()
    setText(input)
    review(input)
  }

  /** Starts the list, or goes on with the one that is kept. */
  const pay = (start?: () => Promise<Payout>) =>
    run('Checking', (progress) =>
      alone(wallet.address, async () => {
        const save = (p: Payout) => {
          if (!practice && !savePayout(wallet.address, p)) throw new Error('This browser doesn’t let HydraX keep the list, so nothing more is paid. Private windows do this.')
          setPayout(p)
        }
        // Another window may have gone further, so what it kept counts, not what this page remembers.
        const kept = practice ? payout : savedPayout(wallet.address)
        if (start && kept && left(kept).length) {
          setPayout(kept)
          throw new Error('Another list isn’t finished yet. Finish that one first.')
        }
        if (!start && !kept) {
          setPayout(null)
          throw new Error('This list was finished in another window. Your history shows the payments.')
        }
        const p = start ? await start() : kept!
        save(p)
        const end = await runPayout(p, {
          head,
          address: wallet.address,
          addresses: wallet.addresses,
          rules,
          sign: async (tx) => addSignatures(tx.hex, await wallet.sign(tx.hex)),
          save,
          progress,
          stopped: () => gone.current,
          ...(practice && { wait: 500 }),
        })
        if (!left(end).length) setText('')
        return 'done'
      }),
    )

  const close = () => {
    if (!practice) savePayout(wallet.address, null)
    setPayout(null)
    setList(null)
    setText('')
    say(null)
  }

  if (payout) {
    const todo = left(payout)
    const sent = payout.batches.filter((b) => b.state === 'sent').flatMap((b) => b.rows.map((i) => payout.rows[i]!))
    return (
      <div className="phone">
        <p role="status">
          <b>
            {sent.length} of {payout.rows.length} paid, {formatAmount(totalOf(sent))} USDCx
          </b>
        </p>
        <progress max={payout.rows.length} value={sent.length} />
        <ul className="list">
          {payout.batches.flatMap((b) =>
            b.rows.map((i) => (
              <li key={i}>
                <span>
                  {nameOf(payout.rows[i]!.address)}
                  <small>{b.state === 'sent' && b.cardano ? 'On its way to Cardano' : STATES[b.state]}</small>
                </span>
                <b>{formatAmount(payout.rows[i]!.amount)}</b>
              </li>
            )),
          )}
        </ul>
        <Message message={message} />
        {todo.length > 0 ? (
          <>
            <button type="button" className="main" disabled={!!busy || !status.ready} onClick={() => void pay()}>
              {busy ?? 'Continue'}
            </button>
            <small>{busy ? 'Keep this page open.' : 'It goes on where it stopped. Nobody is paid twice.'}</small>
            {!busy && todo.every((b) => b.state === 'waiting') && (
              <button type="button" className="quiet start" onClick={close}>
                Don’t pay the rest
              </button>
            )}
          </>
        ) : (
          <button type="button" className="main plain" onClick={close}>
            Done
          </button>
        )}
      </div>
    )
  }

  if (list) {
    const short = list.problems.length ? null : shortOf(utxos, list.rows, rules)
    const many = `${list.rows.length} ${list.rows.length === 1 ? 'payment' : 'payments'}`
    return (
      <div className="phone">
        <p>
          <b>
            {many}, {formatAmount(totalOf(list.rows))} USDCx
          </b>
        </p>
        {list.problems.length > 0 && (
          <div className="message bad">
            {list.problems.slice(0, 8).map((p, i) => (
              <p key={i}>{p.line ? `Line ${p.line}: ${p.text}` : p.text}</p>
            ))}
            {list.problems.length > 8 && <p>And {list.problems.length - 8} more</p>}
          </div>
        )}
        {list.repeated.length > 0 && <p className="message">On the list more than once: {list.repeated.map(nameOf).join(', ')}</p>}
        <ul className="list">
          {list.rows.map((r) => (
            <li key={r.line}>
              <span>{nameOf(r.address)}</span>
              <b>{formatAmount(r.amount)}</b>
            </li>
          ))}
        </ul>
        {short && <p className="message bad">{short}</p>}
        <Message message={message} />
        <button type="button" className="main" disabled={!!busy || !!short || list.problems.length > 0 || !status.ready} onClick={() => void pay(() => planPayout(head, list.rows))}>
          {busy ?? `Pay ${formatAmount(totalOf(list.rows))} USDCx`}
        </button>
        <small>People who use HydraX get it right away. The others get it in their Cardano wallet, usually within minutes.</small>
        <button type="button" className="quiet start" disabled={!!busy} onClick={() => setList(null)}>
          Change the list
        </button>
      </div>
    )
  }

  return (
    <form
      className="phone"
      onSubmit={(e) => {
        e.preventDefault()
        review(text)
      }}
    >
      <p>Put an address and an amount on each line, or paste two columns from a spreadsheet. You see everything before it is paid.</p>
      <textarea aria-label="Addresses and amounts" rows={5} spellCheck={false} placeholder={`${status.network === 'mainnet' ? 'addr1…' : 'addr_test1…'}, 12.50`} value={text} onChange={(e) => setText(e.target.value)} />
      <Message message={message} />
      <button className="main" disabled={!text.trim()}>
        Review
      </button>
      <label className="quiet file">
        Open a CSV file
        <input type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" onChange={(e) => (void open(e.target.files?.[0]), (e.target.value = ''))} />
      </label>
    </form>
  )
}
