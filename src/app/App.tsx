import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { renderSVG } from 'uqr'
import { type Head, type Status, toJson } from '../core/api'
import { USDCX } from '../core/network'
import { balance } from '../core/payments'
import { PracticeHead } from '../core/practiceHead'
import type { Bill } from '../core/till'
import { formatAmount } from '../core/value'
import { Ask, Done } from './Ask'
import { History } from './History'
import { Home, readAmount } from './Home'
import { Install, isInstalled } from './Install'
import { Move } from './Move'
import { Backup, PhoneWallet } from './Phone'
import { type Receipt, Send, rulesFor } from './Send'
import { PayList } from './PayList'
import { RepeatList, needsYou } from './Repeats'
import { PickShare } from './Shares'
import { AtTill, TillSetup } from './Till'
import { LeftOffers } from './LeftOffers'
import { liveHead } from './liveHead'
import { canHavePhoneWallet } from './phoneWallet'
import { type PaymentRequest, type TillLink, newRequest, payersOf, readRequest, readTill, requestLink, shareOf } from './paymentLink'
import { type Contact, type Requests, type Till, isBackedUp, saveContacts, saveRequests, saveTills, savedContacts, savedPayout, savedRequests, savedTills } from './saved'
import { Copy, Field, Top, shorten } from './ui'
import { WebsiteButton } from './Website'
import { Trade } from './Trade'
import { offerAddress } from '../core/trade'
import { useAdaBack } from './useAdaBack'
import { useRepeats } from './useRepeats'
import { useHead } from './useHead'
import { type Wallet, connectWallet, installedWallets, practiceOffers, practicePeople, practiceWallet } from './wallets'

// Waits for a pause in typing the note.
const TILL_DELAY = 250
const LOCK_AFTER = 5 * 60_000

export function App() {
  const [practice, setPractice] = useState(__PRACTICE__ || new URLSearchParams(location.search).has('practice'))
  return practice ? <Practice leave={__PRACTICE__ ? null : () => setPractice(false)} /> : <Live practise={() => setPractice(true)} />
}

function Practice({ leave }: { leave: (() => void) | null }) {
  const { head, people: made, friends } = useMemo(() => {
    const head = new PracticeHead()
    // Sam has a Cardano wallet but has never used HydraX.
    const people = practicePeople(head)
    void practiceOffers(people.at(-1)!, head)
    return { head, people, friends: [practiceWallet('Sam', head)] }
  }, [])
  const [phone, setPhone] = useState<Wallet | null>(null)
  const people = phone ? [...made, phone] : made
  const [wallet, setWallet] = useState(made[0]!)
  const addPhone = (w: Wallet) => {
    if (!head.has(w.address)) head.give(w.address, 'head', { lovelace: 6_000_000n, [USDCX.preprod]: 50_000_000n })
    if (!head.cardanoUtxos([w.address]).length) head.give(w.address, 'cardano', { lovelace: 3_000_000n, [USDCX.preprod]: 25_000_000n })
    setPhone(w)
    setWallet(w)
  }
  return <Shell head={head} wallet={wallet} people={people} friends={friends} choose={setWallet} leave={leave} addPhone={canHavePhoneWallet() ? addPhone : undefined} />
}

function Live({ practise }: { practise: () => void }) {
  const [wallet, setWallet] = useState<Wallet | null>(null)
  // A phone wallet left in the background locks itself.
  useEffect(() => {
    if (!wallet?.phrase) return
    let left = Date.now()
    const check = () => {
      if (document.hidden) left = Date.now()
      else if (Date.now() - left > LOCK_AFTER) setWallet(null)
    }
    document.addEventListener('visibilitychange', check)
    return () => document.removeEventListener('visibilitychange', check)
  }, [wallet])
  return <Shell head={liveHead} wallet={wallet} people={[]} choose={setWallet} leave={wallet && (() => setWallet(null))} practise={practise} />
}

interface ShellProps {
  head: Head
  wallet: Wallet | null
  /** Practice mode: everyone whose wallet can be used on this page. */
  people: Wallet[]
  friends?: Wallet[]
  choose: (w: Wallet) => void
  leave: (() => void) | null
  practise?: () => void
  /** Practice mode: use the real wallet on this phone, with play money. */
  addPhone?: (w: Wallet) => void
}

type View = 'home' | 'till' | 'send' | 'ask' | 'wallet' | 'paid'
const MAX_RECENT = 8
const MAX_OPEN_REQUESTS = 20

