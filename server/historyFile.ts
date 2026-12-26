import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { readOut, toJson } from '../src/core/api'
import { type Entry, History } from '../src/core/ledger'

type Line = Entry | { settled: string }

const readEntry = (e: Entry): Entry => ({ ...e, from: e.from.map(readOut), to: e.to.map(readOut), ...(e.sentTo && { sentTo: e.sentTo.map(readOut) }) })

/**
 * A history that is also kept in a file, one line for each payment as it happens. So it outlives this server,
 * the Hydra node and even the head. The node's own replay only has to add what was missed.
 */
export function openHistory(file: string, limit?: number): History {
  mkdirSync(dirname(file), { recursive: true })
  const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
  let broken = 0
  let lines = 0
  let loading = true
  let failing = false
  const history = new History(limit, (line: Line) => {
    if (loading) return
    try {
      appendFileSync(file, `${toJson(line)}\n`, { mode: 0o600 })
      failing = false
    } catch (e) {
      // Payments matter more than their history, so they go on.
      if (!failing) console.error('Could not write the payment history:', (e as Error).message)
      failing = true
    }
  })
  for (const raw of text.split('\n')) {
    if (!raw) continue
    lines++
    try {
      const line = JSON.parse(raw) as Line
      if ('settled' in line) history.settle(line.settled)
      else history.add(readEntry(line))
    } catch {
      broken++
    }
  }
  // A crash can cut off the last line. Writing the file anew drops that, and whatever is too old to keep.
  if (broken || (text && !text.endsWith('\n')) || lines > 2 * history.all.length) {
    if (broken) console.error(`Skipped ${broken} damaged line(s) in ${file}. The damaged file is kept next to it.`)
    if (broken) writeFileSync(`${file}.damaged`, text, { mode: 0o600 })
    writeFileSync(`${file}.new`, history.all.map((e) => `${toJson(e)}\n`).join(''), { mode: 0o600 })
    renameSync(`${file}.new`, file)
  }
  loading = false
  return history
}
