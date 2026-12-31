import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { renderSVG } from 'uqr'
import { spending } from '../app/exclusive'
import { Copy, Field, Message, type Say, useAction } from '../app/ui'
import type { Wallet } from '../app/wallets'
import type { Head, Status } from '../core/api'
import { DRAWERS_AT_ONCE, after, buildCollect, buildCollectOnCardano, buildFloats, buildOpen, drawerAddress, drawerDatum } from '../core/drawer'
import { type Rules, balance } from '../core/payments'
import { hookSecret, newRegister, registerKey } from '../core/registerKeys'
import { type StoreRow, readItems, readStores, readTax } from '../core/shopLists'
import { type Chain, type Charge, type Desk, type Item, type Store, type Summary, type Totals, addTo, receivedOf, sum } from '../core/shops'
import { type UnsignedTx, addSignatures } from '../core/tx'
import { type Utxo, amountOf, formatAmount, parseAmount } from '../core/value'
import { registerLink } from './links'
import { startLights } from './lights'

interface Props {
  head: Head
  desk: Desk
  chain: Chain
  setChain: (c: Chain) => void
  /** The key that opens the whole chain. */
  chainKey: string
  wallet: Wallet
  status: Status
  rules: Rules
  /** Where a register opens. */
  base: string
  online: boolean
  practice?: { busy: boolean; rate: number; toggle: () => void }
}

// The whole list is sent each time, so a large chain asks less often.
const drawersEvery = (registers: number) => (registers > 200 ? 4_000 : 1_000)
const SALES_EVERY = 30_000
const FEED = 14
const FLOATS_AT_ONCE = 40
const midnight = () => new Date().setHours(0, 0, 0, 0)
const none = (): Totals => ({ count: 0, sales: 0n, tax: 0n, refunds: 0n })
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
const groupsOf = <T,>(all: T[], size: number) => Array.from({ length: Math.ceil(all.length / size) }, (_, i) => all.slice(i * size, i * size + size))

