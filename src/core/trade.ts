import blueprint from '../../contracts/plutus.json'
import { fromHex, toHex } from './bytes'
import { type Cbor, type Tag, decode, encode } from './cbor'
import { USDCX, type Network, addressFromBytes, addressFromHex, networkId, parseAddress } from './network'
import { type Rules, select } from './payments'
import { constr, fieldsOf, hexOf } from './plutus'
import { type Budget, type DecodedTx, type UnsignedTx, buildTx, minLovelace } from './tx'
import { type TxOut, type Utxo, type Value, addValues, amountOf, isZero, subtract } from './value'

const { compiledCode, hash } = blueprint.validators.find((v) => v.title === 'offer.offer.spend')!

/** Where offers wait inside the head. Nobody holds a key to it: contracts/validators/offer.ak decides. */
export const offerAddress = (n: Network) => addressFromHex(`7${networkId(n)}${hash}`)

/** The terms that are stored with an offer, as the contract reads them. */
interface Terms {
  owner: string
  lovelace: bigint
  policy: string
  name: string
  quantity: bigint
}

export interface Offer {
  utxo: Utxo
  owner: string
  /** What goes to the owner when someone accepts. */
  price: Value
  /** What the person who accepts ends up with: one of these is positive, the other negative. */
  usdcx: bigint
  ada: bigint
}

function addressToData(address: string): Cbor {
  const { bytes } = parseAddress(address)
  const type = bytes[0]! >> 4
  const stake = bytes.slice(29)
  return constr(0, constr(type & 1, bytes.slice(1, 29)), stake.length ? constr(0, constr(0, constr((type >> 1) & 1, stake))) : constr(1))
}

function addressFromData(v: Cbor | undefined, network: number): string {
  const [payment, stake] = fieldsOf(v, 0, 2)
  // An owner without a key could never sign, so such offers are left alone.
  const key = hexOf(fieldsOf(payment, 0, 1)[0])
  let type = 6
  let rest = ''
  if ((stake as Tag).tag === 121) {
    const credential = fieldsOf(fieldsOf(stake, 0, 1)[0], 0, 1)[0]
    const script = (credential as Tag).tag === 122
    type = script ? 2 : 0
    rest = hexOf(fieldsOf(credential, script ? 1 : 0, 1)[0])
  } else fieldsOf(stake, 1, 0)
  return addressFromBytes(fromHex(((type << 4) | network).toString(16).padStart(2, '0') + key + rest))
}

const termsToData = (t: Terms) => toHex(encode(constr(0, addressToData(t.owner), t.lovelace, fromHex(t.policy), fromHex(t.name), t.quantity)))

function readTerms(datum: string, network: number): Terms {
  const [owner, lovelace, policy, name, quantity] = fieldsOf(decode(fromHex(datum)), 0, 5)
  if (typeof lovelace !== 'bigint' || typeof quantity !== 'bigint' || lovelace <= 0n || quantity < 0n) throw new Error('Not an offer')
  return { owner: addressFromData(owner, network), lovelace, policy: hexOf(policy), name: hexOf(name), quantity }
}

/** Reads what waits at the contract. Anyone can put anything there, so whatever isn't a clear trade gives null. */
export function readOffer(utxo: Utxo, rules: Rules): Offer | null {
  try {
    const at = parseAddress(utxo.address)
    if (!utxo.datum || at.paymentKeyHash !== null || toHex(at.bytes.slice(1)) !== hash) return null
    const t = readTerms(utxo.datum, at.networkId)
    if (t.quantity > 0n && t.policy + t.name !== rules.token) return null
    if (Object.keys(utxo.value).some((u) => u !== 'lovelace' && u !== rules.token)) return null
    const price: Value = { lovelace: t.lovelace, ...(t.quantity > 0n && { [rules.token]: t.quantity }) }
    if (t.lovelace < minLovelace({ address: t.owner, value: price }, rules.coinsPerByte)) return null
    const net = subtract(utxo.value, price)
    const usdcx = amountOf(net, rules.token)
    const ada = amountOf(net, 'lovelace')
    return (usdcx > 0n && ada < 0n) || (usdcx < 0n && ada > 0n) ? { utxo, owner: t.owner, price, usdcx, ada } : null
  } catch {
    return null
  }
}