function Shell({ head, wallet, people, friends = [], choose, leave, practise, addPhone }: ShellProps) {
  const { status, account, error, refresh } = useHead(head, wallet)
  const practice = people.length > 0
  const repeats = useRepeats(head, practice ? people : wallet ? [wallet] : [], status && rulesFor(status), account, practice)
  // In practice mode everyone's app is open. A browser wallet would ask for every signature, so it's left alone.
  // This comes after the repeat payments, because whichever is first may spend the wallet's money.
  useAdaBack(head, practice ? people : wallet?.phrase ? [wallet] : [], status && rulesFor(status), account)
  const [view, setView] = useState<View>('home')
  const [amount, setAmount] = useState('')
  const [toPay, setToPay] = useState<PaymentRequest | null>(null)
  const [till, setTill] = useState<TillLink | null>(null)
  const [tills, setTills] = useState<Record<string, Till>>(practice ? {} : savedTills)
  const [atTill, setAtTill] = useState<'shown' | 'failed' | null>(null)
  const [linkProblem, setLinkProblem] = useState<string | null>(null)
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  const [requests, setRequests] = useState<Requests>(practice ? {} : savedRequests)
  const [asking, setAsking] = useState<{ ref: string; total: bigint | null } | null>(null)
  const [contacts, setContacts] = useState<Contact[]>(practice ? [] : savedContacts)
  const [backedUp, setBackedUp] = useState(false)
  const pushed = useRef(false)
  const network = status?.network

  // Each screen is a step in the browser's history, so a phone's back gesture returns here instead of leaving.
  const show = useCallback((next: View) => {
    if (!pushed.current) {
      try {
        history.pushState({ hydrax: true }, '')
        pushed.current = history.state?.hydrax === true
      } catch {}
    }
    setView(next)
    scrollTo(0, 0)
  }, [])
  const reset = useCallback(() => {
    setView('home')
    setToPay(null)
    setTill(null)
    setReceipt(null)
    setAsking(null)
  }, [])
  const home = useCallback(() => {
    if (pushed.current) return history.back()
    if (location.hash) history.replaceState(null, '', location.pathname + location.search)
    reset()
  }, [reset])
  useEffect(() => {
    const back = () => {
      if (!pushed.current) return
      pushed.current = false
      reset()
    }
    addEventListener('popstate', back)
    return () => removeEventListener('popstate', back)
  }, [reset])

  // A payment link opens straight on the bill, and a till sticker on whatever the shop is charging now.
  useEffect(() => {
    if (!network) return
    const read = () => {
      try {
        const r = readRequest(location.hash, network)
        const t = readTill(location.hash, network)
        if (!r && !t) return
        // Paid or not, going back shouldn't open the bill again.
        history.replaceState(null, '', location.pathname + location.search)
        setToPay(r)
        setTill(t)
        setLinkProblem(null)
        show(r ? 'send' : 'till')
      } catch (e) {
        setLinkProblem((e as Error).message)
      }
    }
    read()
    addEventListener('hashchange', read)
    return () => removeEventListener('hashchange', read)
  }, [network, show])

  // While a request is on the shop's screen, its till shows the same bill.
  const mine = (wallet && requests[wallet.address]) ?? []
  const shown = asking && mine.find((r) => r.ref === asking.ref)
  const myTill = wallet ? tills[wallet.address] : undefined
  const bill = myTill && view === 'ask' && shown && !shown.shares && !shown.repeat && payersOf(shown, account?.activity ?? []).length < shown.people ? shown : null
  const billText = bill && toJson(bill)
  const sending = useRef(Promise.resolve())
  useEffect(() => {
    if (!myTill || !bill) return
    let on = true
    const tell = (b: Bill | null) => (sending.current = sending.current.then(() => head.showAtTill(myTill.key, b)).then(() => on && b && setAtTill('shown'), () => on && b && setAtTill('failed')) as Promise<void>)
    const { amount, note, ref, people } = bill
    const timer = setTimeout(() => void tell({ amount, note, ref, people }), TILL_DELAY)
    return () => {
      on = false
      clearTimeout(timer)
      setAtTill(null)
      void tell(null)
    }
  }, [head, myTill, billText])

  const problem = error ?? status?.problem
  const state = practice ? 'Play money' : (problem ?? (status ? (network === 'preprod' ? 'Test money only' : null) : 'Connecting'))
  const header = (
    <header>
      <h1>
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <path d="M20 36V7M20 36C20 24 7 26 7 13M20 36c0-12 13-10 13-23" />
        </svg>
        {__PRACTICE__ || isInstalled() ? 'HydraX' : <a href="./">HydraX</a>}
      </h1>
      {state && !(problem && !wallet) && <p className={problem ? 'state bad' : 'state'}>{state}</p>}
      {wallet && practice && (
        <select
          aria-label="Whose wallet to use"
          value={wallet.address}
          onChange={(e) => {
            choose(people.find((p) => p.address === e.target.value)!)
            home()
          }}
        >
          {people.map((p) => (
            <option key={p.address} value={p.address}>
              {p.name === 'You' ? 'You (Alex)' : p.phrase ? p.name : `As ${p.name}`}
            </option>
          ))}
        </select>
      )}
    </header>
  )
  if (!wallet || !status)
    return (
      <>
        {header}
        <Welcome head={head} status={status} problem={linkProblem ?? problem} request={toPay} till={till} choose={choose} practise={practise} />
        <Safety practice={practice} parties={status?.parties} />
      </>
    )

  // To the other practice people, "You" needs a name of its own.
  const named: Contact[] = [...people.filter((p) => p !== wallet), ...friends, ...contacts].map(({ name, address }) => ({ name: name === 'You' ? 'Alex' : name, address }))
  const contract = offerAddress(status.network)
  const nameOf = (address: string) => [{ address: contract, name: 'Trade offer' }, ...named].find((c) => c.address === address)?.name ?? (till?.to === address ? till.name : shorten(address))
  const recent = [...new Set((account?.activity ?? []).flatMap((a) => a.others))].filter((a) => a !== contract && !wallet.addresses.includes(a) && !named.some((c) => c.address === a))
  const payable = [...named, ...recent.slice(0, MAX_RECENT).map((address) => ({ address, name: `addr…${address.slice(-4)}` }))]
  const held = account && balance(account.utxos, USDCX[status.network])
  const unpaid = mine.filter((r) => payersOf(r, account?.activity ?? []).length < r.people)
  // USDCx that someone sent to the phone wallet's address on Cardano.
  const waiting = !!wallet.phrase && !!account?.cardano && balance(account.cardano, USDCX[status.network]) > 0n
  const myRepeats = repeats.all[wallet.address] ?? []
  const due = myRepeats.filter((r) => needsYou(r, wallet, practice, repeats))
  const safe = !wallet.phrase || backedUp || isBackedUp(wallet.address)

  const keep = (list: PaymentRequest[]) => {
    const next = { ...requests, [wallet.address]: list.slice(0, MAX_OPEN_REQUESTS) }
    setRequests(next)
    if (!practice) saveRequests(next)
  }
  // The address comes from the sticker, whatever the server says.
  const payTill = (b: Omit<Bill, 'people'> & { people?: number }) => {
    setToPay({ people: 1, ...b, to: till!.to })
    show('send')
  }
  const base = `${location.origin}${location.pathname}${practice && !__PRACTICE__ ? '?practice' : ''}`
  const ask = (split: number) => {
    const total = readAmount(amount)
    const r = { ...newRequest(wallet.address, shareOf(total, split), '', Math.max(split - 1, 1)), split }
    keep([r, ...unpaid])
    setAsking({ ref: r.ref, total })
    setAmount('')
    show('ask')
  }

  return (
    <div className={`app at-${view}`}>
      <main>
        {(view === 'home' || view === 'wallet') && header}
        {(view === 'home' || view === 'wallet') && (
          <Home amount={amount} setAmount={setAmount} held={held} ready={status.ready} pay={() => (till ? payTill(newRequest(till.to, readAmount(amount), '')) : show('send'))} payOnly={!!till} ask={() => ask(1)} split={() => ask(2)} add={() => show('wallet')}>
            <button type="button" className="purse" onClick={() => show('wallet')}>
              <span>Balance</span>
              <b>{held === null ? '…' : formatAmount(held)}</b>
            </button>
            {linkProblem && <p className="message bad">{linkProblem}</p>}
            {till && <p className="to">To {nameOf(till.to)}</p>}
            {!till && due[0] && (
              <button type="button" className="open" onClick={() => show('wallet')}>
                {due.length > 1 ? `${due.length} repeat payments are due` : `${formatAmount(due[0].amount)} to ${nameOf(due[0].to)} is due`}
              </button>
            )}
            {!till && !due[0] && !safe && !!held && !unpaid[0] && !waiting && (
              <button type="button" className="open" onClick={() => show('wallet')}>
                Back up your wallet
              </button>
            )}
            {!till && !due[0] && waiting && !unpaid[0] && (
              <button type="button" className="open" onClick={() => show('wallet')}>
                Add {formatAmount(balance(account.cardano!, USDCX[status.network]))} from Cardano
              </button>
            )}
            {!till && !due[0] && unpaid[0] && (
              <button type="button" className="open" onClick={() => (setAsking({ ref: unpaid[0]!.ref, total: null }), show('ask'))}>
                {unpaid[0].note || 'Your request'}: {payersOf(unpaid[0], account?.activity ?? []).length} of {unpaid[0].people} paid
              </button>
            )}
          </Home>
        )}
        {view === 'till' && till && <AtTill head={head} till={till} open={payTill} type={() => setView('home')} back={home} />}
        {view === 'send' && toPay?.shares && <PickShare head={head} request={toPay} asker={nameOf(toPay.to)} pick={setToPay} back={home} />}
        {view === 'send' && account && !toPay?.shares && (
          <Send
            key={toPay?.ref}
            head={head}
            status={status}
            wallet={wallet}
            utxos={account.utxos}
            amount={readAmount(amount)}
            request={toPay}
            repeats={repeats}
            people={payable}
            nameOf={nameOf}
            back={home}
            done={(r) => {
              setReceipt(r)
              setAmount('')
              setView('paid')
              void refresh()
            }}
          />
        )}
        {view === 'paid' && receipt && (
          <Done amount={receipt.amount} title={receipt.title} detail={receipt.detail} close={home}>
            {receipt.stranger && !practice && (
              <SaveName
                save={(name) => {
                  const next = [...contacts, { name, address: receipt.stranger! }]
                  setContacts(next)
                  saveContacts(next)
                }}
              />
            )}
          </Done>
        )}
        {view === 'ask' && shown && (
          <Ask
            request={shown}
            total={asking.total}
            change={(r) => keep(mine.map((x) => (x.ref === r.ref ? r : x)))}
            activity={account?.activity ?? []}
            nameOf={nameOf}
            names={named.map((c) => c.name)}
            back={home}
            base={base}
            atTill={atTill}
            tryAs={people
              .filter((p) => p !== wallet)
              .map((p) => ({
                name: p.name === 'You' ? 'Alex' : p.name,
                open: () => {
                  setToPay(shown)
                  choose(p)
                  show('send')
                },
              }))}
          />
        )}
      </main>
      <aside>
        <Top title={practice && wallet.name !== 'You' ? `${wallet.name}’s money` : 'Your money'} back={home} />
        <p className="balance">
          {held === null ? '…' : formatAmount(held)} <span>USDCx</span>
        </p>
        <p className="ada">{account && `${formatAmount(balance(account.utxos, 'lovelace'))} ada to send along with payments`}</p>
        {(practice || wallet.phrase) && <p className="ada">Ada that comes with a payment goes back to the payer once you have enough.</p>}
        {!practice && <LeftOffers key={`left ${wallet.address}`} head={head} status={status} wallet={wallet} account={account} done={() => void refresh()} />}
        {wallet.phrase && (
          <>
            <details className="move" key={wallet.address} open={!safe}>
              <summary>{safe ? 'Recovery phrase' : 'Back up your wallet'}</summary>
              <Backup wallet={wallet} saved={safe} done={() => setBackedUp(true)} />
            </details>
          </>
        )}
        {account && (
          <details className="move" open={waiting || !!account.deposits.length}>
            <summary>{waiting ? `${formatAmount(balance(account.cardano!, USDCX[status.network]))} USDCx to add from Cardano` : 'Add or withdraw'}</summary>
            <Move key={wallet.address} head={head} status={status} wallet={wallet} account={account} done={() => void refresh()} />
          </details>
        )}
        {myRepeats.length > 0 && (
          <details className="move" key={`repeats ${wallet.address}`} open={due.length > 0}>
            <summary>Repeat payments</summary>
            <RepeatList repeats={repeats} wallet={wallet} nameOf={nameOf} practice={practice} refresh={() => void refresh()} />
          </details>
        )}
        {account && (
          <details className="move" key={`trade ${wallet.address}`}>
            <summary>Trade USDCx and ada</summary>
            <Trade head={head} status={status} wallet={wallet} account={account} nameOf={nameOf} done={() => void refresh()} />
          </details>
        )}
        {account && (
          <details className="move" key={`list ${wallet.address}`} open={!practice && !!savedPayout(wallet.address)}>
            <summary>Pay a list of people</summary>
            <PayList head={head} status={status} wallet={wallet} utxos={account.utxos} nameOf={nameOf} practice={practice} />
          </details>
        )}
        <details className="move" key={`till ${wallet.address}`}>
          <summary>{myTill ? `Your till: ${myTill.name}` : 'Take payments in a shop'}</summary>
          <TillSetup
            till={myTill}
            address={wallet.address}
            base={base}
            change={(t) => {
              const { [wallet.address]: _, ...rest } = tills
              const next = t ? { ...rest, [wallet.address]: t } : rest
              setTills(next)
              if (!practice) saveTills(next)
            }}
          />
        </details>
        <details className="move" key={`web ${wallet.address}`}>
          <summary>Take payments on a website</summary>
          <WebsiteButton address={wallet.address} base={base} practice={practice} />
        </details>
        <Install />
        <History head={head} wallet={wallet} activity={account?.activity} nameOf={nameOf} money={practice ? 'practice' : status.network} />
        <p className="mine">
          <span title={wallet.address}>{shorten(wallet.address)}</span>
          <Copy text={wallet.address}>Copy address</Copy>
          {leave && (
            <button type="button" className="quiet" onClick={() => (home(), leave())}>
              {practice ? 'Leave practice' : wallet.phrase ? 'Lock' : 'Disconnect'}
            </button>
          )}
        </p>
        {addPhone && !people.some((p) => p.phrase) && (
          <details className="move">
            <summary>Try the wallet on this phone</summary>
            <PhoneWallet
              head={head}
              network={status.network}
              open={(w) => {
                addPhone(w)
                home()
              }}
            />
          </details>
        )}
        <Safety practice={practice} parties={status.parties} />
      </aside>
    </div>
  )
}

