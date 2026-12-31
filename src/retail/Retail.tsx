import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import { PhoneWallet } from '../app/Phone'
import { rulesFor } from '../app/Send'
import { liveHead } from '../app/liveHead'
import { canHavePhoneWallet } from '../app/phoneWallet'
import { read, write } from '../app/saved'
import { Field, Message, type Say, useAction } from '../app/ui'
import { useAutoLock } from '../app/useAutoLock'
import { type Wallet, connectWallet, installedWallets } from '../app/wallets'
import type { Head, Status } from '../core/api'
import type { Chain, Desk } from '../core/shops'
import { newTillKey } from '../core/till'
import { Customer } from './Customer'
import { Office } from './Office'
import { Register } from './Register'
import { type RegisterLink, readRegisterLink } from './links'
import { liveDesk } from './liveDesk'
import { type PracticeChain, practiceChain, startRush } from './practice'

const here = (page: string) => new URL(page, location.href.replace(/[?#].*/, '')).href
const REGISTER = 'hydrax-register'
/** The keys of chains made in this browser, by the wallet that owns them. */
const CHAINS = 'hydrax-chains'

export function Retail() {
  const [practice, setPractice] = useState(new URLSearchParams(location.search).has('practice'))
  return practice ? <Practice /> : <Live practise={() => setPractice(true)} />
}

const Header = ({ state, bad, children }: { state?: string | null; bad?: boolean; children?: React.ReactNode }) => (
  <header>
    <h1>
      <svg viewBox="0 0 40 40" aria-hidden="true"><path d="M20 36V7M20 36C20 24 7 26 7 13M20 36c0-12 13-10 13-23" /></svg>
      <a href="./">HydraX</a>
      <span>Retail</span>
    </h1>
    {children}
    {state && <p className={bad ? 'state bad' : 'state'}>{state}</p>}
  </header>
)

function Practice() {
  const [p, setP] = useState<PracticeChain | null>(null)
  const [chain, setChain] = useState<Chain | null>(null)
  const [view, setView] = useState<'register' | 'office'>(location.hash === '#office' ? 'office' : 'register')
  const [phone, setPhone] = useState(false)
  const [rate, setRate] = useState<number | null>(null)
  const latest = useRef<Chain | null>(null)
  latest.current = chain
  const stop = useRef<(() => void) | null>(null)
  useEffect(() => {
    // Lets the page show itself before it signs and checks what opens the registers.
    const t = setTimeout(() => void practiceChain().then((made) => (setP(made), setChain(made.chain))), 30)
    return () => (clearTimeout(t), stop.current?.())
  }, [])
  const desk = useMemo(() => p?.head.desk(p.registerKey), [p])
  if (!p || !chain || !desk)
    return (
      <>
        <Header state="Play money" />
        <p className="starting" role="status">Opening 116 registers</p>
      </>
    )
  const rules = rulesFor(p.status)
  const store = chain.stores[0]!
  const mine: Chain = { ...chain, stores: [{ ...store, registers: store.registers.slice(0, 1) }] }
  const toggle = () => {
    if (stop.current) {
      stop.current()
      stop.current = null
      setRate(null)
    } else {
      setRate(0)
      stop.current = startRush(p, () => latest.current!, setRate)
    }
  }
  return (
    <>
      <Header state="Play money">
        <nav className="switch" aria-label="Which screen">
          <button type="button" aria-pressed={view === 'register'} onClick={() => setView('register')}>Register</button>
          <button type="button" aria-pressed={view === 'office'} onClick={() => (setView('office'), setPhone(false))}>Head office</button>
        </nav>
      </Header>
      <main className={`shop ${view}${phone ? ' on-phone' : ''}`}>
        <div className="screen" hidden={view !== 'register'}>
          <Register head={p.head} desk={desk} registerKey={p.registerKey} chain={mine} rules={rules} network="preprod" money="practice" appBase={here('app.html?practice')} online asCustomer={() => setPhone(true)} />
        </div>
        {view === 'register' && (
          <aside className="customer">
            <Customer head={p.head} status={p.status} rules={rules} wallet={p.customer} register={store.registers[0]!.id} owner={chain.owner} shop={chain.name} back={phone ? () => setPhone(false) : undefined} />
            <p className="caption">Stands in for a customer’s phone. In a store, they tap a sticker or scan the code with their own.</p>
          </aside>
        )}
        {view === 'office' && (
          <div className="screen">
            <Office head={p.head} desk={p.desk} chain={chain} setChain={setChain} chainKey={p.chainKey} wallet={p.office} status={p.status} rules={rules} base={here('retail.html')} online practice={{ busy: rate !== null, rate: rate ?? 0, toggle }} />
          </div>
        )}
      </main>
    </>
  )
}

/** Asks again now and then, so a closed or restarted head shows by itself. */
function useStatus() {
  const [status, setStatus] = useState<Status | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    const look = () => liveHead.status().then((s) => (setStatus((was) => (JSON.stringify([was?.ready, was?.problem, was?.empty]) === JSON.stringify([s.ready, s.problem, s.empty]) ? was : s)), setProblem(s.problem ?? null)), (e: Error) => setProblem(e.message))
    void look()
    const t = setInterval(look, 10_000)
    return () => clearInterval(t)
  }, [])
  return { status, problem }
}

/** A chain or register as its server knows it. */
function useDesk(key: string | null) {
  const desk = useMemo(() => (key ? liveDesk(key) : null), [key])
  const [chain, setChain] = useState<Chain | null | undefined>(undefined)
  const [online, setOnline] = useState(true)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    if (!desk) return
    setChain(undefined)
    const load = () => desk.chain().then((c) => (setChain(c), setProblem(null)), (e: Error) => setProblem(e.message))
    void load()
    // Head office may have changed prices meanwhile.
    const timer = setInterval(load, 60_000)
    const stop = desk.follow(() => {}, (yes) => (setOnline(yes), yes && void load()))
    return () => (clearInterval(timer), stop())
  }, [desk])
  return { desk, chain, setChain, online, problem }
}