export function Office(props: Props) {
  const { desk, chain, status, rules, online, practice } = props
  const [view, setView] = useState<'live' | 'stores' | 'items' | 'connect'>('live')
  const [sales, setSales] = useState<Summary | null>(null)
  const [drawers, setDrawers] = useState<Utxo[] | null>(null)
  const [feed, setFeed] = useState<Charge[]>([])
  const [problem, setProblem] = useState<string | null>(null)
  const lights = useRef<ReturnType<typeof startLights> | null>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const place = useMemo(() => new Map(chain.stores.map((s, i) => [s.id, i])), [chain.stores])
  const where = useRef(place)
  where.current = place

  const loadDrawers = useCallback(() => desk.drawers().then(setDrawers, () => {}), [desk])
  /** Sales that were heard about, but aren't in the totals yet. */
  const fresh = useRef<Charge[]>([])
  const counted = useRef(new Set<string>())
  const load = useCallback(async () => {
    try {
      const before = fresh.current.length
      const s = await desk.sales(midnight(), Date.now() + 60_000)
      fresh.current = fresh.current.slice(before)
      setSales(s)
      setFeed(s.recent.slice(0, FEED))
      setProblem(null)
    } catch (e) {
      setProblem((e as Error).message)
    }
  }, [desk])

  // Sales come in faster than a page can be drawn, so they're added up and shown a few times a second.
  useEffect(() => {
    let refunded = false
    const show = () => {
      if (refunded) void load()
      refunded = false
      if (!fresh.current.length) return
      const news = fresh.current
      fresh.current = []
      setSales((s) => {
        if (!s) return s
        const next = { ...s, stores: { ...s.stores }, registers: { ...s.registers } }
        for (const c of news) {
          addTo(next, c)
          addTo((next.stores[c.store] = { ...(next.stores[c.store] ?? none()) }), c)
        }
        return next
      })
      setFeed((f) => [...news.reverse(), ...f].slice(0, FEED))
    }
    void load()
    void loadDrawers()
    const timers = [setInterval(show, 200), setInterval(loadDrawers, drawersEvery(registers)), setInterval(() => void load(), SALES_EVERY)]
    const stop = desk.follow(
      (e) => {
        if (e.type === 'charge.refunded') refunded = true
        if (e.type !== 'charge.paid' || counted.current.has(e.charge.id)) return
        counted.current.add(e.charge.id)
        fresh.current.push({ ...e.charge })
        lights.current?.sale(where.current.get(e.charge.store) ?? 0)
      },
      (yes) => yes && void load(),
    )
    return () => {
      timers.forEach(clearInterval)
      stop()
    }
  }, [desk, load, loadDrawers])

  useEffect(() => {
    if (view !== 'live' || !canvas.current) return
    const l = startLights(canvas.current, chain.stores.length)
    lights.current = l
    return () => {
      lights.current = null
      l.stop()
    }
  }, [view, chain.stores.length])

  const registers = chain.stores.reduce((n, s) => n + s.registers.length, 0)
  const inside = drawers && sum(drawers, (d) => amountOf(d.value, rules.token))
  const [whole, cents] = formatAmount(sales?.sales ?? 0n).split('.') as [string, string]
  const nameOf = (c: Charge) => chain.stores[place.get(c.store) ?? -1]

  return (
    <div className="office">
      <div className="bar">
        <div>
          <b>{chain.name}</b>
          <small>Head office</small>
        </div>
        {!online && <p className="state bad">No connection to the server</p>}
        <nav aria-label="Head office">
          {(['live', 'stores', 'items', 'connect'] as const).map((v) => (
            <button type="button" key={v} aria-pressed={view === v} onClick={() => setView(v)}>
              {{ live: 'Live', stores: 'Stores', items: 'Items', connect: 'Connect' }[v]}
            </button>
          ))}
        </nav>
      </div>
      {view === 'live' && (
        <>
          <section className="sky">
            <canvas ref={canvas} aria-hidden="true" />
            <div className="total">
              <p>Taken today</p>
              <strong>{whole}<span>.{cents.slice(0, 2)}</span></strong>
              <p>USDCx from {plural(sales?.count ?? 0, 'sale')} in {plural(chain.stores.length, 'store')}</p>
              {practice && (
                <button type="button" className="main" onClick={practice.toggle}>
                  {practice.busy ? 'Stop the rush' : 'Start a rush hour'}
                </button>
              )}
              {practice && <small>{practice.busy ? `${practice.rate} sales a second, each one signed and checked on this device` : `All ${registers} registers sell at once, with play money.`}</small>}
            </div>
          </section>
          {problem && <p className="message bad">{problem}</p>}
          <div className="facts">
            <Fact name="In the drawers" value={inside === null ? '…' : formatAmount(inside)} />
            <Fact name="Average sale" value={formatAmount(sales?.count ? round(sales.sales / BigInt(sales.count)) : 0n)} />
            <Fact name="Sales tax" value={formatAmount(sales?.tax ?? 0n)} />
            <Fact name="Refunds" value={formatAmount(sales?.refunds ?? 0n)} />
          </div>
          <Collect {...props} drawers={drawers} reload={loadDrawers} />
          <div className="columns">
            <section>
              <h2>Stores</h2>
              <StoreTotals stores={chain.stores} totals={sales?.stores ?? {}} />
            </section>
            <section>
              <h2>Latest sales</h2>
              <ul className="rows feed">
                {feed.map((c) => (
                  <li key={c.id}>
                    <span>
                      {nameOf(c)?.name ?? 'A closed store'}
                      <small>{nameOf(c)?.registers.find((r) => r.id === c.register)?.name}{c.lines && `, ${c.lines.map((l) => l.name).join(', ')}`}</small>
                    </span>
                    <b>{formatAmount(receivedOf(c))}</b>
                  </li>
                ))}
                {!feed.length && <li className="none">Sales show here the moment they’re paid.</li>}
              </ul>
            </section>
          </div>
          <Export desk={desk} />
        </>
      )}
      {view === 'stores' && <Stores {...props} drawers={drawers} reload={loadDrawers} />}
      {view === 'items' && <Items {...props} />}
      {view === 'connect' && <Connect {...props} live={status.mode === 'live'} />}
    </div>
  )
}

