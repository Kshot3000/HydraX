import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { toJson } from '../src/core/api'
import type { Network } from '../src/core/network'
import { type Chain, type ShopEvent, type ShopLine, Shops, reviveChain, reviveCharge } from '../src/core/shops'

const revive = (line: any): ShopLine => {
  if (line.chain) return { chain: reviveChain(line.chain) }
  if (line.charge) return { charge: reviveCharge(line.charge) }
  return line.by ? { ...line, by: { ...line.by, amount: BigInt(line.by.amount) } } : line
}

/** Chains and their sales, also kept in a file with one line for each change. It only ever grows, because these are a shop's books. */
export function openShops(file: string | undefined, network: Network, token: string, tell: (chain: Chain, e: ShopEvent) => void): Shops {
  if (!file) return new Shops(network, token, undefined, tell)
  mkdirSync(dirname(file), { recursive: true })
  const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
  // A sale that can't be written down must not go on, so this may throw.
  const shops = new Shops(network, token, (line) => appendFileSync(file, `${toJson(line)}\n`, { mode: 0o600 }), tell)
  let broken = 0
  for (const line of text.split('\n')) {
    if (!line) continue
    try {
      shops.restore(revive(JSON.parse(line)))
    } catch {
      broken++
    }
  }
  if (broken) console.error(`Skipped ${broken} damaged line(s) in ${file}`)
  // A crash can cut off the last line. The next one must not join it.
  if (text && !text.endsWith('\n')) appendFileSync(file, '\n')
  return shops
}
