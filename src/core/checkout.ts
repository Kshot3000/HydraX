import type { Head, Status } from './api'
import { buildSale, checkDrawer } from './drawer'
import type { Rules } from './payments'
import { decodeTx } from './tx'

export interface ShopBill {
  /** The head office that gets the money. */
  to: string
  /** The register, whose drawer takes it. */
  till: string
  amount: bigint
  ref: string
  /** What goes with the payment. It ends with the reference. */
  note: string
}
export interface Payer {
  address: string
  addresses: string[]
  /** Returns the signed transaction. */
  sign(txHex: string): Promise<string>
}

const TRIES = 5
export const GONE = 'This bill was already paid or cancelled. Ask for a new one.'

/**
 * Pays a bill into the drawer of a chain's register. Null means that it has no drawer, so it takes a plain payment.
 * Two customers can reach for one drawer at the same moment. Then the second tries again, but only if its bill is
 * still unpaid.
 */
export async function payRegister(head: Head, status: Pick<Status, 'network' | 'contractCosts'>, rules: Rules, bill: ShopBill, payer: Payer): Promise<{ confirmed: boolean; txId: string } | null> {
  for (let left = TRIES; ; left--) {
    const [found, open, utxos] = await Promise.all([head.drawer(bill.till, bill.to), head.tillBill(bill.till, bill.ref), head.utxos(payer.addresses)])
    if (!found) return null
    if (open?.ref !== bill.ref) throw new Error(GONE)
    const drawer = checkDrawer(found, status.network, bill.to, bill.till, rules.token)
    const signed = await payer.sign(buildSale(drawer, bill.amount, utxos, payer.address, rules, status.contractCosts, bill.note).hex)
    try {
      return { confirmed: await head.pay(signed), txId: decodeTx(signed).txId }
    } catch (e) {
      if (left <= 1 || !/already spent/.test((e as Error).message)) throw e
      await new Promise((r) => setTimeout(r, 40 + Math.random() * 120))
    }
  }
}
