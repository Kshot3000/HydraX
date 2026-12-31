import { type Head, type PendingDeposit, type Status, readOut, toJson } from '../core/api'
import type { Activity } from '../core/ledger'
import { readBill } from '../core/till'
import type { CardanoRules } from '../core/trade'
import type { Utxo } from '../core/value'

async function call(path: string, body?: unknown) {
  let res: Response
  try {
    res = await fetch(`/api${path}`, body === undefined ? undefined : { method: 'POST', body: toJson(body) })
  } catch {
    throw new Error('Could not reach the HydraX server')
  }
  const data = await res.json().catch(() => ({ error: 'The HydraX server is not answering properly' }))
  if (!res.ok || data.error) throw new Error(data.error ?? 'Something went wrong')
  return data
}

const money = <T extends { amount: bigint; lovelace: bigint }>(x: T): T => ({ ...x, amount: BigInt(x.amount), lovelace: BigInt(x.lovelace) })
const query = (addresses: string[]) => `?addresses=${addresses.join(',')}`

/** A real Hydra head, reached through the HydraX server. */
export const liveHead: Head = {
  async status() {
    const s = await call('/status')
    return { ...s, coinsPerByte: BigInt(s.coinsPerByte), contractCosts: s.contractCosts.map(BigInt) } as Status
  },
  utxos: async (a) => ((await call('/utxos' + query(a))) as Utxo[]).map(readOut),
  onCardano: async (a) => ((await call('/cardano' + query([a]))) as Utxo[]).map(readOut),
  activity: async (a, all) =>
    ((await call(`/activity${query(a)}${all ? '&all=yes' : ''}`)) as Activity[]).map((x) => ({ ...money(x), ...(x.parts && { parts: x.parts.map(money) }) })),
  transaction: async (id) => (await call(`/transaction?id=${id}`)).cborHex,
  deposits: async (a) => ((await call('/deposits' + query(a))) as PendingDeposit[]).map((x) => ({ ...x, amount: BigInt(x.amount) })),
  pay: async (cborHex) => (await call('/pay', { cborHex })).confirmed,
  withdraw: (cborHex) => call('/withdraw', { cborHex }),
  draftDeposit: async (plan) => (await call('/deposit/draft', plan)).cborHex,
  submitDeposit: (cborHex) => call('/deposit/submit', { cborHex }),
  recoverDeposit: (id) => call('/deposit/recover', { id }),
  cardanoRules: async () => {
    const { contractCosts, ...rest } = (await call('/cardano/rules')) as Record<string, string> & { contractCosts: string[] }
    return { ...Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, BigInt(v)])), contractCosts: contractCosts.map(BigInt) } as CardanoRules
  },
  reclaimOffer: (cborHex) => call('/offer/reclaim', { cborHex }),
  async tillBill(id, ref) {
    const { bill } = await call(`/till?id=${id}${ref ? `&ref=${ref}` : ''}`)
    return bill && readBill(bill)
  },
  async drawer(id, owner) {
    const { drawer } = await call(`/drawer?id=${id}&owner=${owner}`)
    return drawer && readOut(drawer as Utxo)
  },
  showAtTill: (key, bill) => call('/till', { key, bill }),
  onChange(listener, addresses) {
    const events = new EventSource(`/api/events${addresses ? query(addresses) : ''}`)
    events.onmessage = listener
    events.onopen = listener // catches up after a lost connection
    return () => events.close()
  },
}