/** Ada for one USDCx. */
export const rateOf = (o: Pick<Offer, 'usdcx' | 'ada'>) => Math.abs(Number(o.ada) / Number(o.usdcx))

/** Offers to give USDCx for ada, or ada for USDCx. The ada that must go with tokens is returned in the same trade. */
export function buildOffer(utxos: Utxo[], give: 'usdcx' | 'ada', usdcx: bigint, ada: bigint, address: string, network: Network, rules: Rules): UnsignedTx {
  if (usdcx <= 0n || ada <= 0n) throw new Error('Enter an amount above zero')
  const [policy, name] = [USDCX[network].slice(0, 56), USDCX[network].slice(56)]
  const at = offerAddress(network)
  const make = (lovelace: bigint, value: Value): TxOut => ({ address: at, value, datum: termsToData({ owner: address, lovelace, policy, name, quantity: give === 'ada' ? usdcx : 0n }) })
  let offer: TxOut
  if (give === 'usdcx') {
    // Leaves room for the final amounts, which can take a few bytes more.
    const travels = minLovelace(make(ada + 10_000_000n, { [rules.token]: usdcx }), rules.coinsPerByte)
    offer = make(ada + travels, { lovelace: travels, [rules.token]: usdcx })
  } else {
    const travels = minLovelace({ address, value: { [rules.token]: usdcx } }, rules.coinsPerByte)
    offer = make(travels, { lovelace: ada + travels })
  }
  const short = minLovelace(offer, rules.coinsPerByte) - amountOf(offer.value, 'lovelace')
  if (short > 0n) throw new Error('This is too little to trade. Offer at least 1 ada.')
  if (!readOffer({ ref: '', ...offer }, rules)) throw new Error('This is too little to trade')
  const { inputs, outputs } = select(utxos, [offer], address, rules, {})
  if (outputs.length < 2) throw new Error('Keep a little ada, or you can’t take the offer back')
  return buildTx(inputs, outputs)
}

export interface Contract {
  /** The unlocked output. */
  input: Utxo
  /** Plutus data, in hex. */
  redeemer: string
  script: string
  /** The head's price list for running contracts. It must be named in the transaction. */
  costs: bigint[]
  /** Whose signature the contract asks for, if it asks for one. */
  owner?: string
  /** Steps it may take, if not the usual. */
  budget?: Budget
  /** Only for transactions on Cardano itself, which charges for them. */
  onCardano?: { fee: bigint; atStake: bigint }
}
const unlock = (o: Offer, action: Cbor, costs: bigint[]): Contract => ({ input: o.utxo, redeemer: toHex(encode(action)), script: compiledCode, costs })

const PAYS_OWNER = 0

/** Takes someone's offer. Both sides move in this one transaction, or neither does. */
export function buildAccept(o: Offer, utxos: Utxo[], address: string, rules: Rules, costs: bigint[]): UnsignedTx {
  const { inputs, outputs } = select(utxos, [{ address: o.owner, value: o.price }], address, rules, o.utxo.value)
  return buildTx(inputs, outputs, undefined, unlock(o, constr(1, BigInt(PAYS_OWNER)), costs))
}

/** Only works for the owner. Running a contract needs an output of one's own, as Cardano wants a pledge for it. */
export function buildTakeBack(o: Offer, utxos: Utxo[], address: string, rules: Rules, costs: bigint[]): UnsignedTx {
  const { inputs, outputs } = select(utxos, [], address, rules, o.utxo.value)
  if (!inputs.length) throw new Error('You need a little ada in HydraX to take an offer back')
  return buildTx(inputs, outputs, undefined, { ...unlock(o, constr(0), costs), owner: o.owner })
}

