import * as CSL from '@emurgo/cardano-serialization-lib-nodejs'
import { expect, test } from 'vitest'
import { accountFrom, entropyFrom, phraseFrom } from '../src/core/keys'
import { buildPayment } from '../src/core/payments'
import { addSignatures } from '../src/core/tx'
import { person, rules, token, utxo } from './helpers'

const hard = (n: number) => n + 0x8000_0000
const seeds = [16, 20, 32].flatMap((size) => [1, 77, 200, 255].map((n) => Uint8Array.from({ length: size }, (_, i) => (n * (i + 3) + size) & 255)))

test('phone wallet addresses and signatures match other Cardano wallets', () => {
  for (const entropy of seeds) {
    const account = CSL.Bip32PrivateKey.from_bip39_entropy(entropy, new Uint8Array()).derive(hard(1852)).derive(hard(1815)).derive(hard(0))
    const [pay, stake] = [0, 2].map((role) => account.derive(role).derive(0).to_raw_key())
    for (const network of ['preprod', 'mainnet'] as const) {
      const address = CSL.BaseAddress.new(network === 'mainnet' ? 1 : 0, CSL.Credential.from_keyhash(pay!.to_public().hash()), CSL.Credential.from_keyhash(stake!.to_public().hash()))
      expect(accountFrom(entropy, network).address).toBe(address.to_address().to_bech32())
    }
    const me = accountFrom(entropy, 'preprod')
    const tx = buildPayment([utxo(me.address, { lovelace: 5_000_000n, [token]: 9_000_000n })], [{ address: person(2).address, amount: 1_000_000n }], me.address, rules)
    const signed = CSL.FixedTransaction.from_hex(addSignatures(tx.hex, me.sign(tx.hex)))
    const witness = signed.witness_set().vkeys()!.get(0)
    const id = signed.transaction_hash().to_bytes()
    expect(witness.vkey().public_key().to_hex()).toBe(pay!.to_public().to_hex())
    expect(witness.signature().to_hex()).toBe(pay!.sign(id).to_hex())
    expect(pay!.to_public().verify(id, witness.signature())).toBe(true)
  }
})

test('recovery phrases', () => {
  for (const entropy of seeds) expect(entropyFrom(phraseFrom(entropy))).toEqual(entropy)
  const known = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
  expect(phraseFrom(new Uint8Array(16))).toBe(known)
  expect(entropyFrom(` ${known.toUpperCase().replaceAll(' ', '\n 1. ')} `)).toEqual(new Uint8Array(16))
  expect(() => entropyFrom(known.replace('about', 'abuot'))).toThrow('abuot')
  expect(() => entropyFrom(known.replace('about', 'abandon'))).toThrow('order')
  expect(() => entropyFrom('abandon about')).toThrow('This has 2')
})
