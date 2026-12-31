import { useEffect, useMemo, useRef, useState } from 'react'
import { renderSVG } from 'uqr'
import { TillSetup } from '../app/Till'
import { spending } from '../app/exclusive'
import { requestLink } from '../app/paymentLink'
import type { Money } from '../app/receipts'
import { read, write } from '../app/saved'
import { Field, Message, type Say, useAction } from '../app/ui'
import type { Head } from '../core/api'
import { parseAddress } from '../core/network'
import { type Rules, balance, buildPayment } from '../core/payments'
import { floatWallet } from '../core/registerKeys'
import { type Chain, type Charge, type Desk, type Item, type Line, chargeNote, receivedOf, refundedOf, stateOf, sum, taxOn } from '../core/shops'
import { addSignatures, decodeTx } from '../core/tx'
import { formatAmount, parseAmount } from '../core/value'

interface Props {
  head: Head
  desk: Desk
  /** Opens this register, and signs its refunds. */
  registerKey: string
  /** With only this register in it. */
  chain: Chain
  rules: Rules
  network: 'mainnet' | 'preprod'
  money: Money
  /** Where the customer's app is. */
  appBase: string
  online: boolean
  /** Practice mode: shown while a bill waits, on a screen too small to have the customer's phone next to it. */
  asCustomer?: () => void
  forget?: () => void
}

interface Entry {
  item: Item
  count: number
}
const PAID_FOR = 6_000
const SCAN_GAP = 60
const today = () => new Date().setHours(0, 0, 0, 0)
const NOT_REAL: Record<Money, string> = { mainnet: '', preprod: 'Test money, worth nothing', practice: 'Play money, worth nothing' }