function SaveName({ save }: { save: (name: string) => void }) {
  const [name, setName] = useState('')
  const [saved, setSaved] = useState(false)
  if (saved) return <p>Saved as {name}</p>
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        save(name.trim())
        setSaved(true)
      }}
    >
      <Field id="save-name" label="Pay them by name next time" placeholder="Their name" maxLength={30} value={name} onChange={(e) => setName(e.target.value)} suffix={<button className="quiet" disabled={!name.trim()}>Save</button>} />
    </form>
  )
}

function Welcome({ head, status, problem, request, till, choose, practise }: { head: Head; status: Status | null; problem?: string; request: PaymentRequest | null; till: TillLink | null; choose: (w: Wallet) => void; practise?: () => void }) {
  const [failed, setFailed] = useState<string | null>(null)
  const [wallets, setWallets] = useState(installedWallets)
  // Wallet extensions can take a moment to appear.
  useEffect(() => {
    const t = setTimeout(() => setWallets(installedWallets()), 800)
    return () => clearTimeout(t)
  }, [])
  const phone = canHavePhoneWallet()
  // At a computer, the wallet is usually on the phone.
  const code = useMemo(() => (request && matchMedia('(hover: hover) and (pointer: fine)').matches ? renderSVG(requestLink(request, `${location.origin}${location.pathname}`), { border: 2 }) : null), [request])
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
      <h2>{request ? (request.shares ? 'Pay your share' : `Pay ${formatAmount(request.amount)} USDCx${request.repeat ? ` every ${request.repeat.every}` : ''}`) : till ? `Pay ${till.name}` : 'Pay anyone in USDCx, right away'}</h2>
      <p>{request ? request.note || 'Someone sent you a payment request.' : till ? 'Open your wallet to see the bill.' : 'Pay, split bills and get paid with no payment fee.'}</p>
      {code && (
        <section>
          <div className="qr" role="img" aria-label="QR code of this payment request" dangerouslySetInnerHTML={{ __html: code }} />
          <p>Scan this with your phone to pay there, or open your wallet here.</p>
        </section>
      )}
      <section>
        {(failed ?? problem) && <p className="message bad">{failed ?? problem}</p>}
        {phone && <PhoneWallet head={head} network={status?.network} open={choose} />}
        {(!phone || wallets.length > 0) && <h3>{phone ? 'Or connect a Cardano wallet' : 'Connect your Cardano wallet'}</h3>}
        <div className="wallets">
          {wallets.map((w) => (
            <button type="button" key={w.id} disabled={!status} onClick={() => void connect(w)}>
              {w.icon && <img src={w.icon} alt="" />}
              {w.name}
            </button>
          ))}
        </div>
        {!phone && !wallets.length && <p>No Cardano wallet was found in this browser. Install one, such as Lace or Eternl, and reload.</p>}
        {practise && (
          <button type="button" className="main plain" onClick={practise}>
            Try it with play money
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
