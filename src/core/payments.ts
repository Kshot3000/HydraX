import { type UnsignedTx, buildTx, decodeTx, minLovelace } from './tx'
import { type TxOut, type Utxo, type Value, addValues, amountOf, formatAmount, hasNegative, isZero, subtract } from './value'

export interface Rules {
  token: string
  coinsPerByte: bigint
}
export interface Payment {
  address: string
  amount: bigint
}

const total = (items: { value: Value }[]) => addValues(...items.map((i) => i.value))
const onlyAda = (v: Value) => Object.keys(v).every((u) => u === 'lovelace')

export const spendable = (utxos: Utxo[]) => utxos.filter((u) => !u.special)
export const balance = (utxos: Utxo[], unit: string) => amountOf(total(spendable(utxos)), unit)

export function tokenOutput(address: string, amount: bigint, rules: Rules, lovelace = 0n): TxOut {
  const out = { address, value: { lovelace: 0n, [rules.token]: amount } }
  const least = minLovelace(out, rules.coinsPerByte)
  out.value.lovelace = lovelace > least ? lovelace : least
  return out
}

/**
 * Picks what to spend for `wanted`, and returns the outputs with any change added. In a trade, `unlocked` is what a
 * contract releases on top, and the outputs must be exactly as wanted.
 */
export function select(utxos: Utxo[], wanted: TxOut[], changeAddress: string, rules: Rules, unlocked?: Value): { inputs: Utxo[]; outputs: TxOut[] } {
  const need = subtract(total(wanted), unlocked ?? {})
  const short = subtract(need, total(spendable(utxos)))
  if (amountOf(short, rules.token) > 0n) throw new Error(`You need ${formatAmount(amountOf(short, rules.token))} more USDCx for this`)

  // Largest holders of the token first. Ada-only outputs come last and only top up the ada.
  const queue = spendable(utxos).sort((a, b) => {
    const t = amountOf(b.value, rules.token) - amountOf(a.value, rules.token)
    const l = amountOf(b.value, 'lovelace') - amountOf(a.value, 'lovelace')
    return t > 0n ? 1 : t < 0n ? -1 : l > 0n ? 1 : l < 0n ? -1 : 0
  })
  const inputs: Utxo[] = []
  let missingAda = amountOf(short, 'lovelace')
  for (const u of queue) {
    inputs.push(u)
    const change = subtract(total(inputs), need)
    if (hasNegative(change)) continue
    if (isZero(change)) return { inputs, outputs: wanted }
    const least = minLovelace({ address: changeAddress, value: change }, rules.coinsPerByte)
    missingAda = least - amountOf(change, 'lovelace')
    if (missingAda <= 0n) return { inputs, outputs: [...wanted, { address: changeAddress, value: change }] }
  }
  // Too little ada is left for an output of its own, so it travels with the first payment.
  const change = subtract(total(inputs), need)
  if (!unlocked && inputs.length && !hasNegative(change) && onlyAda(change)) {
    const [first, ...others] = wanted
    return { inputs, outputs: [{ ...first!, value: addValues(first!.value, change) }, ...others] }
  }
  throw new Error(`You need ${formatAmount(missingAda)} more ada for this. Cardano requires a little ada to travel with every USDCx payment.`)
}

/** Pays one or more people inside the head. Fees are zero there. */
export function buildPayment(utxos: Utxo[], payments: Payment[], changeAddress: string, rules: Rules, note?: string): UnsignedTx {
  if (!payments.length) throw new Error('Add someone to pay')
  if (payments.some((p) => p.amount <= 0n)) throw new Error('Enter an amount above zero')
  const { inputs, outputs } = select(utxos, payments.map((p) => tokenOutput(p.address, p.amount, rules)), changeAddress, rules)
  return buildTx(inputs, outputs, note)
}

/**
 * Hydra sends every output of a withdrawal to Cardano. So a part of the balance is first
 * split off with a payment to yourself, and then that one output is withdrawn.
 */
