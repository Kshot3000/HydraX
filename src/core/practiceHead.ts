import { ed25519 } from '@noble/curves/ed25519.js'
import { fromHex } from './bytes'
import type { Head, PendingDeposit, Status } from './api'
import { History } from './ledger'
import { USDCX, addressFromHex, parseAddress } from './network'
import type { DepositPlan } from './payments'
import { buildTx, decodeTx, hash224, minLovelace } from './tx'
import { checkDrawerRun, drawerAddress, drawerDatum, isDrawer } from './drawer'
import { checkOffer, isOffer } from './trade'
import { type Chain, type Desk, type ShopEvent, Shops } from './shops'
import { type Bill, tillId } from './till'
import { type TxOut, type Utxo, type Value, addValues, amountOf, isZero, subtract } from './value'

/** The ledger rules that matter for simple payments, checked the way a Hydra node checks them. */
export function checkTx(txHex: string, utxo: Map<string, TxOut>, coinsPerByte: bigint) {
  const tx = decodeTx(txHex)
  if (!tx.inputs.length || !tx.outputs.length || new Set(tx.inputs).size !== tx.inputs.length) throw new Error('Badly formed transaction')
  if (tx.mints || !tx.valid) throw new Error('Only plain payments are supported')
  const spent = tx.inputs.map((ref) => {
    const out = utxo.get(ref)
    if (!out) throw new Error('That money was already spent')
    return out
  })
  const signers = new Set(
    tx.signatures.map(({ publicKey, signature }) => {
      if (!ed25519.verify(signature, fromHex(tx.txId), publicKey)) throw new Error('Invalid signature')
      return hash224(publicKey)
    }),
  )
  const keyOf = (o: TxOut) => parseAddress(o.address).paymentKeyHash
  if (tx.signers.some((s) => !signers.has(s))) throw new Error('Missing signature')
  spent.forEach((o, i) => {
    const key = keyOf(o)
    const isScript = (ref: string) => keyOf(utxo.get(ref)!) === null
    if (key === null && isDrawer(o.address)) checkDrawerRun(tx, tx.inputs[i]!, o, isScript)
    else if (key === null && isOffer(o.address)) checkOffer(tx, tx.inputs[i]!, o, isScript)
    else if (key === null) throw new Error('Funds held by a script cannot be spent here')
    else if (!signers.has(key)) throw new Error('Missing signature')
  })
  const difference = subtract(addValues(...spent.map((o) => o.value)), addValues(...tx.outputs.map((o) => o.value), { lovelace: tx.fee }))
  if (!isZero(difference)) throw new Error('Amounts do not add up')
  for (const o of tx.outputs) {
    if (Object.values(o.value).some((n) => n < 0n)) throw new Error('Negative amount')
    if (amountOf(o.value, 'lovelace') < minLovelace(o, coinsPerByte)) throw new Error('Too little ada in an output')
  }
  return tx
}

// Stands in for the script that holds deposits on Cardano.
const DEPOSIT_ADDRESS = addressFromHex('70' + '00'.repeat(28))
const AT_DRAWERS = drawerAddress('preprod')
const changeOf = (plan: DepositPlan) => subtract(addValues(...plan.inputs.map((u) => u.value)), plan.deposit.value)

/** A stand-in for a Hydra head that runs in the browser with play money. */
export class PracticeHead implements Head {
  private head = new Map<string, TxOut>()
  private cardano = new Map<string, TxOut>()
  private pending = new Map<string, PendingDeposit & { out: TxOut; ref: string }>()
  private drafts = new Map<string, DepositPlan>()
  private history = new History()
  private listeners = new Set<() => void>()
  private tills = new Map<string, Bill>()
  /** By what is written on them. */
  private drawers = new Map<string, Utxo>()
  private transactions = new Map<string, string>()
  private counter = 0
  private readonly token = USDCX.preprod
  private readonly coinsPerByte = 4310n

  private desks = new Set<{ chain: string; register?: string; heard: (e: ShopEvent) => void }>()
  private readonly shops = new Shops('preprod', this.token, undefined, (chain, e) => {
    for (const d of this.desks) if (d.chain === chain.id && (!d.register || d.register === e.charge.register)) d.heard(e)
  })

  constructor(private stepMs = 2500) {
    this.history.heard = (e) => this.shops.saw(e)
  }

  private changed = () => this.listeners.forEach((l) => l())
  private nextRef = () => `${(++this.counter).toString(16).padStart(64, '0')}#0`

  has(address: string): boolean {
    return [...this.head.values()].some((o) => o.address === address)
  }

  /** Hands out play money. */
  give(address: string, place: 'head' | 'cardano', value: Value) {
    const ref = this.nextRef()
    ;(place === 'head' ? this.head : this.cardano).set(ref, { address, value })
    this.history.know([[ref, { address, value }]])
  }

  cardanoUtxos(addresses: string[]): Utxo[] {
    return pick(this.cardano, addresses)
  }

  async status(): Promise<Status> {
    return { mode: 'practice', network: 'preprod', ready: true, parties: 1, coinsPerByte: this.coinsPerByte, contractCosts: [] }
  }
  async utxos(addresses: string[]) {
    return pick(this.head, addresses)
  }
  async onCardano(address: string) {
    return this.cardanoUtxos([address])
  }
  async activity(addresses: string[], all?: boolean) {
    return this.history.view(addresses, this.token, all ? Infinity : undefined)
  }
  async transaction(id: string) {
    return this.transactions.get(id) ?? null
  }
  async deposits(addresses: string[]) {
    return [...this.pending.values()].filter((d) => addresses.includes(d.out.address)).map(({ out: _, ref: __, ...d }) => d)
  }

