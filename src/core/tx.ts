import { blake2b } from '@noble/hashes/blake2.js'
import { concat, fromHex, toHex } from './bytes'
import { type Cbor, Tag, decode, encode, joinArray, joinMap, splitArray, splitMap } from './cbor'
import { addressFromBytes, parseAddress } from './network'
import type { Contract } from './trade'
import type { TxOut, Utxo, Value } from './value'

export const hash256 = (b: Uint8Array) => toHex(blake2b(b, { dkLen: 32 }))
export const hash224 = (b: Uint8Array) => toHex(blake2b(b, { dkLen: 28 }))

const BODY = { inputs: 0n, outputs: 1n, fee: 2n, auxHash: 7n, mint: 9n, scriptHash: 11n, collateral: 13n, signers: 14n, collateralReturn: 16n, collateralTotal: 17n }
const WITNESS = { keys: 0n, redeemers: 5n, plutusV3: 7n }
const PLUTUS_V3 = 2n
const SPEND = 0n
/** Steps a contract may take: memory and time. This is far more than ours needs, and costs nothing in the head. */
const BUDGET: Budget = [2_000_000n, 800_000_000n]
const MESSAGE_LABEL = 674n // CIP-20 transaction message
export const MAX_NOTE_BYTES = 64

const byLengthThenText = (a: string, b: string) => a.length - b.length || (a < b ? -1 : 1)

function valueToCbor(v: Value): Cbor {
  const coin = v.lovelace ?? 0n
  const units = Object.keys(v).filter((u) => u !== 'lovelace' && v[u] !== 0n)
  if (!units.length) return coin
  const policies = [...new Set(units.map((u) => u.slice(0, 56)))].sort(byLengthThenText)
  return [
    coin,
    new Map(
      policies.map((p) => {
        const names = units.filter((u) => u.startsWith(p)).map((u) => u.slice(56)).sort(byLengthThenText)
        return [fromHex(p), new Map(names.map((n) => [fromHex(n), v[p + n]!] as [Cbor, Cbor]))] as [Cbor, Cbor]
      }),
    ),
  ]
}

const outputToCbor = (o: TxOut): Cbor =>
  new Map<Cbor, Cbor>([
    [0n, parseAddress(o.address).bytes],
    [1n, valueToCbor(o.value)],
    ...(o.datum ? [[2n, [1n, new Tag(24, fromHex(o.datum))]] as [Cbor, Cbor]] : []),
  ])

/** The least ada an output may hold. This is a Cardano rule, and Hydra keeps it. */
export function minLovelace(o: TxOut, coinsPerByte: bigint): bigint {
  let need = 0n
  for (;;) {
    const size = encode(outputToCbor({ ...o, value: { ...o.value, lovelace: need } })).length
    const next = BigInt(160 + size) * coinsPerByte
    if (next <= need) return need
    need = next
  }
}

export type Budget = [memory: bigint, steps: bigint]

export interface UnsignedTx {
  hex: string
  txId: string
  inputs: Utxo[]
  outputs: TxOut[]
}

const refToCbor = (ref: string): Cbor => [fromHex(ref.split('#')[0]!), BigInt(ref.split('#')[1]!)]