function Live({ practise }: { practise: () => void }) {
  const { status, problem } = useStatus()
  const [register, setRegister] = useState<RegisterLink | null>(() => read<RegisterLink | null>(REGISTER, null))
  const [wrong, setWrong] = useState<string | null>(null)
  const [wallet, setWallet] = useState<Wallet | null>(null)
  useAutoLock(wallet, () => setWallet(null))
  useEffect(() => {
    if (!status) return
    const look = () => {
      try {
        const link = readRegisterLink(location.hash, status.network)
        if (!link) return
        write(REGISTER, link)
        setRegister(link)
        // The key shouldn't stay in the address bar.
        history.replaceState(null, '', location.pathname + location.search)
      } catch (e) {
        setWrong((e as Error).message)
      }
    }
    look()
    addEventListener('hashchange', look)
    return () => removeEventListener('hashchange', look)
  }, [status?.network])
  const state = problem ?? (status ? (status.network === 'preprod' ? 'Test money only' : null) : 'Connecting')
  const header = <Header state={state} bad={!!problem} />
  if (register && status)
    return (
      <>
        {header}
        <LiveRegister link={register} status={status} forget={() => (write(REGISTER, null), setRegister(null))} />
      </>
    )
  if (wallet && status)
    return (
      <>
        {header}
        <LiveOffice key={wallet.address} wallet={wallet} status={status} />
      </>
    )
  return (
    <>
      {header}
      <main className="welcome">
        <h2>Take USDCx in every store</h2>
        <p>Open head office with the wallet that should receive the money. Registers need no wallet: scan their code from head office with the tablet or phone that becomes one.</p>
        {wrong && <p className="message bad">{wrong}</p>}
        <Wallets head={liveHead} status={status} open={setWallet} />
        <button type="button" className="main plain" onClick={practise}>Try it with play money</button>
      </main>
    </>
  )
}

function Wallets({ head, status, open }: { head: Head; status: Status | null; open: (w: Wallet) => void }) {
  const [wallets, setWallets] = useState(installedWallets)
  const [message, say] = useState<Parameters<Say>[0]>(null)
  const { busy, run } = useAction(say)
  useEffect(() => {
    const t = setTimeout(() => setWallets(installedWallets()), 800)
    return () => clearTimeout(t)
  }, [])
  return (
    <section>
      {canHavePhoneWallet() && <PhoneWallet head={head} network={status?.network} open={open} />}
      <div className="wallets">
        {wallets.map((w) => (
          <button type="button" key={w.id} disabled={!status || !!busy} onClick={() => void run('Connecting', async () => open(await connectWallet(w, status!.network)))}>
            {w.icon && <img src={w.icon} alt="" />}
            {w.name}
          </button>
        ))}
      </div>
      <Message message={message} />
    </section>
  )
}

