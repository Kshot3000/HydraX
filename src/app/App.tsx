import { useCallback, useEffect, useMemo, useState } from 'react'
import { type Head, type Status, toJson } from '../core/api'
import type { Activity } from '../core/ledger'
import { USDCX } from '../core/network'
import { balance } from '../core/payments'
import { PracticeHead } from '../core/practiceHead'
import { formatAmount } from '../core/value'
import { Move } from './Move'
import { Pay } from './Pay'
import { Request } from './GetPaid'
import { liveHead } from './liveHead'
import { type PaymentRequest, readRequest, showNote } from './paymentLink'
import { Copy, type Say, shorten } from './ui'
import { useHead } from './useHead'
import { type Wallet, connectWallet, installedWallets, practicePeople, practiceWallet } from './wallets'

type Tab = 'pay' | 'request' | 'move'
const TABS: [Tab, string][] = [
  ['pay', 'Pay'],
  ['request', 'Get paid'],
  ['move', 'Add or withdraw'],
]

export function App() {
  const [practice, setPractice] = useState(__PRACTICE__ || new URLSearchParams(location.search).has('practice'))
  return practice ? <Practice leave={__PRACTICE__ ? null : () => setPractice(false)} /> : <Live practise={() => setPractice(true)} />
}

function Practice({ leave }: { leave: (() => void) | null }) {
  const { head, people, friends } = useMemo(() => {
    const head = new PracticeHead()
    // Sam has a Cardano wallet but has never used HydraX.
    return { head, people: practicePeople(head), friends: [practiceWallet('Sam', head)] }
  }, [])
  const [wallet, setWallet] = useState(people[0]!)
  return <Shell head={head} wallet={wallet} people={people} friends={friends} choose={setWallet} leave={leave} />
}

function Live({ practise }: { practise: () => void }) {
  const [wallet, setWallet] = useState<Wallet | null>(null)
  return <Shell head={liveHead} wallet={wallet} people={[]} choose={setWallet} leave={wallet && (() => setWallet(null))} practise={practise} />
}

interface ShellProps {
  head: Head
  wallet: Wallet | null
  people: Wallet[]
  friends?: Wallet[]
  choose: (w: Wallet) => void
  leave: (() => void) | null
  practise?: () => void
}

function Shell({ head, wallet, people, friends = [], choose, leave, practise }: ShellProps) {
  const { status, account, error, refresh } = useHead(head, wallet)
  const [tab, setTab] = useState<Tab>('pay')
  const [message, say] = useState<Parameters<Say>[0]>(null)
  const [toPay, setToPay] = useState<PaymentRequest | null>(null)
  const [asked, setAsked] = useState<Requests>(people.length ? {} : savedRequests)
  const network = status?.network

  // A payment link opens straight on the bill.
  useEffect(() => {
    if (!network) return
    const read = () => {
      try {
        const r = readRequest(location.hash, network)
        if (r) {
          setToPay(r)
          setTab('pay')
        }
      } catch (e) {
        say({ text: (e as Error).message, bad: true })
      }
    }
    read()
    addEventListener('hashchange', read)
    return () => removeEventListener('hashchange', read)
  }, [network])

  const clearRequest = useCallback(() => {
    setToPay(null)
    if (location.hash) history.replaceState(null, '', location.pathname + location.search)
  }, [])
  const others = people.filter((p) => p !== wallet)
  const contacts = [...others, ...friends].map(({ name, address }) => ({ name, address }))
  const problem = error ?? status?.problem

  return (
    <>
      <header>
        <h1>{__PRACTICE__ ? 'HydraX' : <a href="./">HydraX</a>}</h1>
        <p className={problem ? 'state bad' : 'state'}>{people.length ? 'Practice mode with play money' : (problem ?? (status ? `Hydra head open${network === 'preprod' ? ', test money only' : ''}` : 'Connecting'))}</p>
        {leave && (
          <button type="button" className="quiet" onClick={leave}>
            {people.length ? 'Leave practice' : 'Disconnect'}
          </button>
        )}
      </header>
      {wallet && people.length > 0 && (
        <nav className="people" aria-label="Whose wallet to look through">
          {people.map((p) => (
            <button type="button" key={p.address} aria-pressed={p === wallet} onClick={() => (choose(p), say(null))}>
              {p.name}
            </button>
          ))}
        </nav>
      )}
      {!wallet || !status ? (
        <Welcome status={status} problem={problem} request={toPay} choose={choose} practise={practise} />
      ) : (
        <main>
          <section className="purse">
            <h2>{people.length && wallet.name !== 'You' ? `${wallet.name} has` : 'You have'}</h2>
            <p className="balance">
              {account ? formatAmount(balance(account.utxos, USDCX[status.network])) : '…'} <span>USDCx</span>
            </p>
            <p className="ada">{account ? `and ${formatAmount(balance(account.utxos, 'lovelace'))} ada to send along with payments` : ' '}</p>
            <History activity={account?.activity} contacts={contacts} />
            <footer>
              <span title={wallet.address}>{shorten(wallet.address)}</span>
              <Copy text={wallet.address}>Copy address</Copy>
            </footer>
          </section>
          <section className="desk">
            <div className="tabs" role="group" aria-label="What to do">
              {TABS.map(([id, label]) => (
                <button type="button" key={id} aria-pressed={tab === id} onClick={() => (setTab(id), say(null))}>
                  {label}
                </button>
              ))}
            </div>
            <div role="status">{message && <p className={message.bad ? 'message bad' : 'message'}>{message.text}</p>}</div>
            {account && (
              <div key={wallet.address}>
                {tab === 'pay' && (
                  <Pay head={head} status={status} wallet={wallet} utxos={account.utxos} request={toPay} clearRequest={clearRequest} contacts={contacts} say={say} done={() => void refresh()} />
                )}
                {tab === 'request' && (
                  <Request
                    wallet={wallet}
                    activity={account.activity}
                    say={say}
                    request={asked[wallet.address] ?? null}
                    setRequest={(r) => {
                      const next = { ...asked, [wallet.address]: r }
                      setAsked(next)
                      if (!people.length) saveRequests(next)
                    }}
                    contacts={contacts}
                    tryAs={others.map((p) => ({
                      name: p.name === 'You' ? 'yourself' : p.name,
                      open: () => {
                        setToPay(asked[wallet.address] ?? null)
                        choose(p)
                        setTab('pay')
                      },
                    }))}
                  />
                )}
                {tab === 'move' && <Move head={head} status={status} wallet={wallet} account={account} say={say} done={() => void refresh()} />}
              </div>
            )}
          </section>
        </main>
      )}
      <Safety practice={people.length > 0} parties={status?.parties} />
    </>
  )
}