/** Each contract unlocks one more input, which `outputs` must count in. All of them must run the same script. */
export function buildTx(own: Utxo[], outputs: TxOut[], note?: string, contracts: Contract | Contract[] = []): UnsignedTx {
  const locked = [contracts].flat()
  const [contract] = locked
  const inputs = [...own, ...locked.map((c) => c.input)]
  const refs = inputs.map((u) => u.ref.split('#') as [string, string]).sort((a, b) => (a[0] === b[0] ? +a[1] - +b[1] : a[0] < b[0] ? -1 : 1))
  // Naming the signers makes wallets sign even though they don't track inputs held in a head.
  const signers = [...new Set([...own.map((u) => u.address), ...locked.flatMap((c) => c.owner ?? [])].map((a) => parseAddress(a).paymentKeyHash))].sort()
  if (signers.includes(null)) throw new Error('Funds held by a script cannot be spent here')

  const body = new Map<Cbor, Cbor>([
    [BODY.inputs, new Tag(258, refs.map(([id, ix]) => [fromHex(id), BigInt(ix)]))],
    [BODY.outputs, outputs.map(outputToCbor)],
    [BODY.fee, contract?.onCardano?.fee ?? 0n],
  ])
  let aux: Uint8Array = encode(null)
  if (note) {
    if (new TextEncoder().encode(note).length > MAX_NOTE_BYTES) throw new Error('That note is too long')
    aux = encode(new Map([[MESSAGE_LABEL, new Map([['msg', [note]]])]]))
    body.set(BODY.auxHash, fromHex(hash256(aux)))
  }
  body.set(BODY.signers, new Tag(258, signers.map((s) => fromHex(s!))))

  const witnesses = new Map<Cbor, Cbor>()
  if (contract) {
    const place = new Map(refs.map(([id, ix], i) => [`${id}#${ix}`, BigInt(i)]))
    const runs = locked.map((c) => [place.get(c.input.ref)!, c] as const).sort(([a], [b]) => Number(a - b))
    const redeemers = new Map(runs.map(([at, c]) => [[SPEND, at], [decode(fromHex(c.redeemer)), c.budget ?? BUDGET]] as [Cbor, Cbor]))
    witnesses.set(WITNESS.redeemers, redeemers).set(WITNESS.plutusV3, [fromHex(contract.script)])
    body.set(BODY.scriptHash, fromHex(hash256(concat(encode(redeemers), encode(new Map([[PLUTUS_V3, contract.costs]]))))))
    // Cardano wants a pledge in case a contract fails. In a head it's nothing, so all of it is named as change.
    const pledge = own[0]!
    const atStake = contract.onCardano?.atStake ?? 0n
    body.set(BODY.collateral, new Tag(258, [refToCbor(pledge.ref)]))
    body.set(BODY.collateralReturn, outputToCbor({ address: pledge.address, value: { ...pledge.value, lovelace: pledge.value.lovelace! - atStake } }))
    if (atStake) body.set(BODY.collateralTotal, atStake)
  }

  // Cardano wants the parts of a transaction in the order of their numbers.
  const bodyBytes = encode(new Map([...body].sort(([a], [b]) => Number((a as bigint) - (b as bigint)))))
  const tx = joinArray([bodyBytes, encode(witnesses), encode(true), aux])
  return { hex: toHex(tx), txId: hash256(bodyBytes), inputs, outputs }
}

export interface DecodedTx {
  txId: string
  inputs: string[]
  outputs: TxOut[]
  fee: bigint
  mints: boolean
  valid: boolean
  signatures: { publicKey: Uint8Array; signature: Uint8Array }[]
  /** Hashes of the keys that the transaction says must sign it. */
  signers: string[]
  /** The contracts it runs, by the input they unlock. */
  runs: { input: string; redeemer: Cbor }[]
  note?: string
}

const untag = (v: Cbor | undefined): Cbor | undefined => (v instanceof Tag ? v.value : v)
const list = (v: Cbor | undefined): Cbor[] => {
  const x = untag(v)
  if (x === undefined) return []
  if (!Array.isArray(x)) throw new Error('Unexpected transaction format')
  return x
}
const map = (v: Cbor | undefined): Map<Cbor, Cbor> => {
  if (!(v instanceof Map)) throw new Error('Unexpected transaction format')
  return v
}
const bytes = (v: Cbor | undefined): Uint8Array => {
  if (!(v instanceof Uint8Array)) throw new Error('Unexpected transaction format')
  return v
}
const int = (v: Cbor | undefined): bigint => {
  if (typeof v !== 'bigint') throw new Error('Unexpected transaction format')
  return v
}

function valueFromCbor(v: Cbor | undefined): Value {
  if (typeof v === 'bigint') return { lovelace: v }
  const [coin, assets] = list(v)
  const out: Value = { lovelace: int(coin) }
  for (const [policy, names] of map(assets))
    for (const [name, n] of map(names)) out[toHex(bytes(policy)) + toHex(bytes(name))] = int(n)
  return out
}