  async pay(txHex: string) {
    const tx = checkTx(txHex, this.head, this.coinsPerByte)
    for (const ref of tx.inputs) this.head.delete(ref)
    for (const [d, u] of this.drawers) if (tx.inputs.includes(u.ref)) this.drawers.delete(d)
    tx.outputs.forEach((o, i) => {
      const ref = `${tx.txId}#${i}`
      this.head.set(ref, o)
      if (o.address === AT_DRAWERS && o.datum) this.drawers.set(o.datum, { ref, ...o })
    })
    this.history.addTx(txHex, Date.now())
    this.transactions.set(tx.txId, txHex)
    this.changed()
    return true
  }

  async withdraw(txHex: string) {
    const tx = checkTx(txHex, this.head, this.coinsPerByte)
    for (const ref of tx.inputs) this.head.delete(ref)
    this.history.addTx(txHex, Date.now(), 'withdrawal')
    this.changed()
    setTimeout(() => {
      this.history.settle(tx.txId)
      tx.outputs.forEach((o, i) => this.cardano.set(`${tx.txId}#${i}`, o))
      this.changed()
    }, this.stepMs)
  }

  // A real node also adds an input of its own to pay the Cardano fee.
  async draftDeposit(plan: DepositPlan) {
    const change = changeOf(plan)
    const outputs = [{ address: DEPOSIT_ADDRESS, value: plan.deposit.value }, ...(isZero(change) ? [] : [{ address: plan.changeAddress, value: change }])]
    const draft = buildTx(plan.inputs, outputs)
    this.drafts.set(draft.txId, plan)
    return draft.hex
  }

  async submitDeposit(txHex: string) {
    const tx = decodeTx(txHex)
    const plan = this.drafts.get(tx.txId)
    if (!plan || !tx.inputs.every((ref) => this.cardano.has(ref))) throw new Error('That money was already spent')
    this.drafts.delete(tx.txId)
    const change = changeOf(plan)
    for (const ref of tx.inputs) this.cardano.delete(ref)
    if (!isZero(change)) this.cardano.set(this.nextRef(), { address: plan.changeAddress, value: change })
    const d = { id: tx.txId, stage: 'seen' as PendingDeposit['stage'], amount: amountOf(plan.deposit.value, this.token), deadline: Date.now() + 3_600_000, out: plan.deposit, ref: `${tx.txId}#0` }
    this.pending.set(d.id, d)
    this.changed()
    const steps = [
      () => (d.stage = 'active'),
      () => (d.stage = 'approved'),
      () => {
        this.pending.delete(d.id)
        this.head.set(d.ref, d.out)
        this.history.know([[d.ref, d.out]])
        this.history.add({ id: d.id, kind: 'deposit', time: Date.now(), from: [], to: [d.out] })
      },
    ]
    steps.forEach((step, i) =>
      setTimeout(() => {
        step()
        this.changed()
      }, this.stepMs * (i + 1)),
    )
  }

  async recoverDeposit() {
    throw new Error('Practice deposits always arrive, so there is nothing to recover')
  }

  // This head never closes, so no offer ever ends up on Cardano.
  async cardanoRules(): Promise<never> {
    throw new Error('Practice mode has no Cardano')
  }
  async reclaimOffer() {
    throw new Error('Practice mode has no Cardano')
  }

  async tillBill(id: string, ref?: string) {
    return this.shops.billAt(id, ref) ?? this.tills.get(id) ?? null
  }
  async drawer(id: string, owner: string) {
    const datum = drawerDatum(owner, id, this.token)
    return this.drawers.get(datum) ?? null
  }
  async showAtTill(key: string, bill: Bill | null) {
    if (bill) this.tills.set(tillId(key), bill)
    else this.tills.delete(tillId(key))
  }

  /** Chains and registers of this page. */
  desk(key: string): Desk {
    const open = () => {
      const a = this.shops.open(key)
      if (!a) throw new Error('This key opens nothing')
      return a
    }
    return {
      chain: async () => {
        const a = this.shops.open(key)
        return a && (a.register ? { ...a.chain, stores: [{ ...a.store!, registers: [a.register] }] } : a.chain)
      },
      save: async (chain: Omit<Chain, 'id'>) => this.shops.save(key, chain),
      charge: async (n) => this.shops.create(open(), n),
      cancel: async (id) => void this.shops.cancel(open(), id),
      charges: async (from, to) => this.shops.list(open(), from, to).slice(-500).reverse(),
      sales: async (from, to) => this.shops.summary(open(), from, to),
      csv: async (from, to) => new Blob(['\uFEFF', ...[...this.shops.csv(open(), from, to)].map((l) => `${l}\r\n`)], { type: 'text/csv' }),
      drawers: async () => {
        const { chain, register } = open()
        return chain.stores.flatMap((s) => s.registers).filter((r) => !register || r.id === register.id).flatMap((r) => this.drawers.get(drawerDatum(chain.owner, r.id, this.token)) ?? [])
      },
      follow: (heard, online) => {
        const { chain, register } = open()
        const d = { chain: chain.id, register: register?.id, heard }
        this.desks.add(d)
        online(true)
        return () => void this.desks.delete(d)
      },
    }
  }

  onChange(listener: () => void) {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
}

function pick(from: Map<string, TxOut>, addresses: string[]): Utxo[] {
  return [...from].filter(([, o]) => addresses.includes(o.address)).map(([ref, o]) => ({ ref, ...o }))
}