export function Register({ head, desk, registerKey, chain, rules, network, money, appBase, online, asCustomer, forget }: Props) {
  const store = chain.stores[0]!
  const register = store.registers[0]!
  const [basket, setBasket] = useState<Entry[]>([])
  const [group, setGroup] = useState<string | null>(null)
  const [find, setFind] = useState('')
  const [charge, setCharge] = useState<Charge | null>(null)
  const [view, setView] = useState<'sell' | 'sales' | 'setup'>('sell')
  const [cashier, setCashier] = useState(() => read('hydrax-cashier', ''))
  const [showBasket, setShowBasket] = useState(false)
  const [message, say] = useState<Parameters<Say>[0]>(null)
  const { busy, run } = useAction(say)
  /** Sent with a charge, so that pressing again after a lost connection can't make a second one. */
  const attempt = useRef(crypto.randomUUID())
  const current = useRef<string | null>(null)
  current.current = charge?.id ?? null

  const groups = useMemo(() => [...new Set(chain.items.map((i) => i.group).filter((g) => g !== undefined))], [chain.items])
  const byCode = useMemo(() => new Map(chain.items.map((i) => [i.code, i])), [chain.items])
  const shown = chain.items.filter((i) => (find ? `${i.name} ${i.code}`.toLowerCase().includes(find.toLowerCase()) : !group || i.group === group))
  const net = sum(basket, (e) => e.item.price * BigInt(e.count))
  const tax = taxOn(sum(basket, (e) => (e.item.untaxed ? 0n : e.item.price * BigInt(e.count))), store.tax)
  const count = basket.reduce((n, e) => n + e.count, 0)

  const add = (item: Item, by = 1) => {
    attempt.current = crypto.randomUUID()
    setBasket((b) => {
      const known = b.find((e) => e.item.code === item.code)
      return known ? b.flatMap((e) => (e === known ? (e.count + by > 0 ? [{ item, count: e.count + by }] : []) : [e])) : [...b, { item, count: by }]
    })
  }
  const next = () => {
    setCharge(null)
    setBasket([])
    setShowBasket(false)
    say(null)
    attempt.current = crypto.randomUUID()
  }

  // The server says when a bill is paid. After a lost connection, it's asked what was missed.
  useEffect(
    () =>
      desk.follow(
        (e) => e.charge.id === current.current && setCharge({ ...e.charge }),
        (yes) => {
          if (yes && current.current) void desk.charges(Date.now() - 3_600_000, Date.now() + 60_000).then((all) => setCharge((c) => all.find((x) => x.id === c?.id) ?? c), () => {})
        },
      ),
    [desk],
  )
  const state = charge && stateOf(charge, Date.now())
  useEffect(() => {
    if (state !== 'paid') return
    const t = setTimeout(next, PAID_FOR)
    return () => clearTimeout(t)
  }, [state])

  // A register stays on while it's in use.
  useEffect(() => {
    let lock: WakeLockSentinel | undefined
    const hold = () => void navigator.wakeLock?.request('screen').then((l) => (lock = l), () => {})
    const again = () => document.hidden || hold()
    hold()
    document.addEventListener('visibilitychange', again)
    return () => {
      document.removeEventListener('visibilitychange', again)
      void lock?.release()
    }
  }, [])

  // A barcode scanner types the code very fast and ends with Enter.
  const scan = useRef((_: string) => {})
  scan.current = (code) => {
    if (charge || view !== 'sell') return
    const item = byCode.get(code)
    if (item) add(item), say({ text: `${item.name}, ${formatAmount(item.price)}` })
    else say({ text: `No item has the code ${code}`, bad: true })
  }
  useEffect(() => {
    let typed = ''
    let last = 0
    const key = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || (e.target as Element).closest?.('input, textarea, select')) return
      if (e.timeStamp - last > SCAN_GAP) typed = ''
      last = e.timeStamp
      if (e.key === 'Enter' && typed.length > 2) {
        e.preventDefault()
        scan.current(typed)
        typed = ''
      } else if (e.key.length === 1) typed += e.key
    }
    addEventListener('keydown', key, true)
    return () => removeEventListener('keydown', key, true)
  }, [])

  const ring = () =>
    void run('One moment', async () => {
      const lines: Line[] = basket.map(({ item, count }) => ({ name: item.name, count, price: item.price }))
      setCharge(await desk.charge({ amount: net + tax, tax, lines, idempotencyKey: attempt.current, ...(cashier && { cashier }) }))
    })

  if (charge && state === 'paid') return <Paid charge={charge} chain={chain} money={money} next={next} />
  if (charge)
    return (
      <Bill
        charge={charge}
        expired={state !== 'open'}
        link={requestLink({ to: chain.owner, amount: charge.amount - receivedOf(charge), note: charge.note, ref: charge.id, people: 1, till: register.id }, appBase)}
        online={online}
        asCustomer={asCustomer}
        cancel={() => void desk.cancel(charge.id).then(() => (setCharge(null), (attempt.current = crypto.randomUUID())), (e: Error) => say({ text: e.message, bad: true }))}
        message={message}
      />
    )

  return (
    <div className="register">
      <div className="bar">
        <div>
          <b>{store.name}</b>
          <small>{register.name}</small>
        </div>
        {!online && <p className="state bad">No connection. Sales wait until it’s back.</p>}
        <nav aria-label="Register">
          {(['sell', 'sales', 'setup'] as const).map((v) => (
            <button type="button" key={v} aria-pressed={view === v} onClick={() => setView(v)}>
              {{ sell: 'Sell', sales: 'Sales', setup: 'Setup' }[v]}
            </button>
          ))}
        </nav>
      </div>
      {view === 'sales' && <Sales {...{ head, desk, registerKey, chain, rules, network }} />}
      {view === 'setup' && (
        <div className="panel narrow">
          <h2>This register</h2>
          <Field
            id="cashier"
            label="Cashier"
            hint="Goes with each sale in the reports."
            maxLength={30}
            value={cashier}
            onChange={(e) => {
              setCashier(e.target.value)
              write('hydrax-cashier', e.target.value)
            }}
          />
          <TillSetup till={{ key: registerKey, name: chain.name }} address={chain.owner} base={appBase} />
          <small>A barcode scanner that works as a keyboard needs no setup. Scan an item while selling.</small>
          {forget && (
            <button type="button" className="quiet start" onClick={forget}>
              Stop using this device as a register
            </button>
          )}
        </div>
      )}
      {view === 'sell' && (
        <div className={showBasket ? 'sell with-basket' : 'sell'}>
          <div className="goods">
            <div className="finder">
              <input type="search" aria-label="Find an item" placeholder="Find an item" value={find} onChange={(e) => setFind(e.target.value)} />
              <div className="groups" role="group" aria-label="Kinds of items">
                {[null, ...groups].map((g) => (
                  <button type="button" key={g ?? ''} aria-pressed={!find && group === g} onClick={() => (setGroup(g), setFind(''))}>
                    {g ?? 'All'}
                  </button>
                ))}
              </div>
            </div>
            <div className="items">
              {shown.slice(0, 200).map((i) => (
                <button type="button" key={i.code} onClick={() => add(i)}>
                  <span>{i.name}</span>
                  <b>{formatAmount(i.price)}</b>
                </button>
              ))}
              {!shown.length && <p className="none">{chain.items.length ? 'Nothing matches that.' : 'Head office hasn’t added any items yet. Use “Other amount”.'}</p>}
            </div>
          </div>
          <div className="basket">
            <ul>
              {basket.map((e) => (
                <li key={e.item.code}>
                  <span>
                    {e.item.name}
                    <small>{formatAmount(e.item.price)}{e.item.untaxed && store.tax > 0 && ', no tax'}</small>
                  </span>
                  <div className="count">
                    <button type="button" aria-label={`One ${e.item.name} fewer`} onClick={() => add(e.item, -1)}>−</button>
                    <output>{e.count}</output>
                    <button type="button" aria-label={`One more ${e.item.name}`} onClick={() => add(e.item)}>+</button>
                  </div>
                  <b>{formatAmount(e.item.price * BigInt(e.count))}</b>
                </li>
              ))}
              {!basket.length && <li className="none">Tap an item, or scan it.</li>}
            </ul>
            <Other add={(price) => add({ code: `other ${crypto.randomUUID()}`, name: 'Other', price })} />
            <Message message={message} />
            <dl>
              <div><dt>Items</dt><dd>{formatAmount(net)}</dd></div>
              {store.tax > 0 && <div><dt>Sales tax {store.tax / 1000}%</dt><dd>{formatAmount(tax)}</dd></div>}
            </dl>
            <button type="button" className="main" disabled={!basket.length || !!busy || !online} onClick={ring}>
              {busy ?? `Charge ${formatAmount(net + tax)}`}
            </button>
          </div>
          <button type="button" className="main peek" disabled={!basket.length} onClick={() => setShowBasket(!showBasket)}>
            {showBasket ? 'Add more items' : `${count} ${count === 1 ? 'item' : 'items'}, ${formatAmount(net + tax)}`}
          </button>
        </div>
      )}
    </div>
  )
}

