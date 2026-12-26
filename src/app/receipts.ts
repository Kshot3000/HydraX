import type { Activity } from '../core/ledger'
import type { Network } from '../core/network'
import { formatAmount } from '../core/value'
import { showNote } from './paymentLink'

type NameOf = (address: string) => string
/** What kind of money this was, because nobody should take a receipt for test money as real. */
export type Money = Network | 'practice'
const NOT_REAL: Record<Money, string> = { mainnet: '', preprod: 'Test money, worth nothing', practice: 'Play money, worth nothing' }

const TYPES = { payment: ['Received', 'Paid'], deposit: ['Added from Cardano', 'Added from Cardano'], withdrawal: ['Sent to Cardano', 'Sent to Cardano'] } as const
const typeOf = (a: Activity) => TYPES[a.kind][a.amount < 0n || (a.amount === 0n && a.lovelace < 0n) ? 1 : 0]
const size = (n: bigint) => (n < 0n ? -n : n)

/** Who was on the other side, and with how much each. */
export const partsOf = (a: Activity) => a.parts ?? [{ address: a.others[0] ?? '', amount: size(a.amount), lovelace: size(a.lovelace) }]

/** One payment in words, to send to someone or keep. */
export function receiptText(a: Activity, nameOf: NameOf, money: Money): string {
  const what = a.amount === 0n ? `${formatAmount(size(a.lovelace))} ada` : `${formatAmount(size(a.amount))} USDCx`
  const to = a.kind === 'payment' && typeOf(a) === 'Received' ? 'from' : 'to'
  const people = partsOf(a).filter((p) => p.address)
  const who = people.map((p) => {
    const name = nameOf(p.address)
    return `${to} ${name.includes('…') ? '' : `${name}, `}${p.address}${people.length > 1 ? `: ${formatAmount(p.amount)}` : ''}`
  })
  const note = a.note && showNote(a.note)
  return ['HydraX receipt', NOT_REAL[money], `${typeOf(a)} ${what}`, ...who, a.trade && `In trade for ${formatAmount(size(a.lovelace))} ada`, note && `For ${note}`, `${new Date(a.time).toISOString().slice(0, 16).replace('T', ' ')} UTC`, a.pending && 'Not on Cardano yet', `Transaction ${a.id}`].filter(Boolean).join('\n')
}

/** Notes come from strangers, and a spreadsheet would run one that looks like a formula. */
const cell = (text: string) => `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`
const number = (n: bigint) => formatAmount(n).replace(/,/g, '')

/** The whole history for a spreadsheet, oldest first, with a line for each person. */
export function historyCsv(activity: Activity[], nameOf: NameOf, money: Money): string {
  const lines = [...activity].reverse().flatMap((a) => {
    const out = a.amount < 0n || a.lovelace < 0n
    return partsOf(a).map((p) => {
      const sign = (n: bigint) => number(out ? -n : n)
      const name = p.address && nameOf(p.address)
      return [
        new Date(a.time).toISOString().slice(0, 19).replace('T', ' '),
        cell(typeOf(a)),
        a.parts ? sign(p.amount) : number(a.amount),
        a.parts ? sign(p.lovelace) : number(a.lovelace),
        cell(name.includes('…') ? '' : name),
        cell(p.address),
        cell(a.note ? showNote(a.note) : ''),
        cell(a.id),
        ...(NOT_REAL[money] ? [cell(NOT_REAL[money])] : []),
      ].join(',')
    })
  })
  // The mark at the start makes Excel read accents properly.
  return `\uFEFF${['Date (UTC)', 'Type', 'USDCx', 'Ada', 'Name', 'Address', 'Note', 'Transaction', ...(NOT_REAL[money] ? ['Warning'] : [])].join(',')}\r\n${lines.map((l) => `${l}\r\n`).join('')}`
}