function LiveRegister({ link, status, forget }: { link: RegisterLink; status: Status; forget: () => void }) {
  const { desk, chain, online, problem } = useDesk(link.key)
  if (!desk || !chain || chain.owner !== link.owner)
    return (
      <main className="welcome">
        <h2>{link.chain}</h2>
        {chain === undefined ? <p role="status">{problem ?? 'Opening this register'}</p> : <p className="message bad">{chain ? 'The server says this money should go to someone else, so nothing can be sold here. Tell head office.' : 'Head office has removed this register.'}</p>}
        <button type="button" className="main plain" onClick={forget}>Stop using this device as a register</button>
      </main>
    )
  return (
    <main className="shop register alone">
      <div className="screen">
        <Register head={liveHead} desk={desk} registerKey={link.key} chain={chain} rules={rulesFor(status)} network={status.network} money={status.network} appBase={here('app.html')} online={online && status.ready} forget={forget} />
      </div>
    </main>
  )
}

function LiveOffice({ wallet, status }: { wallet: Wallet; status: Status }) {
  const [key, setKey] = useState<string | null>(() => read<Record<string, string>>(CHAINS, {})[wallet.address] ?? null)
  const { desk, chain, setChain, online, problem } = useDesk(key)
  if (key && desk && chain && chain.owner === wallet.address)
    return (
      <main className="shop office alone">
        <div className="screen">
          <Office head={liveHead} desk={desk} chain={chain} setChain={setChain} chainKey={key} wallet={wallet} status={status} rules={rulesFor(status)} base={here('retail.html')} online={online} />
        </div>
      </main>
    )
  const keep = (k: string) => {
    write(CHAINS, { ...read<Record<string, string>>(CHAINS, {}), [wallet.address]: k })
    setKey(k)
  }
  return (
    <main className="welcome">
      {key && chain === undefined ? (
        <p role="status">{problem ?? 'Opening head office'}</p>
      ) : (
        <Start wallet={wallet} keep={keep} other={!!chain} missing={!!key && chain === null} />
      )}
    </main>
  )
}

/** A new chain, or one whose key was made in another browser. */
function Start({ wallet, keep, other, missing }: { wallet: Wallet; keep: (key: string) => void; other: boolean; missing: boolean }) {
  const [name, setName] = useState('')
  const [key, setKey] = useState('')
  const [message, say] = useState<Parameters<Say>[0]>(other ? { text: 'That chain belongs to another wallet. Connect that one, or start a new chain.', bad: true } : missing ? { text: 'This server doesn’t know your chain’s key. Start it here, or use another key.', bad: true } : null)
  const { busy, run } = useAction(say)
  const create = (e: FormEvent) => {
    e.preventDefault()
    void run('Setting up', async () => {
      const fresh = newTillKey()
      const desk: Desk = liveDesk(fresh)
      await desk.save({ name: name.trim(), owner: wallet.address, stores: [], items: [], next: 0 })
      keep(fresh)
    })
  }
  const open = (e: FormEvent) => {
    e.preventDefault()
    void run('Opening', async () => {
      const k = key.trim().toLowerCase()
      const found = /^[0-9a-f]{32}$/.test(k) && (await liveDesk(k).chain())
      if (!found) throw new Error('This key opens no chain on this server')
      if (found.owner !== wallet.address) throw new Error('That chain belongs to another wallet')
      keep(k)
    })
  }
  return (
    <>
      <h2>Set up your chain</h2>
      <p>All sales go to the wallet you just opened. Only it can empty the registers.</p>
      <Message message={message} />
      <form className="phone" onSubmit={create}>
        <Field id="chain-name" label="Name customers see" placeholder="Lantern Market" maxLength={30} required value={name} onChange={(e) => setName(e.target.value)} />
        <button className="main" disabled={!!busy}>{busy ?? 'Start'}</button>
      </form>
      <details className="move">
        <summary>I already have a chain</summary>
        <form onSubmit={open}>
          <Field id="chain-key" label="Your chain’s key" required value={key} onChange={(e) => setKey(e.target.value)} hint="In head office on your other computer, under Connect." />
          <button className="main plain" disabled={!!busy}>Open</button>
        </form>
      </details>
    </>
  )
}