const CENT = 10_000n
const round = (n: bigint) => ((n + CENT / 2n) / CENT) * CENT

const Fact = ({ name, value }: { name: string; value: string }) => (
  <div>
    <p>{name}</p>
    <b>{value}</b>
  </div>
)

function StoreTotals({ stores, totals }: { stores: Store[]; totals: Record<string, Totals> }) {
  const [all, setAll] = useState(false)
  const sorted = useMemo(() => [...stores].sort((a, b) => Number((totals[b.id]?.sales ?? 0n) - (totals[a.id]?.sales ?? 0n))), [stores, totals])
  const most = Number(totals[sorted[0]?.id ?? '']?.sales ?? 0n) || 1
  return (
    <>
      <ul className="rows bars">
        {sorted.slice(0, all ? 500 : 10).map((s) => {
          const t = totals[s.id] ?? none()
          return (
            <li key={s.id}>
              <i style={{ width: `${(Number(t.sales) / most) * 100}%` }} />
              <span>{s.name}</span>
              <small>{plural(t.count, 'sale')}</small>
              <b>{formatAmount(t.sales)}</b>
            </li>
          )
        })}
      </ul>
      {stores.length > 10 && (
        <button type="button" className="quiet" onClick={() => setAll(!all)}>
          {all ? 'Show the top ten' : `Show all ${stores.length} stores`}
        </button>
      )}
    </>
  )
}

/** Signs and sends transactions of head office one after another, without waiting to look up what's left in between. */
async function inTurn({ head, wallet }: Props, made: ((own: Utxo[]) => UnsignedTx)[], progress: (text: string) => void, doing: string) {
  await spending(wallet.address, async () => {
    let own = await head.utxos([wallet.address])
    for (const [i, make] of made.entries()) {
      progress(made.length > 1 ? `${doing} (${i + 1} of ${made.length})` : doing)
      const tx = make(own)
      if (!(await head.pay(addSignatures(tx.hex, await wallet.sign(tx.hex))))) throw new Error('The head hasn’t confirmed this yet. Look again in a minute before you repeat it.')
      own = after(own, tx, wallet.address)
    }
  })
}

function Collect(props: Props & { drawers: Utxo[] | null; reload: () => Promise<void> }) {
  const { head, wallet, status, rules, chain, drawers, reload } = props
  const [message, say] = useState<Parameters<Say>[0]>(null)
  const [held, setHeld] = useState<bigint | null>(null)
  const [left, setLeft] = useState<Utxo[]>([])
  const { busy, run } = useAction(say)
  const full = (drawers ?? []).filter((d) => amountOf(d.value, rules.token) > 0n)
  const inside = sum(full, (d) => amountOf(d.value, rules.token))
  const look = useCallback(() => head.utxos([wallet.address]).then((u) => setHeld(balance(u, rules.token)), () => {}), [head, wallet, rules.token])
  useEffect(() => void look(), [look])
  // After a head closes, its drawers are on Cardano under the same rules.
  useEffect(() => {
    if (!status.empty) return setLeft([])
    const mine = new Set(chain.stores.flatMap((s) => s.registers.map((r) => drawerDatum(chain.owner, r.id, rules.token))))
    head.onCardano(drawerAddress(status.network)).then((all) => setLeft(all.filter((u) => mine.has(u.datum ?? ''))), () => {})
  }, [head, chain, status, rules.token])

  if (left.length)
    return (
      <section className="collect">
        <div>
          <h2>The head has closed</h2>
          <p>{formatAmount(sum(left, (d) => amountOf(d.value, rules.token)))} USDCx from {plural(left.length, 'register')} is on Cardano, and only you can take it.</p>
        </div>
        <button
          type="button"
          className="main"
          disabled={!!busy}
          onClick={() =>
            void run('Confirm in your wallet', async () => {
              const tx = buildCollectOnCardano(left, await wallet.cardanoUtxos(), wallet.address, await head.cardanoRules())
              await head.reclaimOffer(addSignatures(tx.hex, await wallet.sign(tx.hex)))
              setLeft(left.slice(DRAWERS_AT_ONCE))
              return 'On its way to your wallet on Cardano. If more is left, wait a minute before you take it.'
            })
          }
        >
          {busy ?? `Take it from ${plural(Math.min(left.length, DRAWERS_AT_ONCE), 'register')}`}
        </button>
        <Message message={message} />
      </section>
    )
  return (
    <section className="collect">
      <div>
        <h2>Collect the money</h2>
        <p>Every drawer goes to head office’s wallet, and the registers go on selling. {held !== null && `The wallet holds ${formatAmount(held)}.`}</p>
      </div>
      <button
        type="button"
        className="main"
        disabled={!full.length || !!busy || !status.ready}
        onClick={() =>
          void run('Collecting', async (progress) => {
            // Customers go on paying, which changes a drawer. So each group is looked up just before it's emptied.
            let got = 0n
            const began = performance.now()
            const groups = groupsOf(full.map((d) => d.datum!), DRAWERS_AT_ONCE)
            for (const [i, group] of groups.entries()) {
              progress(groups.length > 1 ? `Collecting (${i + 1} of ${groups.length})` : 'Collecting')
              for (let tries = 6; ; tries--) {
                const now = (await props.desk.drawers()).filter((d) => group.includes(d.datum!) && amountOf(d.value, rules.token) > 0n)
                if (!now.length) break
                try {
                  await inTurn(props, [(own) => buildCollect(now, own, wallet.address, rules, status.contractCosts, false, 'Collected from registers')], () => {}, '')
                  got += sum(now, (d) => amountOf(d.value, rules.token))
                  break
                } catch (e) {
                  if (tries <= 1 || !/already spent/.test((e as Error).message)) throw e
                }
              }
            }
            const took = performance.now() - began
            await Promise.all([reload(), look()])
            return `Collected ${formatAmount(got)} USDCx from ${plural(full.length, 'register')} in ${(took / 1000).toFixed(1)} seconds, with no fee`
          })
        }
      >
        {busy ?? `Collect ${formatAmount(inside)}`}
      </button>
      <Message message={message} />
    </section>
  )
}