export function buildSplit(utxos: Utxo[], amount: bigint, address: string, rules: Rules): { split: UnsignedTx | null; output: Utxo } {
  if (amount <= 0n) throw new Error('Enter an amount above zero')
  const exact = spendable(utxos).find((u) => amountOf(u.value, rules.token) === amount && Object.keys(u.value).length === 2)
  if (exact) return { split: null, output: exact }
  const split = buildPayment(utxos, [{ address, amount }], address, rules)
  return { split, output: { ...split.outputs[0]!, ref: `${split.txId}#0` } }
}

/**
 * Sends money to addresses on Cardano itself, for people who don't use HydraX. Exactly what they
 * should get is split off first, so that none of the sender's other ada goes with it. That first
 * transaction can also pay people `inside` the head.
 */
export function buildSend(utxos: Utxo[], payments: Payment[], address: string, rules: Rules, inside: Payment[] = [], note?: string): { split: UnsignedTx | null; withdrawal: UnsignedTx } {
  if (!payments.length) throw new Error('Add someone to pay')
  if ([...payments, ...inside].some((p) => p.amount <= 0n)) throw new Error('Enter an amount above zero')
  const outputs = payments.map((p) => tokenOutput(p.address, p.amount, rules))
  const need = total(outputs)
  // The sum rests at the sender's own address for a moment, which can need more ada than the others.
  const parcel = tokenOutput(address, amountOf(need, rules.token), rules, amountOf(need, 'lovelace'))
  const deliver = (from: Utxo) => {
    const [first, ...others] = outputs
    return buildTx([from], [{ ...first!, value: addValues(first!.value, subtract(from.value, need)) }, ...others])
  }
  const exact = !inside.length && spendable(utxos).find((u) => isZero(subtract(u.value, parcel.value)))
  if (exact) return { split: null, withdrawal: deliver(exact) }
  const chosen = select(utxos, [parcel, ...inside.map((p) => tokenOutput(p.address, p.amount, rules))], address, rules)
  const split = buildTx(chosen.inputs, chosen.outputs, note)
  return { split, withdrawal: deliver({ ...chosen.outputs[0]!, ref: `${split.txId}#0` }) }
}

export const buildWithdrawal = (output: Utxo, toAddress: string): UnsignedTx => buildTx([output], [{ address: toAddress, value: output.value }])

export interface DepositPlan {
  blueprint: UnsignedTx
  inputs: Utxo[]
  deposit: TxOut
  changeAddress: string
}

/** Describes a deposit from Cardano. The Hydra node turns the plan into a real transaction and returns the change. */
export function planDeposit(utxos: Utxo[], amount: bigint, lovelace: bigint, address: string, rules: Rules): DepositPlan {
  if (amount <= 0n) throw new Error('Enter an amount above zero')
  const deposit = tokenOutput(address, amount, rules, lovelace)
  const { inputs, outputs } = select(utxos, [deposit], address, rules)
  return { blueprint: buildTx(inputs, outputs.slice(0, 1)), inputs, deposit: outputs[0]!, changeAddress: address }
}

/** Refuses a drafted deposit that would take more from the wallet than was asked for. */
export function checkDraft(txHex: string, plan: DepositPlan, walletRefs: string[]) {
  const tx = decodeTx(txHex)
  const chosen = new Set(plan.inputs.map((u) => u.ref))
  const extra = tx.inputs.some((ref) => walletRefs.includes(ref) && !chosen.has(ref))
  const returned = total(tx.outputs.filter((o) => o.address === plan.changeAddress))
  const missing = subtract(subtract(total(plan.inputs), plan.deposit.value), returned)
  if (extra || tx.mints || Object.values(missing).some((n) => n > 0n))
    throw new Error('The deposit the server prepared does not match what you asked for, so nothing was signed.')
}
