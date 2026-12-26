import { expect, test } from 'vitest'
import { historyCsv, receiptText } from '../src/app/receipts'
import type { Activity } from '../src/core/ledger'
import { buildPayment, buildSend } from '../src/core/payments'
import { PracticeHead } from '../src/core/practiceHead'
import { person, rules, token } from './helpers'

const [alice, bob, carol, dave] = [1, 2, 3, 4].map(person) as [ReturnType<typeof person>, ReturnType<typeof person>, ReturnType<typeof person>, ReturnType<typeof person>]
const nameOf = (a: string) => (a === bob.address ? 'Bob "B" Ray' : `${a.slice(0, 14)}…${a.slice(-6)}`)

test('the history file has a line for each person, and adds up to the balance', async () => {
  const head = new PracticeHead(1)
  head.give(alice.address, 'head', { lovelace: 300_000_000n, [token]: 2_000_000_000n })
  const pay = async (people: typeof bob[], amount: bigint, note?: string) => head.pay(alice.sign(buildPayment(await head.utxos([alice.address]), people.map((p) => ({ address: p.address, amount })), alice.address, rules, note).hex))
  await pay([bob], 1_250_500_000n, 'Rent #0a1b2c3d4e')
  await pay([bob, carol], 2_000_000n, '=HYPERLINK("http://bad")')
  const { split, withdrawal } = buildSend(await head.utxos([alice.address]), [{ address: carol.address, amount: 1_000_000n }, { address: dave.address, amount: 3_000_000n }], alice.address, rules)
  await head.pay(alice.sign(split!.hex))
  await head.withdraw(alice.sign(withdrawal.hex))
  for (let i = 0; i < 60; i++) await pay([bob], 10_000n)

  expect(await head.activity([alice.address])).toHaveLength(50)
  const all = await head.activity([alice.address], true)
  const lines = historyCsv(all, nameOf, 'practice').trimEnd().split('\r\n')
  expect(lines[0]).toBe('\uFEFFDate (UTC),Type,USDCx,Ada,Name,Address,Note,Transaction,Warning')
  expect(lines).toHaveLength(1 + 1 + 2 + 2 + 60)
  expect(lines[1]).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,"Paid",-1250\.50,-1\.\d+,"Bob ""B"" Ray","addr_test1\w+","Rent","\w{64}","Play money, worth nothing"$/)
  expect(lines[2]).toContain(`"'=HYPERLINK(""http://bad"")"`)
  expect(lines[5]).toMatch(new RegExp(`"Sent to Cardano",-3\\.00,-1\\.\\d+,"","${dave.address}"`))
  const cents = lines.slice(1).reduce((n, l) => n + Math.round(Number(l.split(',')[2]) * 100), 0)
  const held = (await head.utxos([alice.address])).reduce((n, u) => n + (u.value[token] ?? 0n), 0n)
  expect(BigInt(cents) * 10_000n).toBe(held - 2_000_000_000n)
  expect(historyCsv(all, nameOf, 'mainnet')).not.toContain('Warning')
})

test('a receipt says what kind of money it was', () => {
  const a: Activity = { id: 'ab'.repeat(32), kind: 'payment', time: Date.UTC(2026, 11, 25, 13, 4), amount: 4_500_000n, lovelace: 1_200_000n, others: [bob.address], note: 'Flat white #0a1b2c3d4e' }
  expect(receiptText(a, nameOf, 'preprod')).toBe(`HydraX receipt\nTest money, worth nothing\nReceived 4.50 USDCx\nfrom Bob "B" Ray, ${bob.address}\nFor Flat white\n2026-12-25 13:04 UTC\nTransaction ${a.id}`)
  expect(receiptText({ ...a, amount: -4_500_000n, lovelace: -1_200_000n }, nameOf, 'mainnet')).toMatch(/^HydraX receipt\nPaid 4\.50 USDCx\nto Bob/)
})