function Export({ desk }: { desk: Desk }) {
  const [days, setDays] = useState('1')
  const [message, say] = useState<Parameters<Say>[0]>(null)
  const { busy, run } = useAction(say)
  return (
    <section className="export">
      <h2>For your books</h2>
      <div>
        <select aria-label="Which sales" value={days} onChange={(e) => setDays(e.target.value)}>
          <option value="1">Today</option>
          <option value="7">Last 7 days</option>
          <option value="31">Last 31 days</option>
        </select>
        <button
          type="button"
          className="main plain"
          disabled={!!busy}
          onClick={() =>
            void run('Preparing', async () => {
              const a = document.createElement('a')
              a.href = URL.createObjectURL(await desk.csv(midnight() - (Number(days) - 1) * 86_400_000, Date.now() + 60_000))
              a.download = `sales-${new Date().toISOString().slice(0, 10)}.csv`
              a.click()
              setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
            })
          }
        >
          {busy ?? 'Save as a CSV file'}
        </button>
      </div>
      <small>Every sale with its store, register, cashier, tax, refunds and Hydra transaction.</small>
      <Message message={message} />
    </section>
  )
}

const TextFile = ({ label, read }: { label: string; read: (text: string) => void }) => (
  <label className="file quiet">
    {label}
    <input type="file" accept=".csv,.tsv,.txt,text/csv" onChange={(e) => (e.target.files?.[0]?.text().then(read), (e.target.value = ''))} />
  </label>
)

