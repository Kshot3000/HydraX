import { expect, test } from 'vitest'
import { HEAD_BUSY } from '../src/core/api'
import { balance } from '../src/core/payments'
import { type Payout, left, planPayout, readList, runPayout, shortOf } from '../src/core/payout'
import { PracticeHead } from '../src/core/practiceHead'
import { person, rules, token } from './helpers'

const alice = person(1)
const crowd = Array.from({ length: 75 }, (_, i) => person(20 + i).address)
const [a, b, c] = crowd as [string, string, string]

test('reads lists as people really write them', () => {
  const read = (text: string) => readList(text, 'preprod', [alice.address])
  const rows = (text: string) => read(text).rows.map((r) => [r.address, r.amount])
  const both = [[a, 12_500_000n], [b, 1_250_000_000n]]
  expect(rows(`${a}, 12.50\n${b}, 1250`)).toEqual(both)
  expect(rows(`Name\tWallet\tAmount\r\nMaya\t${a}\t12.5\r\nSam 2\t${b}\t1,250.00\r\n`)).toEqual(both)
  expect(rows(`\uFEFF"Amount";"Address"\n"$12.50";"${a}"\n"1,250.00 USDCx";"${b}"`)).toEqual(both)
  expect(rows(`${a} 12.50\n\n${b} 1250`)).toEqual(both)
  expect(read(`${a},1\n${a},2`)).toMatchObject({ problems: [], repeated: [a] })
  const wrong: [string, RegExp][] = [
    [`${a};12,50`, /1250\.50/], // twelve and a half in much of the world, never 1250
    [`${a},12,50`, /More than one number/],
    [`${a},1.250,00`, /More than one number/],
    [`${a}`, /No amount/],
    [`${a},0`, /zero/],
    [`${a},-5`, /1250\.50/],
    [`${a},${b},5`, /More than one address/],
    [`${a.slice(0, -1)}q,5`, /not a valid/],
    ['addr1vz9ftj8dtzpsd65gsc94fl0l5rs8e8nz0exnhnmnvhm74eqqqqqqq,5', /valid|mainnet/],
    [`${alice.address},5`, /your own/],
    ['Maya,5', /No Cardano address/],
  ]
  for (const [text, why] of wrong) expect(read(text), text).toMatchObject({ rows: [], problems: [{ line: 1, text: expect.stringMatching(why) }] })
})

async function setUp() {
  const head = new PracticeHead(5)
  head.give(alice.address, 'head', { lovelace: 200_000_000n, [token]: 100_000_000n })
  for (const who of crowd.slice(0, 52)) head.give(who, 'head', { lovelace: 1_500_000n })
  const rows = crowd.map((address, i) => ({ address, amount: BigInt(i + 1) * 10_000n, line: i + 1 }))
  let kept = await planPayout(head, rows)
  const runner = { head, address: alice.address, addresses: [alice.address], rules, wait: 1, progress: () => {}, stopped: () => false, sign: async (tx: { hex: string }) => alice.sign(tx.hex), save: (p: Payout) => void (kept = JSON.parse(JSON.stringify(p, (_, x) => (typeof x === 'bigint' ? `${x}n` : x)), (_, x) => (/^\d+n$/.test(x) ? BigInt(x.slice(0, -1)) : x))) }
  const everyone = async () => {
    await new Promise((r) => setTimeout(r, 30))
    const got = await Promise.all(crowd.map(async (x, i) => balance(i < 52 ? await head.utxos([x]) : head.cardanoUtxos([x]), token)))
    expect(got).toEqual(rows.map((r) => r.amount))
    expect(balance(await head.utxos([alice.address]), token)).toBe(100_000_000n - rows.reduce((n, r) => n + r.amount, 0n))
  }
  return { head, rows, runner, everyone, kept: () => kept }
}

test('pays a long list in batches, in the head and on Cardano', async () => {
  const { head, rows, runner, everyone, kept } = await setUp()
  expect(kept().batches.map((x) => [x.cardano, x.rows.length])).toEqual([[false, 50], [false, 2], [true, 20], [true, 3]])
  expect(shortOf(await head.utxos([alice.address]), rows, rules)).toBeNull()
  expect(shortOf(await head.utxos([alice.address]), [{ address: c, amount: 100_000_001n }], rules)).toMatch(/0\.000001 more USDCx/)
  await runPayout(kept(), runner)
  expect(left(kept())).toEqual([])
  await everyone()
})

test('nobody is paid twice, whatever goes wrong on the way', async () => {
  // Breaks at every call in turn, before it reaches the head or after, and then starts again from what was kept.
  for (const lost of ['before', 'after'] as const)
    for (let at = 1; at <= 6; at++) {
      const { head, runner, everyone, kept } = await setUp()
      let calls = 0
      const flaky = <T>(act: (hex: string) => Promise<T>) => async (hex: string) => {
        const breaks = ++calls === at
        if (breaks && lost === 'before') throw new Error(HEAD_BUSY)
        const answer = await act(hex)
        if (breaks) throw new Error('Could not reach the HydraX server')
        return answer
      }
      const pay = flaky(head.pay.bind(head))
      const withdraw = flaky(head.withdraw.bind(head))
      const crash = new Proxy(head, { get: (h, k) => (k === 'pay' ? pay : k === 'withdraw' ? withdraw : k === 'activity' && calls === at ? () => Promise.reject(new Error('closed')) : typeof h[k as keyof PracticeHead] === 'function' ? (h[k as keyof PracticeHead] as Function).bind(h) : h[k as keyof PracticeHead]) })
      await expect(runPayout(kept(), { ...runner, head: crash })).rejects.toThrow('closed')
      expect(left(kept()).length).toBeGreaterThan(0)
      await runPayout(kept(), runner)
      await everyone()
    }
})

test('a declined signature leaves the batch to be paid later', async () => {
  const { runner, everyone, kept } = await setUp()
  let n = 0
  const sign = async (tx: { hex: string }) => {
    if (++n === 2) throw new Error('You cancelled this in your wallet')
    return alice.sign(tx.hex)
  }
  await expect(runPayout(kept(), { ...runner, sign })).rejects.toThrow('cancelled')
  expect(kept().batches.map((x) => x.state)).toEqual(['sent', 'waiting', 'waiting', 'waiting'])
  await runPayout(kept(), runner)
  await everyone()
})
