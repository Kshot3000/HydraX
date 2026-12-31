import blueprint from '../../contracts/plutus.json'
import { fromHex, toHex } from './bytes'
import { type Tag, decode, encode } from './cbor'
import { type Network, addressFromHex, networkId, parseAddress } from './network'
import { type Rules, select, tokenOutput } from './payments'
import { constr, fieldsOf, hexOf } from './plutus'
import { type CardanoRules, type Contract, takeOnCardano } from './trade'
import { type Budget, type DecodedTx, type UnsignedTx, buildTx, minLovelace } from './tx'
import { type TxOut, type Utxo, addValues, amountOf, isZero, subtract } from './value'

// A register's cash drawer: one output at a contract that every sale tops up. contracts/validators/drawer.ak says
// that anyone can put money in and only its owner, the head office, can take it out.

const { compiledCode, hash } = blueprint.validators.find((v) => v.title === 'drawer.drawer.spend')!

export const drawerAddress = (n: Network) => addressFromHex(`7${networkId(n)}${hash}`)
export const isDrawer = (address: string) => toHex(parseAddress(address).bytes.slice(1)) === hash

/** What marks a drawer as this owner's and this register's. A drawer with any other data isn't it. */
export function drawerDatum(owner: string, id: string, token: string): string {
  const key = parseAddress(owner).paymentKeyHash
  if (!key) throw new Error('A drawer needs an owner with a key')
  return toHex(encode(constr(0, fromHex(key), fromHex(id), fromHex(token.slice(0, 56)), fromHex(token.slice(56)))))
}

/** Checks what a server says is a register's drawer, so that it can't send the money elsewhere. */
export function checkDrawer(u: Utxo, network: Network, owner: string, id: string, token: string): Utxo {
  if (u.address !== drawerAddress(network) || u.datum !== drawerDatum(owner, id, token)) throw new Error('This register is not set up correctly, so nothing was paid')
  return u
}

const EMPTY = constr(0)
const PAY = constr(1)
/** About twice what emptying one needs. */
const EMPTY_BUDGET: Budget = [200_000n, 60_000_000n]
/** Transactions have a size limit of 16 kB and a limit on steps. */
export const DRAWERS_AT_ONCE = 40

const unlock = (input: Utxo, action: Tag, costs: bigint[], more?: Partial<Contract>): Contract => ({ input, redeemer: toHex(encode(action)), script: compiledCode, costs, ...more })
const emptied = (d: Pick<TxOut, 'address' | 'datum'>, rules: Rules): TxOut => {
  // Room for any amount, so that a sale never has to add ada.
  const full = { address: d.address, datum: d.datum!, value: { lovelace: 0n, [rules.token]: 10n ** 18n } }
  return { ...full, value: { lovelace: minLovelace(full, rules.coinsPerByte) } }
}

/** Sets up a drawer for each register. The ada in them is a deposit, and comes back when they are removed. */
export function buildOpen(ids: string[], utxos: Utxo[], owner: string, network: Network, rules: Rules): UnsignedTx {
  const outs = ids.map((id) => emptied({ address: drawerAddress(network), datum: drawerDatum(owner, id, rules.token) }, rules))
  const { inputs, outputs } = select(utxos, outs, owner, rules, {})
  return buildTx(inputs, outputs)
}

/** Pays into a drawer. The ada in it stays as it is, so none goes along with the payment. */
export function buildSale(drawer: Utxo, amount: bigint, utxos: Utxo[], address: string, rules: Rules, costs: bigint[], note?: string): UnsignedTx {
  if (amount <= 0n) throw new Error('Enter an amount above zero')
  const kept: TxOut = { address: drawer.address, value: addValues(drawer.value, { [rules.token]: amount }), datum: drawer.datum! }
  const { inputs, outputs } = select(utxos, [kept], address, rules, drawer.value)
  return buildTx(inputs, outputs, note, unlock(drawer, PAY, costs))
}

/** Moves everything in these drawers to their owner. They stay open for the next sale, unless they're removed. */
export function buildCollect(drawers: Utxo[], utxos: Utxo[], owner: string, rules: Rules, costs: bigint[], remove = false, note?: string): UnsignedTx {
  if (drawers.length > DRAWERS_AT_ONCE) throw new Error('Too many registers at once')
  const wanted = remove ? [] : drawers.map((d) => emptied(d, rules))
  const { inputs, outputs } = select(utxos, wanted, owner, rules, addValues(...drawers.map((d) => d.value)))
  if (!inputs.length) throw new Error('Head office needs a little ada in HydraX to collect')
  return buildTx(inputs, outputs, note, drawers.map((d) => unlock(d, EMPTY, costs, { owner, budget: EMPTY_BUDGET })))
}

/** Ada for a few refunds, as some must travel with each. It comes back from customers who use a HydraX phone wallet. */
const FLOAT_ADA = 8_000_000n

/** Gives each of these registers a float, which is all the money it can ever spend. */
export const buildFloats = (floats: string[], amount: bigint, utxos: Utxo[], owner: string, rules: Rules): UnsignedTx => {
  const { inputs, outputs } = select(utxos, floats.map((f) => tokenOutput(f, amount, rules, FLOAT_ADA)), owner, rules, {})
  return buildTx(inputs, outputs, 'Float for refunds')
}

/** Drawers go to Cardano when their head closes, under the same rules. This brings back what they hold. */
export const buildCollectOnCardano = (drawers: Utxo[], utxos: Utxo[], owner: string, c: CardanoRules): UnsignedTx =>
  takeOnCardano(drawers.slice(0, DRAWERS_AT_ONCE).map((d) => unlock(d, EMPTY, c.contractCosts, { owner, budget: EMPTY_BUDGET })), utxos, owner, c)

/** What someone holds after a transaction of theirs, so the next one needn't wait for the head to say so. */
export const after = (utxos: Utxo[], tx: UnsignedTx, address: string): Utxo[] => {
  const spent = new Set(tx.inputs.map((u) => u.ref))
  return [...utxos.filter((u) => !spent.has(u.ref)), ...tx.outputs.map((o, i) => ({ ...o, ref: `${tx.txId}#${i}` })).filter((o) => o.address === address)]
}

/** The contract's rule for practice mode, where no Hydra node runs the real one. */
export function checkDrawerRun(tx: DecodedTx, ref: string, spent: TxOut, isScript: (ref: string) => boolean) {
  const run = tx.runs.find((r) => r.input === ref)
  if (!spent.datum || !run) throw new Error('Funds held by a script cannot be spent here')
  const [owner, , policy, name] = fieldsOf(decode(fromHex(spent.datum)), 0, 4).map(hexOf)
  if ((run.redeemer as Tag).tag === EMPTY.tag) {
    if (!tx.signers.includes(owner!)) throw new Error('Only head office can empty this register')
    return
  }
  const kept = tx.outputs[0]
  const added = kept && subtract(kept.value, spent.value)
  const paid = added ? amountOf(added, policy! + name!) : 0n
  if (!kept || paid <= 0n || !isZero(subtract(added!, { [policy! + name!]: paid })) || kept.address !== spent.address || kept.datum !== spent.datum || tx.inputs.some((r) => r !== ref && isScript(r))) throw new Error('This doesn’t pay into the register')
}