function Other({ add }: { add: (price: bigint) => void }) {
  const [text, setText] = useState('')
  let price = 0n
  try {
    price = parseAmount(text)
  } catch {}
  return (
    <form
      className="other"
      onSubmit={(e) => {
        e.preventDefault()
        add(price)
        setText('')
      }}
    >
      <input aria-label="Other amount" placeholder="Other amount" inputMode="decimal" autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />
      <button className="quiet" disabled={price <= 0n}>Add</button>
    </form>
  )
}

function Bill({ charge, expired, link, online, asCustomer, cancel, message }: { charge: Charge; expired: boolean; link: string; online: boolean; asCustomer?: () => void; cancel: () => void; message: Parameters<Say>[0] }) {
  const code = useMemo(() => renderSVG(link, { border: 2 }), [link])
  const got = receivedOf(charge)
  return (
    <div className="stage-bill">
      <p className="who">{charge.note}</p>
      <strong>{formatAmount(charge.amount - got)}</strong>
      <p>USDCx{got > 0n && `, after ${formatAmount(got)} already paid`}</p>
      {expired ? (
        <p className="message bad">This bill has waited too long. Cancel it and charge again.</p>
      ) : (
        <>
          <div className="qr" role="img" aria-label="QR code of this bill" dangerouslySetInnerHTML={{ __html: code }} />
          <p className="hint">{online ? 'Hold your phone to the sticker, or scan this.' : 'No connection. This turns to “Paid” once it’s back.'}</p>
        </>
      )}
      {asCustomer && (
        <button type="button" className="main as-customer" onClick={asCustomer}>
          Be the customer
        </button>
      )}
      <Message message={message} />
      <button type="button" className="quiet" onClick={cancel}>
        Cancel
      </button>
    </div>
  )
}

function Paid({ charge, chain, money, next }: { charge: Charge; chain: Chain; money: Money; next: () => void }) {
  const store = chain.stores[0]!
  return (
    <div className="stage-paid" role="status">
      <svg viewBox="0 0 48 48" aria-hidden="true"><path d="M10 25l10 10 19-22" /></svg>
      <strong>{formatAmount(receivedOf(charge))}</strong>
      <p>Paid</p>
      <div className="after">
        <button type="button" className="main" onClick={next}>Next customer</button>
        <button type="button" className="quiet" onClick={() => print()}>Print a receipt</button>
      </div>
      <div className="paper">
        <h2>{chain.name}</h2>
        <p>{store.name}, {store.registers[0]!.name}{charge.cashier && <><br />Cashier: {charge.cashier}</>}<br />{new Date(charge.at).toLocaleString()}</p>
        <table>
          <tbody>
            {charge.lines?.map((l, i) => (
              <tr key={i}><td>{l.count} × {l.name}</td><td>{formatAmount(l.price * BigInt(l.count))}</td></tr>
            ))}
            {charge.tax > 0n && <tr><td>Sales tax</td><td>{formatAmount(charge.tax)}</td></tr>}
            <tr><th>Total USDCx</th><th>{formatAmount(charge.amount)}</th></tr>
          </tbody>
        </table>
        <p>{NOT_REAL[money] && <>{NOT_REAL[money]}<br /></>}Sale {charge.id}<br />Transaction {charge.payments.at(-1)?.tx}</p>
      </div>
    </div>
  )
}

