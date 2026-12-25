// Compares the app's own transaction code with Cardano's reference library.
import * as CSL from '@emurgo/cardano-serialization-lib-nodejs'
import { expect, test } from 'vitest'
import { fromHex, toHex } from '../src/core/bytes'
import { decode, encode } from '../src/core/cbor'
import { USDCX, checkAddress, parseAddress } from '../src/core/network'
import { buildPayment, tokenOutput } from '../src/core/payments'
import { addSignatures, decodeTx, decodeWalletUtxo, minLovelace } from '../src/core/tx'
import { formatAmount, parseAmount } from '../src/core/value'
import { person, rules, token, utxo } from './helpers'

const alice = person(1)
const bob = person(2)

test('a signed payment reads the same in the reference library', () => {
  const tx = buildPayment([utxo(alice.address, { lovelace: 5_000_000n, [token]: 100_000_000n })], [{ address: bob.address, amount: 25_500_000n }], alice.address, rules, 'Lunch é')
  const signed = alice.sign(tx.hex)
  const ref = CSL.Transaction.from_hex(signed)
  expect(ref.is_valid()).toBe(true)
  expect(CSL.FixedTransaction.from_hex(signed).transaction_hash().to_hex()).toBe(tx.txId)
  expect(ref.body().fee().to_str()).toBe('0')
  const out = ref.body().outputs().get(0)
  expect(out.address().to_bech32()).toBe(bob.address)
  expect(out.amount().multiasset()!.get_asset(CSL.ScriptHash.from_hex(token.slice(0, 56)), CSL.AssetName.new(fromHex(token.slice(56)))).to_str()).toBe('25500000')
  const total = ref.body().outputs().get(1).amount()
  expect(BigInt(total.coin().to_str()) + BigInt(out.amount().coin().to_str())).toBe(5_000_000n)
  expect(CSL.hash_auxiliary_data(ref.auxiliary_data()!).to_hex()).toBe(ref.body().auxiliary_data_hash()!.to_hex())
  const witness = ref.witness_set().vkeys()!.get(0)
  expect(witness.vkey().public_key().verify(fromHex(tx.txId), witness.signature())).toBe(true)
  expect(ref.body().required_signers()!.get(0).to_hex()).toBe(parseAddress(alice.address).paymentKeyHash)
  expect(decodeTx(signed).note).toBe('Lunch é')
})

test('minimum ada matches the reference library', () => {
  for (const amount of [1n, 1_000_000n, 5_000_000_000_000n]) {
    const mine = tokenOutput(bob.address, amount, rules)
    const assets = CSL.MultiAsset.new()
    assets.set_asset(CSL.ScriptHash.from_hex(token.slice(0, 56)), CSL.AssetName.new(fromHex(token.slice(56))), CSL.BigNum.from_str(amount.toString()))
    const out = CSL.TransactionOutput.new(CSL.Address.from_bech32(bob.address), CSL.Value.new_with_assets(CSL.BigNum.from_str(mine.value.lovelace!.toString()), assets))
    const theirs = BigInt(CSL.min_ada_for_output(out, CSL.DataCost.new_coins_per_byte(CSL.BigNum.from_str('4310'))).to_str())
    // The reference library may write outputs in the older, slightly shorter format.
    expect(mine.value.lovelace! - theirs).toBeGreaterThanOrEqual(0n)
    expect(mine.value.lovelace! - theirs).toBeLessThanOrEqual(5n * 4310n)
  }
  expect(minLovelace({ address: bob.address, value: { lovelace: 0n } }, 4310n)).toBeGreaterThan(800_000n)
})

test('adding a signature keeps the signed body and earlier signatures', () => {
  const tx = buildPayment([utxo(alice.address, { lovelace: 5_000_000n, [token]: 5_000_000n })], [{ address: bob.address, amount: 5_000_000n }], alice.address, rules)
  const both = bob.sign(alice.sign(tx.hex))
  expect(decodeTx(both).txId).toBe(tx.txId)
  expect(decodeTx(both).signatures).toHaveLength(2)
  expect(decodeTx(bob.sign(both)).signatures).toHaveLength(2)
  expect(() => addSignatures(tx.hex, 'zz')).toThrow()
})

test('reads wallet outputs, and sets aside those with a datum', () => {
  const input = CSL.TransactionInput.new(CSL.TransactionHash.from_hex('ab'.repeat(32)), 3)
  const out = CSL.TransactionOutput.new(CSL.Address.from_bech32(alice.address), CSL.Value.new(CSL.BigNum.from_str('7000000')))
  const plain = decodeWalletUtxo(CSL.TransactionUnspentOutput.new(input, out).to_hex())
  expect(plain).toEqual({ ref: `${'ab'.repeat(32)}#3`, address: alice.address, value: { lovelace: 7_000_000n } })
  out.set_plutus_data(CSL.PlutusData.new_integer(CSL.BigInt.from_str('1')))
  expect(decodeWalletUtxo(CSL.TransactionUnspentOutput.new(input, out).to_hex()).special).toBe(true)
})

test('CBOR survives a round trip, and bad input is refused', () => {
  for (const hex of ['1bffffffffffffffff', '3903e7', '9f0102ff', 'bf0102ff', '5f41014102ff', 'd9010281182a', '8301820203820405']) expect(() => decode(fromHex(hex))).not.toThrow()
  expect(toHex(encode(decode(fromHex('a201820203182a4100'))))).toBe('a201820203182a4100')
  for (const hex of ['', '82', '5b7fffffffffffffff', '0102', '81'.repeat(5000)]) expect(() => decode(fromHex(hex))).toThrow()
})

test('amounts stay exact', () => {
  expect(parseAmount('1,234.5')).toBe(1_234_500_000n)
  expect(parseAmount('.000001')).toBe(1n)
  expect(formatAmount(1_234_567_890n)).toBe('1,234.56789')
  expect(formatAmount(-500_000n)).toBe('-0.50')
  for (const bad of ['', '.', '-1', '1e5', '0.0000001', 'abc']) expect(() => parseAmount(bad)).toThrow()
})

test('addresses are checked', () => {
  expect(checkAddress(alice.address, 'preprod')).toBe(alice.address)
  expect(() => checkAddress(alice.address, 'mainnet')).toThrow(/test network/)
  expect(() => checkAddress(alice.address.slice(0, -1) + (alice.address.endsWith('q') ? 'p' : 'q'), 'preprod')).toThrow(/not a valid/)
  for (const unit of Object.values(USDCX)) expect(unit).toMatch(/^[0-9a-f]{56}5553444378$/)
})
