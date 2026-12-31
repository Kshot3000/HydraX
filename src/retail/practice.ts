import { type Wallet, practiceWallet } from '../app/wallets'
import type { Status } from '../core/api'
import { payRegister } from '../core/checkout'
import { DRAWERS_AT_ONCE, buildFloats, buildOpen } from '../core/drawer'
import { USDCX } from '../core/network'
import { PracticeHead } from '../core/practiceHead'
import { newRegister, registerKey } from '../core/registerKeys'
import { type Chain, type Desk, type Item, chargeNote, sum, taxOn } from '../core/shops'
import { newTillKey } from '../core/till'
import { type UnsignedTx, addSignatures } from '../core/tx'

// A made-up chain with play money. Its payments are real transactions, checked by a head that runs in this page.

const PLACES: [name: string, tax: number, registers: number][] = [
  ['Harbor Street', 8875, 6], ['Old Mill', 6250, 5], ['Union Square', 8875, 8], ['Pine & 4th', 7000, 4], ['Station Hall', 8250, 6], ['Lakeshore', 5500, 4],
  ['North Gate', 6000, 5], ['Canal Walk', 7250, 4], ['Airport West', 8250, 8], ['Cedar Hill', 4500, 3], ['Market Row', 8875, 6], ['Riverside', 6875, 4],
  ['Fairground', 7750, 5], ['Beacon Park', 6250, 4], ['South Pier', 7000, 4], ['Granary', 5500, 3], ['University', 8250, 7], ['Foundry', 6000, 4],
  ['Orchard Lane', 4500, 3], ['Civic Center', 8875, 6], ['Westfield', 7250, 5], ['Summit', 6875, 3], ['Bridgeport', 6350, 4], ['Garden City', 8625, 5],
]
const ITEMS: [code: string, name: string, price: string, group: string, untaxed?: boolean][] = [
  ['4011', 'Bananas', '1.25', 'Produce', true], ['4030', 'Kiwis, bag', '3.40', 'Produce', true], ['4046', 'Avocado', '1.50', 'Produce', true], ['4065', 'Green pepper', '0.95', 'Produce', true], ['4087', 'Tomatoes', '2.80', 'Produce', true],
  ['5001', 'Sourdough loaf', '5.50', 'Bakery', true], ['5002', 'Butter croissant', '2.75', 'Bakery', true], ['5003', 'Cinnamon roll', '3.25', 'Bakery'], ['5004', 'Bagels, six', '4.80', 'Bakery', true],
  ['6001', 'Flat white', '4.50', 'Drinks'], ['6002', 'Cold brew', '4.95', 'Drinks'], ['6003', 'Orange juice', '6.20', 'Drinks', true], ['6004', 'Sparkling water', '1.80', 'Drinks'], ['6005', 'Lemonade', '3.10', 'Drinks'],
  ['7001', 'Olive oil', '12.50', 'Pantry', true], ['7002', 'Pasta', '2.20', 'Pantry', true], ['7003', 'Dark chocolate', '3.60', 'Pantry'], ['7004', 'Peanut butter', '5.40', 'Pantry', true], ['7005', 'Coffee beans', '14.90', 'Pantry', true],
  ['8001', 'Dish soap', '4.10', 'Home'], ['8002', 'Paper towels', '7.80', 'Home'], ['8003', 'Beeswax candle', '9.00', 'Home'], ['8004', 'Tote bag', '6.00', 'Home'], ['8005', 'Batteries, eight', '11.20', 'Home'],
]
const SHOPPERS = 80

export interface PracticeChain {
  head: PracticeHead
  chainKey: string
  office: Wallet
  customer: Wallet
  shoppers: Wallet[]
  chain: Chain
  desk: Desk
  /** The register on this page. */
  registerKey: string
  status: Status
}

