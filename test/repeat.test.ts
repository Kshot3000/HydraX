import { beforeEach, expect, test } from 'vitest'
import { newRequest, payersOf, readRequest, requestLink } from '../src/app/paymentLink'
import type { Head } from '../src/core/api'
import { balance, buildPayment } from '../src/core/payments'
import { PracticeHead } from '../src/core/practiceHead'
import { type Payer, type Repeat, UNSURE, dateOf, dueNow, payNext } from '../src/core/repeat'
import { person, rules, token } from './helpers'

const [maya, shop] = [person(1), person(2)] as const
const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 9, 30).getTime()
const repeat: Repeat = { ref: '0a1b2c3d4e', to: shop.address, amount: 5_000_000n, note: 'Coffee club', every: 'month', times: 3, start: at(2027, 1, 31), done: 0 }

let head: PracticeHead
let kept: Repeat
let payer: Payer
beforeEach(() => {
  head = new PracticeHead(1)
  for (let i = 0; i < 2; i++) head.give(maya.address, 'head', { lovelace: 10_000_000n, [token]: 20_000_000n })
  kept = repeat
  payer = { head, address: maya.address, addresses: [maya.address], rules, lag: 0, sign: async (tx) => maya.sign(tx.hex), save: (r) => void (kept = r) }
})
/** A head that acts differently in one way. */
const but = (change: Partial<Head>): Payer => ({ ...payer, head: new Proxy(head, { get: (h, k) => change[k as keyof Head] ?? (h[k as keyof PracticeHead] as unknown as () => void).bind(h) }) as unknown as Head })
const got = async () => balance(await head.utxos([shop.address]), token)

test('monthly dates keep their day, and use the last day of shorter months', () => {
  expect([0, 1, 2, 3, 13].map((n) => dateOf(repeat, n))).toEqual([at(2027, 1, 31), at(2027, 2, 28), at(2027, 3, 31), at(2027, 4, 30), at(2028, 2, 29)])
  expect(dateOf({ start: at(2026, 12, 28), every: 'week' }, 2)).toBe(at(2027, 1, 11))
})

test('only dates that have come are due, and never more than were approved', () => {
  expect(dueNow(repeat, at(2027, 1, 30))).toBe(0)
  expect(dueNow(repeat, repeat.start)).toBe(1)
  expect(dueNow({ ...repeat, done: 1 }, at(2027, 2, 27))).toBe(0)
  expect(dueNow({ ...repeat, done: 1 }, at(2027, 2, 28))).toBe(1)
  expect(dueNow({ ...repeat, done: 1 }, at(2030, 1, 1))).toBe(2)
})

test('pays the approved number of times and then stops', async () => {
  for (let i = 0; i < 5; i++) await payNext(kept, payer)
  expect(kept.done).toBe(3)
  expect(await got()).toBe(15_000_000n)
  expect((await head.activity([shop.address])).map((a) => a.note)).toEqual(['Coffee club #0a1b2c3d02', 'Coffee club #0a1b2c3d01', 'Coffee club #0a1b2c3d00'])
})

test('an answer that got lost does not lead to a second payment', async () => {
  const lost = but({ pay: async (hex) => (await head.pay(hex), Promise.reject(new Error('offline'))) })
  await expect(payNext(kept, lost)).rejects.toThrow('offline')
  expect(kept).toMatchObject({ done: 0, sending: { txId: expect.any(String) } })
  await payNext(kept, payer)
  expect(kept).toMatchObject({ done: 1, sending: undefined })
  expect(await got()).toBe(5_000_000n)
})

test('a payment that never arrived is sent again as it was', async () => {
  await expect(payNext(kept, but({ pay: () => Promise.reject(new Error('offline')) }))).rejects.toThrow('offline')
  const { txId } = kept.sending!
  await payNext(kept, { ...payer, sign: () => Promise.reject(new Error('must not sign again')) })
  expect(kept.done).toBe(1)
  expect((await head.activity([shop.address]))[0]!.id).toBe(txId)
})

test('when its money went elsewhere, it is signed anew only if the history proves that', async () => {
  await expect(payNext(kept, but({ pay: () => Promise.reject(new Error('offline')) }))).rejects.toThrow('offline')
  const other = buildPayment(await head.utxos([maya.address]), [{ address: shop.address, amount: 21_000_000n }], maya.address, rules)
  await head.pay(maya.sign(other.hex))
  const stuck = kept
  // A server without that history can't tell, so nothing is paid.
  await expect(payNext(kept, but({ activity: async () => [] }))).rejects.toThrow(UNSURE)
  expect(kept).toBe(stuck)
  await payNext(kept, payer)
  expect(kept.done).toBe(1)
  expect(await got()).toBe(26_000_000n)
})

test('nothing is sent when it could not be kept first, or when the money is short', async () => {
  const full = { ...payer, save: () => { throw new Error('full') } }
  await expect(payNext(kept, full)).rejects.toThrow('full')
  await expect(payNext({ ...kept, amount: 41_000_000n }, payer)).rejects.toThrow('enough USDCx')
  expect(await got()).toBe(0n)
})

test('a link carries what is asked, and an unclear one is refused', async () => {
  const r = { ...newRequest(shop.address, 5_000_000n, 'Coffee club'), repeat: { every: 'month' as const, times: 12 } }
  const link = requestLink(r, 'https://x/')
  const hash = link.slice(link.indexOf('#'))
  expect(readRequest(hash, 'preprod')).toEqual(r)
  for (const bad of ['times=0', 'times=1', 'times=61', 'times=1.5', 'times=', 'none=1']) expect(() => readRequest(hash.replace('times=12', bad), 'preprod')).toThrow('incomplete')
  expect(() => readRequest(hash.replace('every=month', 'every=second'), 'preprod')).toThrow('incomplete')
  // The shop sees the first payment arrive.
  await payNext({ ...repeat, ref: r.ref, times: 12 }, payer)
  expect(payersOf(r, await head.activity([shop.address]))).toEqual([maya.address])
})