type Requests = Record<string, PaymentRequest | null>
const REQUESTS_KEY = 'hydrax-requests'

// An open request survives closing the page. Its address and amount are nothing the payer doesn't see.
function savedRequests(): Requests {
  try {
    const saved = JSON.parse(localStorage.getItem(REQUESTS_KEY) ?? '{}') as Requests
    return Object.fromEntries(Object.entries(saved).map(([k, r]) => [k, r && { ...r, amount: BigInt(r.amount) }]))
  } catch {
    return {}
  }
}
function saveRequests(requests: Requests) {
  try {
    localStorage.setItem(REQUESTS_KEY, toJson(requests))
  } catch {
    // Private windows can refuse. The request still works until the page closes.
  }
}

function History({ activity, contacts }: { activity: Activity[] | undefined; contacts: { name: string; address: string }[] }) {
  const nameOf = (address: string) => contacts.find((c) => c.address === address)?.name ?? shorten(address)
  const title = (a: Activity) => {
    if (a.kind === 'deposit') return 'Added from Cardano'
    if (a.kind === 'withdrawal') {
      const who = a.others.length ? `${nameOf(a.others[0]!)}, on Cardano` : 'Cardano'
      return a.pending ? `On its way to ${who}` : a.others.length ? who : 'Withdrawn to Cardano'
    }
    if (!a.others.length) return 'Unknown'
    return a.others.length === 1 ? nameOf(a.others[0]!) : `${a.others.length} people`
  }
  if (!activity) return null
  if (!activity.length) return <p className="none">Payments you make and receive show up here.</p>
  return (
    <ol className="history">
      {activity.map((a) => (
        <li key={a.id}>
          <span>
            {title(a)}
            <small>
              {new Date(a.time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
              {a.note && showNote(a.note) && ` · ${showNote(a.note)}`}
            </small>
          </span>
          <b className={a.amount > 0n ? 'in' : ''}>
            {a.amount > 0n && '+'}
            {a.amount === 0n ? `${formatAmount(a.lovelace)} ada` : formatAmount(a.amount)}
          </b>
        </li>
      ))}
    </ol>
  )
}

function Welcome({ status, problem, request, choose, practise }: { status: Status | null; problem?: string; request: PaymentRequest | null; choose: (w: Wallet) => void; practise?: () => void }) {
  const [failed, setFailed] = useState<string | null>(null)
  const [wallets, setWallets] = useState(installedWallets)
  // Wallet extensions can take a moment to appear.
  useEffect(() => {
    const t = setTimeout(() => setWallets(installedWallets()), 800)
    return () => clearTimeout(t)
  }, [])
  const connect = async (w: (typeof wallets)[number]) => {
    setFailed(null)
    try {
      choose(await connectWallet(w, status!.network))
    } catch (e) {
      setFailed((e as Error).message)
    }
  }
  return (
    <main className="welcome">
      <section className="purse">
        <h2 className="pitch">{request ? `Pay ${formatAmount(request.amount)} USDCx` : 'Digital dollars that move the moment you send them'}</h2>
        <p>{request ? request.note || 'Someone sent you a payment request.' : 'Pay anyone in USDCx, collect payments with a QR code, and move money back to Cardano when you like. Payments run in a Hydra head, so they cost no fee.'}</p>
      </section>
      <section className="desk">
        <h3>Connect your Cardano wallet</h3>
        {(failed ?? problem) && <p className="message bad">{failed ?? problem}</p>}
        <div className="wallets">
          {wallets.map((w) => (
            <button type="button" key={w.id} disabled={!status} onClick={() => void connect(w)}>
              {w.icon && <img src={w.icon} alt="" />}
              {w.name}
            </button>
          ))}
        </div>
        {!wallets.length && <p>No Cardano wallet was found in this browser. Install one, such as Lace or Eternl, and reload.</p>}
        {practise && (
          <button type="button" className="quiet" onClick={practise}>
            Try it with play money first
          </button>
        )}
      </section>
    </main>
  )
}

function Safety({ practice, parties }: { practice: boolean; parties?: number }) {
  return (
    <details className="safety">
      <summary>How your money is held</summary>
      <p>
        Only your wallet can sign payments from your balance. The balance itself sits in a Hydra head on Cardano, run by {practice || !parties ? 'a group of operators' : parties === 1 ? 'a single operator' : `${parties} operators`}. Every operator has to approve each change, so your
        money is safe as long as at least one of them is honest. If they all worked together, or there is only one, they could take it. If one goes offline, payments stop until it returns or the head is closed and everyone’s balance goes back to Cardano.
      </p>
      <p>Keep here what you’d carry in a wallet, not your savings.{practice && ' In practice mode the head is simulated in this page, and nothing touches Cardano.'}</p>
    </details>
  )
}