function Stores(props: Props & { drawers: Utxo[] | null; reload: () => Promise<void> }) {
  const { desk, chain, setChain, chainKey, wallet, status, rules, base, drawers, reload } = props
  const [message, say] = useState<Parameters<Say>[0]>(null)
  const { busy, run } = useAction(say)
  const [row, setRow] = useState({ id: '', name: '', tax: '', registers: '1' })
  const [open, setOpen] = useState<string | null>(null)
  const [pairing, setPairing] = useState<number | null>(null)
  const [each, setEach] = useState('50')
  const [find, setFind] = useState('')
  const there = useMemo(() => new Set(drawers?.map((d) => d.datum)), [drawers])
  const all = useMemo(() => chain.stores.flatMap((s) => s.registers), [chain.stores])
  const closed = useMemo(() => (drawers ? all.filter((r) => !there.has(drawerDatum(chain.owner, r.id, rules.token))) : []), [all, there, drawers, chain.owner, rules.token])

  const addRows = (rows: StoreRow[]) =>
    run('Saving', async () => {
      let next = chain.next
      const stores = [...chain.stores]
      for (const r of rows) {
        const at = stores.findIndex((s) => s.id === r.id)
        const known = stores[at]
        const registers = [...(known?.registers ?? [])]
        while (registers.length < r.registers) registers.push(newRegister(chainKey, next++, `Register ${registers.length + 1}`, status.network))
        const store = { id: r.id, name: r.name, tax: r.tax, registers }
        if (known) stores[at] = store
        else stores.push(store)
      }
      setChain(await desk.save({ ...chain, stores, next }))
      setRow({ id: '', name: '', tax: '', registers: '1' })
      return `${plural(rows.length, 'store')} saved`
    })
  const shown = chain.stores.filter((s) => `${s.id} ${s.name}`.toLowerCase().includes(find.toLowerCase()))
  const link = pairing === null ? null : registerLink({ key: registerKey(chainKey, pairing), owner: chain.owner, chain: chain.name }, base)
  return (
    <div className="panel">
      <Message message={message} />
      {closed.length > 0 && (
        <section className="collect">
          <div>
            <h2>{plural(closed.length, 'register')} {closed.length === 1 ? 'has' : 'have'} no cash drawer yet</h2>
            <p>With a drawer, customers pay without any ada, and only your wallet can take the money out. Each one holds about 1.45 ada, which you get back if you remove it.</p>
          </div>
          <button
            type="button"
            className="main"
            disabled={!!busy || !status.ready}
            onClick={() =>
              void run('Opening', async (progress) => {
                await inTurn(props, groupsOf(closed, DRAWERS_AT_ONCE).map((g) => (own) => buildOpen(g.map((r) => r.id), own, wallet.address, status.network, rules)), progress, 'Opening')
                await reload()
                return `${plural(closed.length, 'register')} ready to sell`
              })
            }
          >
            {busy ?? 'Open the drawers'}
          </button>
        </section>
      )}
      <section className="collect">
        <div>
          <h2>Money for refunds</h2>
          <p>Give each register a float. It’s all that a register can ever pay out, so a stolen one can’t touch the sales. About 8 ada goes with each, for the ada that travels with a refund.</p>
        </div>
        <form
          className="inline"
          onSubmit={(e) => {
            e.preventDefault()
            void run('Sending', async (progress) => {
              const amount = parseAmount(each)
              if (amount <= 0n) throw new Error('Enter an amount above zero')
              await inTurn(props, groupsOf(all, FLOATS_AT_ONCE).map((g) => (own) => buildFloats(g.map((r) => r.float), amount, own, wallet.address, rules)), progress, 'Sending')
              return `${plural(all.length, 'register')} got ${formatAmount(amount)} USDCx`
            })
          }}
        >
          <input aria-label="USDCx for each register" inputMode="decimal" value={each} onChange={(e) => setEach(e.target.value)} />
          <button className="main plain" disabled={!all.length || !!busy || !status.ready}>Give to {plural(all.length, 'register')}</button>
        </form>
      </section>
      <div className="titled">
        <h2>{plural(chain.stores.length, 'store')}, {plural(all.length, 'register')}</h2>
        <input type="search" aria-label="Find a store" placeholder="Find a store" value={find} onChange={(e) => setFind(e.target.value)} />
      </div>
      <ul className="rows stores">
        {shown.slice(0, 200).map((s) => (
          <li key={s.id}>
            <button type="button" className="row" aria-expanded={open === s.id} onClick={() => (setOpen(open === s.id ? null : s.id), setPairing(null))}>
              <span>{s.name}<small>{s.id}, {s.tax / 1000}% sales tax</small></span>
              <b>{plural(s.registers.length, 'register')}</b>
            </button>
            {open === s.id && (
              <div className="registers">
                {s.registers.map((r) => (
                  <button type="button" key={r.id} aria-pressed={pairing === r.n} onClick={() => setPairing(r.n)}>{r.name}</button>
                ))}
                {link && (
                  <div className="pair">
                    <div className="qr" role="img" aria-label="Code that sets up this register" dangerouslySetInnerHTML={{ __html: renderSVG(link, { border: 2 }) }} />
                    <div>
                      <p>Scan this with the tablet or phone that becomes the register. Whoever has it can spend the register’s float, so don’t send it around.</p>
                      <p className="links">
                        <a className="quiet" href={link} target="_blank" rel="noreferrer">Open it on this device</a>
                        <Copy text={link}>Copy the link</Copy>
                      </p>
                      {status.mode === 'practice' && <small>In practice mode this register only exists on this page.</small>}
                    </div>
                  </div>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      <section className="add">
        <h2>Add stores</h2>
        <form
          className="grid"
          onSubmit={(e: FormEvent) => {
            e.preventDefault()
            void run('Saving', async () => {
              const count = Number(row.registers)
              if (!Number.isInteger(count) || count < 1 || count > 500) throw new Error('A store has 1 to 500 registers')
              const ready = { id: row.id.trim(), name: row.name.trim(), tax: readTax(row.tax || '0'), registers: count }
              setTimeout(() => void addRows([ready]))
            })
          }}
        >
          <Field id="store-id" label="Number" placeholder="025" maxLength={20} required value={row.id} onChange={(e) => setRow({ ...row, id: e.target.value })} />
          <Field id="store-name" label="Name" placeholder="Main Street" maxLength={40} required value={row.name} onChange={(e) => setRow({ ...row, name: e.target.value })} />
          <Field id="store-tax" label="Sales tax" placeholder="8.875" inputMode="decimal" suffix="%" value={row.tax} onChange={(e) => setRow({ ...row, tax: e.target.value })} />
          <Field id="store-registers" label="Registers" inputMode="numeric" required value={row.registers} onChange={(e) => setRow({ ...row, registers: e.target.value })} />
          <button className="main" disabled={!!busy}>Add</button>
        </form>
        <TextFile label="Or load a CSV file" read={(t) => void run('Reading', async () => { const rows = readStores(t); setTimeout(() => void addRows(rows)) })} />
        <small>One store on each line: number, name, sales tax in percent, registers. A store that’s already here is updated.</small>
      </section>
    </div>
  )
}

function Items({ desk, chain, setChain }: Props) {
  const [message, say] = useState<Parameters<Say>[0]>(null)
  const { busy, run } = useAction(say)
  const [row, setRow] = useState({ code: '', name: '', price: '', group: '' })
  const [find, setFind] = useState('')
  const save = (items: Item[], text: string) =>
    run('Saving', async () => {
      setChain(await desk.save({ ...chain, items }))
      return text
    })
  const shown = chain.items.filter((i) => `${i.code} ${i.name} ${i.group ?? ''}`.toLowerCase().includes(find.toLowerCase()))
  return (
    <div className="panel">
      <Message message={message} />
      <div className="titled">
        <h2>{plural(chain.items.length, 'item')}</h2>
        <input type="search" aria-label="Find an item" placeholder="Find an item" value={find} onChange={(e) => setFind(e.target.value)} />
      </div>
      <ul className="rows">
        {shown.slice(0, 200).map((i) => (
          <li key={i.code}>
            <span>{i.name}<small>{i.code}{i.group && `, ${i.group}`}{i.untaxed && ', no sales tax'}</small></span>
            <b>{formatAmount(i.price)}</b>
            <button type="button" className="quiet" disabled={!!busy} onClick={() => void save(chain.items.filter((x) => x !== i), `${i.name} removed`)}>Remove</button>
          </li>
        ))}
      </ul>
      <section className="add">
        <h2>Add items</h2>
        <form
          className="grid"
          onSubmit={(e) => {
            e.preventDefault()
            try {
              const [item] = readItems([row.code, row.name, row.price, row.group].map((c) => `"${c.replace(/"/g, '""')}"`).join(',')) as [Item | undefined]
              if (!item) throw new Error('Write the price like 12.50')
              void save([...chain.items.filter((x) => x.code !== item.code), item], `${item.name} saved`)
              setRow({ code: '', name: '', price: '', group: row.group })
            } catch (e) {
              say({ text: (e as Error).message.replace(/^Line \d+: /, ''), bad: true })
            }
          }}
        >
          <Field id="item-code" label="Barcode or code" maxLength={40} required value={row.code} onChange={(e) => setRow({ ...row, code: e.target.value })} />
          <Field id="item-name" label="Name" maxLength={60} required value={row.name} onChange={(e) => setRow({ ...row, name: e.target.value })} />
          <Field id="item-price" label="Price" inputMode="decimal" required suffix="USDCx" value={row.price} onChange={(e) => setRow({ ...row, price: e.target.value })} />
          <Field id="item-group" label="Kind" maxLength={30} value={row.group} onChange={(e) => setRow({ ...row, group: e.target.value })} />
          <button className="main" disabled={!!busy}>Save</button>
        </form>
        <TextFile label="Or load a CSV file" read={(t) => void run('Reading', async () => { const items = readItems(t); setTimeout(() => void save(items, `${plural(items.length, 'item')} loaded`)) })} />
        <small>One item on each line: code, name, price, kind, and “yes” if it’s free of sales tax. The file replaces the whole list.</small>
      </section>
    </div>
  )
}

/** For the systems a chain already has. */
function Connect({ desk, chain, setChain, chainKey, live }: Props & { live: boolean }) {
  const [url, setUrl] = useState(chain.hook?.url ?? '')
  const [shown, setShown] = useState(false)
  const [message, say] = useState<Parameters<Say>[0]>(null)
  const { busy, run } = useAction(say)
  const register = chain.stores[0]?.registers[0]?.id ?? '<register id>'
  const at = live ? location.origin : 'https://your-hydrax-server'
  const example = `curl ${at}/api/v1/charges \\
  -H "Authorization: Bearer $HYDRAX_KEY" \\
  -H "Idempotency-Key: order-1001" \\
  -d '{ "register": "${register}",
        "amount": "12500000", "order": "1001" }'`
  return (
    <div className="panel narrow">
      <h2>Use the point of sale you have</h2>
      <p>Your own registers can charge through HydraX with one request. The answer has the bill’s id, and the register’s sticker shows that bill right away. Amounts are in millionths, so 12.50 is 12500000.</p>
      <pre>{example}</pre>
      <p className="links"><Copy text={example}>Copy</Copy><a className="quiet" href="https://github.com/Kshot3000/HydraX/blob/main/docs/retail.md" target="_blank" rel="noreferrer">Read the guide</a></p>
      <h2>Your chain’s key</h2>
      <p>It sets up stores and registers, sees all sales and opens every register’s float. It can’t empty the drawers. Keep a copy somewhere safe: this browser has the only one.</p>
      {shown ? <pre>{chainKey}</pre> : <button type="button" className="main plain" onClick={() => setShown(true)}>Show the key</button>}
      {shown && <Copy text={chainKey}>Copy the key</Copy>}
      <h2>Hear about each sale</h2>
      <form
        className="phone"
        onSubmit={(e) => {
          e.preventDefault()
          void run('Saving', async () => {
            const { hook: _, ...rest } = chain
            setChain(await desk.save({ ...rest, ...(url.trim() && { hook: { url: url.trim(), secret: hookSecret(chainKey) } }) }))
            return url.trim() ? 'Saved. Each payment, refund and cancellation is sent there.' : 'Notifications are off'
          })
        }}
      >
        <Field id="hook" label="Send notifications to" type="url" placeholder="https://pos.example.com/hydrax" value={url} onChange={(e) => setUrl(e.target.value)} hint={live ? 'Signed, and sent again if your server is down.' : 'Practice mode has no server, so nothing is sent.'} />
        <button className="main plain" disabled={!!busy}>{busy ?? 'Save'}</button>
        {chain.hook && <p className="links"><Copy text={chain.hook.secret}>Copy the secret that signs them</Copy></p>}
        <Message message={message} />
      </form>
    </div>
  )
}