function outputFromCbor(v: Cbor): TxOut {
  const [address, value, special] = Array.isArray(v) ? [v[0], v[1], v.length > 2] : [map(v).get(0n), map(v).get(1n), map(v).has(2n) || map(v).has(3n)]
  const raw = bytes(address)
  // Addresses this app can't use, such as Byron ones, stay readable as hex.
  let text: string
  try {
    text = addressFromBytes(raw)
    parseAddress(text)
  } catch {
    text = toHex(raw)
  }
  const data = v instanceof Map ? v.get(2n) : undefined
  const inline = Array.isArray(data) && data[0] === 1n ? untag(data[1]) : undefined
  return { address: text, value: valueFromCbor(value), ...(special && { special: true }), ...(inline instanceof Uint8Array && { datum: toHex(inline) }) }
}

function noteFromAux(aux: Uint8Array | undefined): string | undefined {
  try {
    let v = aux && decode(aux)
    if (v instanceof Tag) v = map(v.value).get(0n)
    if (Array.isArray(v)) v = v[0]
    const msg = map(map(v as Cbor).get(MESSAGE_LABEL)).get('msg')
    return Array.isArray(msg) ? msg.filter((m) => typeof m === 'string').join('') || undefined : undefined
  } catch {
    return undefined
  }
}

/** Redeemers come as a map, or as a list in the older form. */
const runsOf = (v: Cbor | undefined): [purpose: Cbor, at: Cbor, redeemer: Cbor][] =>
  v instanceof Map ? [...v].map(([k, x]) => [list(k)[0]!, list(k)[1]!, list(x)[0]!]) : list(v).map((r) => [list(r)[0]!, list(r)[1]!, list(r)[2]!])

export function decodeTx(hex: string): DecodedTx {
  const [bodyRaw, witnessRaw, validRaw, aux] = splitArray(fromHex(hex))
  if (!bodyRaw || !witnessRaw) throw new Error('Unexpected transaction format')
  const body = map(decode(bodyRaw))
  const witnesses = map(decode(witnessRaw))
  const inputs = list(body.get(BODY.inputs)).map((i) => `${toHex(bytes(list(i)[0]))}#${int(list(i)[1])}`)
  return {
    txId: hash256(bodyRaw),
    inputs,
    outputs: list(body.get(BODY.outputs)).map(outputFromCbor),
    fee: int(body.get(BODY.fee)),
    mints: body.has(BODY.mint),
    valid: !validRaw || decode(validRaw) !== false,
    signatures: list(witnesses.get(WITNESS.keys)).map((w) => ({ publicKey: bytes(list(w)[0]), signature: bytes(list(w)[1]) })),
    signers: list(body.get(BODY.signers)).map((s) => toHex(bytes(s))),
    runs: runsOf(witnesses.get(WITNESS.redeemers)).map(([purpose, at, redeemer]) => ({ input: (purpose === SPEND && inputs[Number(at)]) || '', redeemer })),
    note: noteFromAux(aux),
  }
}

const KEY_WITNESSES = encode(0n)

/** Adds a wallet's signatures (a CIP-30 witness set) and leaves the signed body untouched. */
export function addSignatures(txHex: string, witnessSetHex: string): string {
  const [body, witnesses, ...rest] = splitArray(fromHex(txHex))
  if (!body || !witnesses) throw new Error('Unexpected transaction format')
  const keyWitnesses = (raw: Uint8Array) => list(map(decode(raw)).get(0n))
  const all = new Map([...keyWitnesses(witnesses), ...keyWitnesses(fromHex(witnessSetHex))].map((w) => [toHex(bytes(list(w)[0])), w]))
  const others = splitMap(witnesses).filter(([k]) => toHex(k) !== toHex(KEY_WITNESSES))
  return toHex(joinArray([body, joinMap([[KEY_WITNESSES, encode([...all.values()])], ...others]), ...rest]))
}

/** Reads one entry of a CIP-30 wallet's `getUtxos()`. */
export function decodeWalletUtxo(hex: string): Utxo {
  const [input, output] = list(decode(fromHex(hex)))
  const [id, ix] = list(input)
  return { ref: `${toHex(bytes(id))}#${int(ix)}`, ...outputFromCbor(output!) }
}
