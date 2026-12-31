import type { Item } from './shops'
import { parseAmount } from './value'

// Lists of stores and items as they come out of a spreadsheet or another system.

/** Splits a CSV or tab-separated file. Quoted cells may hold separators and line breaks. */
export function readTable(text: string): string[][] {
  const first = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0]!
  const separator = first.includes('\t') ? '\t' : first.includes(';') ? ';' : ','
  const rows: string[][] = [[]]
  let cell = ''
  let quoted = false
  const src = text.replace(/^\uFEFF/, '')
  const end = () => {
    rows.at(-1)!.push(cell.trim())
    cell = ''
  }
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!
    if (quoted) {
      if (c !== '"') cell += c
      else if (src[i + 1] === '"') cell += src[++i]
      else quoted = false
    } else if (c === '"' && !cell.trim()) {
      quoted = true
      cell = ''
    } else if (c === separator) end()
    else if (c === '\n') {
      end()
      rows.push([])
    } else if (c !== '\r') cell += c
  }
  end()
  return rows.filter((r) => r.some(Boolean))
}

const yes = (v: string | undefined) => /^(yes|y|true|1|exempt|no tax)$/i.test(v ?? '')
const fail = (line: number, why: string): never => {
  throw new Error(`Line ${line}: ${why}`)
}
/** Skips the first line if it names the columns, which it does when no number is where one should be. */
const body = (rows: string[][], number: number) => (rows[0] && !/\d/.test(rows[0][number] ?? '') ? [rows.slice(1), 2] as const : [rows, 1] as const)

/** code, name, price, group, and whether it's free of sales tax. */
export function readItems(text: string): Item[] {
  const [rows, first] = body(readTable(text), 2)
  const seen = new Set<string>()
  return rows.map(([code, name, price, group, untaxed], i) => {
    const line = i + first
    if (!code || !name) return fail(line, 'an item needs a code and a name')
    if (seen.has(code)) return fail(line, `the code ${code} is there twice`)
    seen.add(code)
    let cost = -1n
    try {
      cost = parseAmount((price ?? '').replace(/^\$\s*/, ''))
    } catch {}
    if (cost < 0n) return fail(line, 'write the price like 12.50')
    return { code, name: name.slice(0, 60), price: cost, ...(group && { group: group.slice(0, 30) }), ...(yes(untaxed) && { untaxed: true }) }
  })
}

export interface StoreRow {
  id: string
  name: string
  tax: number
  registers: number
}
/** Sales tax in percent, as people write it, to thousandths of a percent. */
export function readTax(text: string): number {
  const n = /^\d{1,2}(\.\d{1,3})?$/.test(text.trim().replace(/\s*%$/, '')) ? Math.round(Number.parseFloat(text) * 1000) : -1
  if (n < 0 || n > 50_000) throw new Error('Write the sales tax in percent, like 8.875')
  return n
}

/** number, name, sales tax in percent, and how many registers. */
export function readStores(text: string): StoreRow[] {
  const [rows, first] = body(readTable(text), 3)
  const seen = new Set<string>()
  return rows.map(([id, name, tax, registers], i) => {
    const line = i + first
    if (!id || !name) return fail(line, 'a store needs a number and a name')
    if (seen.has(id)) return fail(line, `store ${id} is there twice`)
    seen.add(id)
    const count = Number(registers || '1')
    if (!Number.isInteger(count) || count < 1 || count > 500) return fail(line, 'a store has 1 to 500 registers')
    try {
      return { id: id.slice(0, 20), name: name.slice(0, 40), tax: readTax(tax || '0'), registers: count }
    } catch (e) {
      return fail(line, (e as Error).message)
    }
  })
}
