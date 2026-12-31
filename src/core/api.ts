import type { Activity } from './ledger'
import type { DepositPlan } from './payments'
import type { Network } from './network'
import type { Bill } from './till'
import type { CardanoRules } from './trade'
import type { TxOut, Utxo, Value } from './value'

export interface Status {
  mode: 'live' | 'practice'
  network: Network
  /** Whether payments can be made now, and if not, why. */
  ready: boolean
  problem?: string
  /** There is no head any more, or not yet, so no money is in it. */
  empty?: boolean
  parties: number
  coinsPerByte: bigint
  /** What the head charges contracts for each step. Transactions that run one must name it. */
  contractCosts: bigint[]
}

/** What a server says while another withdrawal or deposit is being settled. */
export const HEAD_BUSY = 'The head is settling something else on Cardano. Try again in a minute.'

export const TOO_FAST = 'Too many requests. Wait a minute and try again.'

export type DepositStage = 'seen' | 'active' | 'approved' | 'expired'
export interface PendingDeposit {
  id: string
  stage: DepositStage
  amount: bigint
  /** When it can be recovered if the head never takes it. */
  deadline: number
}

/** What the app needs from a Hydra head, whether real or simulated. */
export interface Head {
  status(): Promise<Status>
  utxos(addresses: string[]): Promise<Utxo[]>
  /** What an address holds on Cardano itself, for wallets that can't tell. */
  onCardano(address: string): Promise<Utxo[]>
  /** The latest payments, or all that are remembered. */
  activity(addresses: string[], all?: boolean): Promise<Activity[]>
  /** A recent payment as it was signed, or null if it isn't kept. */
  transaction(id: string): Promise<string | null>
  deposits(addresses: string[]): Promise<PendingDeposit[]>
  /** Resolves with false when the payment was accepted but isn't confirmed yet. */
  pay(txHex: string): Promise<boolean>
  withdraw(txHex: string): Promise<void>
  draftDeposit(plan: DepositPlan): Promise<string>
  submitDeposit(txHex: string): Promise<void>
  recoverDeposit(id: string): Promise<void>
  /** What Cardano itself charges now. */
  cardanoRules(): Promise<CardanoRules>
  /** Sends the transaction that takes an offer back on Cardano. */
  reclaimOffer(txHex: string): Promise<void>
  /** The bill a till is showing now. With a `ref`, that bill of a register, or null if it can't be paid any more. */
  tillBill(id: string, ref?: string): Promise<Bill | null>
  /** The cash drawer of a chain's register, or null if it has none. */
  drawer(id: string, owner: string): Promise<Utxo | null>
  showAtTill(key: string, bill: Bill | null): Promise<void>
  /** Hears about changes to these addresses, or to anything. */
  onChange(listener: () => void, addresses?: string[]): () => void
}

// JSON with whole numbers kept exact: bigints travel as strings between the app and its server.
export const toJson = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x))

export const readValue = (v: Record<string, string>): Value => Object.fromEntries(Object.entries(v).map(([u, n]) => [u, BigInt(n)]))
export const readOut = <T extends TxOut>(o: T): T => ({ ...o, value: readValue(o.value as unknown as Record<string, string>) })