/** What Cardano itself charges, as opposed to a head. Prices of steps are per ten million, to keep them whole. */
export interface CardanoRules {
  coinsPerByte: bigint
  feePerByte: bigint
  feeFixed: bigint
  memoryPrice: bigint
  stepsPrice: bigint
  /** How much is at stake if a contract fails, in percent of the fee. */
  collateralPercent: bigint
  contractCosts: bigint[]
}
export const PRICE_SCALE = 10_000_000n

/** About three times what taking an offer back needs. */
const TAKE_BACK_BUDGET: Budget = [400_000n, 150_000_000n]
const SIGNATURE_BYTES = 110n
/** No honest server comes near this. */
const MAX_FEE = 1_500_000n

/** Takes back an offer that went to Cardano when its head closed. `utxos` is what the owner holds on Cardano. */
export const buildTakeBackOnCardano = (o: Offer, utxos: Utxo[], address: string, c: CardanoRules): UnsignedTx =>
  takeOnCardano([{ ...unlock(o, constr(0), c.contractCosts), owner: o.owner, budget: TAKE_BACK_BUDGET }], utxos, address, c)

/** Takes all that contracts hold for their owner on Cardano itself, and pays the fee from one of the owner's own outputs. */
export function takeOnCardano(contracts: Contract[], utxos: Utxo[], address: string, c: CardanoRules): UnsignedTx {
  const roundUp = (n: bigint, by: bigint) => (n + by - 1n) / by
  const [memory, steps] = contracts.reduce(([m, s], x) => [m + x.budget![0], s + x.budget![1]], [0n, 0n])
  const locked = addValues(...contracts.map((x) => x.input.value))
  const build = (own: Utxo, fee: bigint) => {
    const atStake = roundUp(fee * c.collateralPercent, 100n)
    const back = { address, value: subtract(addValues(own.value, locked), { lovelace: fee }) }
    const left = { address: own.address, value: subtract(own.value, { lovelace: atStake }) }
    if ([back, left].some((out) => amountOf(out.value, 'lovelace') < minLovelace(out, c.coinsPerByte))) return null
    return buildTx([own], [back], undefined, contracts.map((x) => ({ ...x, onCardano: { fee, atStake } })))
  }
  const byAda = utxos.filter((u) => !u.special).sort((a, b) => Number(amountOf(b.value, 'lovelace') - amountOf(a.value, 'lovelace')))
  for (const own of byAda) {
    const draft = build(own, 0n)
    if (!draft) continue
    // The fee takes a few bytes itself, as do the parts that only exist once there is a fee.
    const size = BigInt(draft.hex.length / 2) + 2n * SIGNATURE_BYTES + 30n
    const fee = c.feeFixed + size * c.feePerByte + roundUp(memory * c.memoryPrice + steps * c.stepsPrice, PRICE_SCALE)
    if (fee > MAX_FEE) throw new Error('The Cardano fee looks wrong, so nothing was signed')
    const tx = build(own, fee)
    if (tx) return tx
  }
  throw new Error('This needs about 2 ada at your own address on Cardano, for the fee and as a pledge')
}

export const isOffer = (address: string) => toHex(parseAddress(address).bytes.slice(1)) === hash

/** The contract's rule for practice mode, where no Hydra node runs the real one. */
export function checkOffer(tx: DecodedTx, ref: string, spent: TxOut, isScript: (ref: string) => boolean) {
  const at = parseAddress(spent.address)
  const run = tx.runs.find((r) => r.input === ref)
  if (!spent.datum || !run) throw new Error('Funds held by a script cannot be spent here')
  const t = readTerms(spent.datum, at.networkId)
  const action = run.redeemer as Tag
  if (action.tag === 121) {
    if (!tx.signers.includes(parseAddress(t.owner).paymentKeyHash!)) throw new Error('Only the owner can take an offer back')
    return
  }
  const out = tx.outputs[Number(fieldsOf(action, 1, 1)[0])]
  const price = addValues({ lovelace: t.lovelace, [t.policy + t.name]: t.quantity })
  if (!out || out.address !== t.owner || out.special || !isZero(subtract(out.value, price)) || tx.inputs.some((r) => r !== ref && isScript(r))) throw new Error('This doesn’t pay the price of the offer')
}
