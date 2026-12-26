import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, truncateSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { openHistory } from '../server/historyFile'
import { HeadMirror } from '../server/mirror'
import { type HydraEvent, toHydraUtxo } from '../server/hydra'
import { buildPayment, buildSend } from '../src/core/payments'
import { person, rules, token, utxo } from './helpers'

const [alice, bob, carol] = [1, 2, 3].map(person) as [ReturnType<typeof person>, ReturnType<typeof person>, ReturnType<typeof person>]
const fresh = () => join(mkdtempSync(join(tmpdir(), 'hydrax-history-')), 'deep/preprod.jsonl')
const seen = (h: ReturnType<typeof openHistory>, who = alice) => h.view([who.address], token, Infinity)

/** What a node tells: one payment, one finished withdrawal, one payment, and a withdrawal still on its way. */
function story() {
  const start = utxo(alice.address, { lovelace: 50_000_000n, [token]: 100_000_000n })
  let minute = 0
  const at = () => new Date(Date.UTC(2026, 11, 26, 1, minute++)).toISOString()
  const events: HydraEvent[] = [{ tag: 'Greetings', timestamp: at(), headStatus: 'Open', chainSyncedStatus: 'InSync', snapshotUtxo: toHydraUtxo([start]) }]
  const pay = (from: typeof start, amount: bigint) => {
    const tx = buildPayment([from], [{ address: bob.address, amount }], alice.address, rules, 'Tea #0a1b2c3d4e')
    events.push({ tag: 'SnapshotConfirmed', timestamp: at(), snapshot: { confirmed: [{ cborHex: alice.sign(tx.hex) }] } })
    return { ...tx.outputs[1]!, ref: `${tx.txId}#1` }
  }
  const leave = (from: typeof start, done: boolean) => {
    const { split, withdrawal } = buildSend([from], [{ address: carol.address, amount: 5_000_000n }], alice.address, rules)
    const tx = { cborHex: alice.sign(withdrawal.hex) }
    events.push({ tag: 'SnapshotConfirmed', timestamp: at(), snapshot: { confirmed: [{ cborHex: alice.sign(split!.hex) }] } })
    events.push({ tag: 'DecommitRequested', timestamp: at(), decommitTx: tx }, { tag: 'DecommitApproved', timestamp: at(), decommitTxId: withdrawal.txId, utxoToDecommit: {} })
    if (done) events.push({ tag: 'DecommitFinalized', timestamp: at(), distributedUTxO: {} })
    return { ...split!.outputs[1]!, ref: `${split!.txId}#1` }
  }
  leave(pay(leave(pay(start, 1_000_000n), true), 2_000_000n), false)
  return events
}
const EXPECTED = [['withdrawal', true], ['payment', undefined], ['withdrawal', undefined], ['payment', undefined]]
const kinds = (h: ReturnType<typeof openHistory>) => seen(h).map((a) => [a.kind, a.pending])

test('the history is back after a restart, also while the node is still repeating it', () => {
  const file = fresh()
  const events = story()
  const first = new HeadMirror(token, openHistory(file))
  first.reset()
  for (const e of events) first.handle(e)
  const before = seen(first.history)
  expect(kinds(first.history)).toEqual(EXPECTED)
  expect(statSync(file).mode & 0o077).toBe(0)

  const second = new HeadMirror(token, openHistory(file))
  expect(seen(second.history)).toEqual(before)
  expect(second.history.paidWith('0a1b2c3d4e', bob.address, token)).toHaveLength(2)
  second.reset()
  for (const e of events) {
    second.handle(e)
    expect(seen(second.history)).toEqual(before) // the old withdrawal arriving again doesn't finish the new one
  }
  // Two payments, two withdrawals with a split each, and one arrival: nothing was written twice.
  expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(7)
  second.handle({ tag: 'DecommitFinalized', distributedUTxO: {} })
  expect(seen(openHistory(file))[0]!.pending).toBeUndefined()
  // Another head knows nothing of these payments, and they stay.
  const third = new HeadMirror(token, openHistory(file))
  third.reset()
  third.handle({ tag: 'Greetings', headStatus: 'Open', chainSyncedStatus: 'InSync', snapshotUtxo: {} })
  expect(seen(third.history)).toHaveLength(4)
})

test('payments missed while the server was down take their place in time', () => {
  const file = fresh()
  const events = story()
  const all = new HeadMirror(token, openHistory(fresh()))
  for (const e of events) all.handle(e)
  const lines = all.history.all
  const part = openHistory(file)
  part.add(lines[0]!)
  part.add(lines.at(-1)!)
  const later = new HeadMirror(token, openHistory(file))
  later.reset()
  for (const e of events) later.handle(e)
  expect(seen(later.history)).toEqual(seen(all.history))
  expect(seen(openHistory(file))).toEqual(seen(all.history))
})

test('a crash while writing, a damaged line or a full disk loses as little as possible', () => {
  const file = fresh()
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
  const mirror = new HeadMirror(token, openHistory(file))
  for (const e of story()) mirror.handle(e)
  const before = seen(mirror.history)
  truncateSync(file, statSync(file).size - 40)
  const cut = openHistory(file)
  expect(seen(cut)).toEqual(before.slice(1))
  expect(existsSync(`${file}.damaged`)).toBe(true)
  cut.add(mirror.history.all.at(-1)!)
  expect(seen(openHistory(file))).toEqual(before)
  appendFileSync(file, '{"id":"x"}\n\u0000\u0000\n[]\nnull\n')
  expect(seen(openHistory(file))).toEqual(before)

  const lost = fresh()
  const h = openHistory(lost)
  rmSync(join(lost, '..'), { recursive: true })
  for (const e of mirror.history.all) h.add(e)
  expect(seen(h)).toHaveLength(4)
  expect(quiet.mock.calls.filter(([m]) => String(m).startsWith('Could not write'))).toHaveLength(1)
  quiet.mockRestore()
})

test('only the newest payments are kept, and a replay does not bring the old ones back', () => {
  const file = fresh()
  const entry = (n: number) => ({ id: `${n}`, kind: 'payment' as const, time: n, from: [], to: [{ address: alice.address, value: { lovelace: 1n, [token]: BigInt(n) } }], note: `#${String(n).padStart(10, '0')}` })
  const h = openHistory(file, 10)
  for (let n = 1; n <= 25; n++) h.add(entry(n))
  for (let n = 1; n <= 25; n++) h.add(entry(n))
  const ids = Array.from({ length: 10 }, (_, i) => `${25 - i}`)
  expect(seen(h).map((a) => a.id)).toEqual(ids)
  expect(h.paidWith('0000000003', alice.address, token)).toEqual([])
  expect(seen(openHistory(file, 10)).map((a) => a.id)).toEqual(ids)
  expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(10)
})