/** This register's day, and refunds from its float. */
function Sales({ head, desk, registerKey, chain, rules, network }: Pick<Props, 'head' | 'desk' | 'registerKey' | 'chain' | 'rules' | 'network'>) {
  const [charges, setCharges] = useState<Charge[] | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [amount, setAmount] = useState('')
  const [float, setFloat] = useState<bigint | null>(null)
  const [message, say] = useState<Parameters<Say>[0]>(null)
  const { busy, run } = useAction(say)
  const purse = useMemo(() => floatWallet(registerKey, network), [registerKey, network])
  const load = async () => {
    const [all, held] = await Promise.all([desk.charges(today(), Date.now() + 60_000), head.utxos([purse.address])])
    setCharges(all.filter((c) => receivedOf(c) > 0n))
    setFloat(balance(held, rules.token))
  }
  useEffect(() => {
    load().catch((e: Error) => say({ text: e.message, bad: true }))
    return desk.follow(() => void load().catch(() => {}), () => {})
  }, [desk])
  const refund = (c: Charge) =>
    void run('Refunding', () =>
      spending(purse.address, async () => {
        const give = parseAmount(amount)
        const [latest, utxos] = await Promise.all([desk.charges(c.at, c.at + 1).then((all) => all.find((x) => x.id === c.id) ?? c), head.utxos([purse.address])])
        const left = receivedOf(latest) - refundedOf(latest)
        if (give <= 0n || give > left) throw new Error(`You can refund up to ${formatAmount(left)}`)
        const payment = latest.payments.at(-1)!
        await provePayer(head, payment.tx, payment.from)
        const tx = buildPayment(utxos, [{ address: payment.from, amount: give }], purse.address, rules, chargeNote(c))
        const confirmed = await head.pay(addSignatures(tx.hex, purse.sign(tx.hex)))
        setOpen(null)
        await load()
        return confirmed ? `Refunded ${formatAmount(give)}` : 'The refund isn’t confirmed yet. Look here again before you repeat it.'
      }),
    )
  return (
    <div className="panel">
      <div className="titled">
        <h2>Sales today</h2>
        <p>{float !== null && `${formatAmount(float)} left for refunds`}</p>
      </div>
      <Message message={message} />
      <ul className="rows">
        {charges?.map((c) => {
          const back = refundedOf(c)
          const left = receivedOf(c) - back
          return (
            <li key={c.id}>
              <span>
                {c.lines?.map((l) => (l.count > 1 ? `${l.count} × ${l.name}` : l.name)).join(', ') || c.order || 'Sale'}
                <small>
                  {new Date(c.at).toLocaleTimeString([], { timeStyle: 'short' })}
                  {c.cashier && `, ${c.cashier}`}
                  {back > 0n && `, ${formatAmount(back)} refunded`}
                  {receivedOf(c) > c.amount && `, ${formatAmount(receivedOf(c) - c.amount)} too much was paid`}
                </small>
              </span>
              <b>{formatAmount(receivedOf(c))}</b>
              {left > 0n && open !== c.id && (
                <button type="button" className="quiet" onClick={() => (setOpen(c.id), setAmount(formatAmount(left).replace(/,/g, '')), say(null))}>Refund</button>
              )}
              {open === c.id && (
                <form className="refund" onSubmit={(e) => (e.preventDefault(), refund(c))}>
                  <Field id="refund" label="Amount to give back" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} suffix="USDCx" />
                  <button className="main" disabled={!!busy}>{busy ?? 'Give it back'}</button>
                  <button type="button" className="quiet" onClick={() => setOpen(null)}>Keep the sale</button>
                </form>
              )}
            </li>
          )
        })}
        {charges && !charges.length && <li className="none">Nothing sold yet today.</li>}
      </ul>
    </div>
  )
}

/** A refund goes to whoever signed the payment, so a server can't point it at someone else. */
async function provePayer(head: Head, txId: string, from: string) {
  const hex = await head.transaction(txId)
  const tx = hex && decodeTx(hex)
  const key = from && parseAddress(from).paymentKeyHash
  if (!tx || tx.txId !== txId || !key || !tx.signers.includes(key)) throw new Error('It can’t be proven who paid this, so it can’t be refunded here')
}