export async function practiceChain(): Promise<PracticeChain> {
  const head = new PracticeHead()
  const token = USDCX.preprod
  const chainKey = newTillKey()
  const office = practiceWallet('Head office', head)
  const customer = practiceWallet('You', head)
  const shoppers = Array.from({ length: SHOPPERS }, (_, i) => practiceWallet(`Shopper ${i + 1}`, head))
  head.give(office.address, 'head', { lovelace: 5_000_000_000n, [token]: 10_000_000_000n })
  head.give(customer.address, 'head', { lovelace: 12_000_000n, [token]: 240_000_000n })
  for (const s of shoppers) head.give(s.address, 'head', { lovelace: 5_000_000n, [token]: 1_000_000_000_000n })
  let n = 0
  const desk = head.desk(chainKey)
  const items = ITEMS.map(([code, name, price, group, untaxed]): Item => ({ code, name, price: BigInt(Math.round(Number(price) * 100)) * 10_000n, group, ...(untaxed && { untaxed }) }))
  const stores = PLACES.map(([name, tax, count], i) => ({ id: String(i + 1).padStart(3, '0'), name, tax, registers: Array.from({ length: count }, (_, r) => newRegister(chainKey, n++, `Register ${r + 1}`, 'preprod')) }))
  const chain = await desk.save({ name: 'Lantern Market', owner: office.address, stores, items, next: n })
  const status = await head.status()
  const rules = { token, coinsPerByte: status.coinsPerByte }
  const send = async (tx: UnsignedTx) => head.pay(addSignatures(tx.hex, await office.sign(tx.hex)))
  const all = stores.flatMap((s) => s.registers)
  const own = () => head.utxos([office.address])
  for (let i = 0; i < all.length; i += DRAWERS_AT_ONCE) await send(buildOpen(all.slice(i, i + DRAWERS_AT_ONCE).map((r) => r.id), await own(), office.address, 'preprod', rules))
  await send(buildFloats(all.slice(0, 6).map((r) => r.float), 50_000_000n, await own(), office.address, rules))
  return { head, chainKey, office, customer, shoppers, chain, desk, registerKey: registerKey(chainKey, 0), status }
}

/** Sells at every register as fast as this device can sign and check the payments. */
export function startRush(p: PracticeChain, chain: () => Chain, told: (salesPerSecond: number) => void): () => void {
  let on = true
  const rules = { token: USDCX.preprod, coinsPerByte: p.status.coinsPerByte }
  const pick = <T,>(all: T[]) => all[Math.floor(Math.random() * all.length)]!
  const recent: number[] = []
  let next = 0
  const sell = async () => {
    const { stores, items, owner } = chain()
    const store = pick(stores)
    const register = pick(store.registers)
    // A register on this page's screen belongs to whoever is using it.
    if (!register || register.n === 0 || !items.length) return
    const basket = Array.from({ length: 1 + Math.floor(Math.random() * 4) }, () => ({ item: pick(items), count: 1 + Math.floor(Math.random() * 2) }))
    const cost = (b: typeof basket) => sum(b, (e) => e.item.price * BigInt(e.count))
    const tax = taxOn(cost(basket.filter((e) => !e.item.untaxed)), store.tax)
    const c = await p.head.desk(registerKey(p.chainKey, register.n)).charge({ amount: cost(basket) + tax, tax, lines: basket.map(({ item, count }) => ({ name: item.name, count, price: item.price })) })
    const who = p.shoppers[next++ % p.shoppers.length]!
    await payRegister(p.head, p.status, rules, { to: owner, till: register.id, amount: c.amount, ref: c.id, note: chargeNote(c) }, { address: who.address, addresses: who.addresses, sign: async (hex) => addSignatures(hex, await who.sign(hex)) })
    recent.push(performance.now())
  }
  const work = async () => {
    while (on) {
      // Leaves half of each frame to the page itself.
      const until = performance.now() + 8
      do await sell().catch(() => {})
      while (on && performance.now() < until)
      const now = performance.now()
      while (recent[0]! < now - 1000) recent.shift()
      await new Promise((r) => setTimeout(r, 6))
    }
  }
  const timer = setInterval(() => told(recent.length), 500)
  void work()
  return () => {
    on = false
    clearInterval(timer)
  }
}
