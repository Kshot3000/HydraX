import type { DepositStage, PendingDeposit } from '../src/core/api'
import { History } from '../src/core/ledger'
import { decodeTx } from '../src/core/tx'
import { type TxOut, type Utxo, amountOf } from '../src/core/value'
import { type HydraEvent, fromHydraUtxo } from './hydra'

const KEPT_TRANSACTIONS = 5_000
const entries = (utxos: Utxo[]): [string, TxOut][] => utxos.map((u) => [u.ref, u])

/** Keeps track of what a head reports: whether it is open, past payments, and deposits on their way. */
export class HeadMirror {
  connected = false
  headStatus = 'Unknown'
  synced = true
  stalled = false
  parties = 0
  private pending = new Map<string, PendingDeposit & { outs: Utxo[] }>()
  private withdrawals = new Map<string, string>()
  /** The latest payments as they were signed, so that receivers can check who paid them. */
  readonly transactions = new Map<string, string>()
  /** Told about each payment before it is added to the history. */
  onPayment: (txHex: string) => void = () => {}
  /** Withdrawals refused because the head was settling something else. */
  readonly busyFor = new Set<string>()
  private waiting = new Map<string, Set<() => void>>()

  /** The withdrawal the operators approved last. A head settles one at a time. */
  private settling: string | null = null

  constructor(
    private readonly token: string,
    readonly history = new History(),
  ) {}

  /** The node replays everything on each connection. The history stays, and only gains what it missed. */
  reset() {
    this.connected = true
    this.history.forgetOutputs()
    this.settling = null
    this.pending.clear()
    this.withdrawals.clear()
  }

  get problem(): string | undefined {
    if (!this.connected) return 'The app has lost contact with the Hydra node'
    if (this.headStatus === 'Final') return 'The Hydra head has closed. Your money is on Cardano.'
    if (this.headStatus !== 'Open') return 'The Hydra head is not open'
    if (!this.synced) return 'The Hydra node is catching up with Cardano'
    if (this.stalled) return 'The Hydra node has lost contact with the other operators'
    return undefined
  }

  /** Whether there is no head, so nobody has money in it. A head that is still closing holds it a while longer. */
  get empty(): boolean {
    return this.connected && ['Final', 'Idle'].includes(this.headStatus)
  }

  /** Waits for a payment to be confirmed by every operator. Resolves with false if that takes too long. */
  confirmed(txId: string, timeoutMs: number): Promise<boolean> {
    if (this.history.has(txId)) return Promise.resolve(true)
    return new Promise((resolve) => {
      const waiters = this.waiting.get(txId) ?? new Set()
      this.waiting.set(txId, waiters)
      const finish = (ok: boolean) => {
        clearTimeout(timer)
        waiters.delete(seen)
        if (!waiters.size) this.waiting.delete(txId)
        resolve(ok)
      }
      const seen = () => finish(true)
      const timer = setTimeout(() => finish(false), timeoutMs)
      waiters.add(seen)
    })
  }

  deposits(addresses: string[]): PendingDeposit[] {
    return [...this.pending.values()].filter((d) => d.outs.some((o) => addresses.includes(o.address))).map(({ outs: _, ...d }) => d)
  }

  handle(e: HydraEvent) {
    const time = e.timestamp ? Date.parse(e.timestamp) : Date.now()
    const stage = (id: string, s: DepositStage) => {
      const d = this.pending.get(id)
      if (d) d.stage = s
    }
    switch (e.tag) {
      case 'Greetings':
        this.headStatus = e.headStatus
        this.synced = e.chainSyncedStatus === 'InSync'
        this.stalled = e.networkInfo?.broadcastStall != null
        this.parties = 1 + (e.env?.otherParties?.length ?? 0)
        if (e.snapshotUtxo) this.history.know(entries(fromHydraUtxo(e.snapshotUtxo)))
        break
      case 'HeadIsOpen':
        this.headStatus = 'Open'
        break
      case 'HeadIsClosed':
        this.headStatus = 'Closed'
        break
      case 'ReadyToFanout':
        this.headStatus = 'FanoutPossible'
        break
      case 'HeadIsFinalized':
        this.headStatus = 'Final'
        break
      case 'NodeSynced':
        this.synced = true
        break
      case 'NodeUnsynced':
        this.synced = false
        break
      case 'NetworkBroadcastStalled':
        this.stalled = true
        break
      case 'NetworkBroadcastResumed':
        this.stalled = false
        break
      case 'SnapshotConfirmed':
        for (const tx of e.snapshot.confirmed) {
          this.onPayment(tx.cborHex)
          const { txId } = this.history.addTx(tx.cborHex, time)
          this.transactions.set(txId, tx.cborHex)
          if (this.transactions.size > KEPT_TRANSACTIONS) this.transactions.delete(this.transactions.keys().next().value!)
          for (const seen of [...(this.waiting.get(txId) ?? [])]) seen()
        }
        break
      case 'CommitRecorded': {
        const outs = fromHydraUtxo(e.utxoToCommit)
        const amount = outs.reduce((n, o) => n + amountOf(o.value, this.token), 0n)
        this.pending.set(e.pendingDeposit, { id: e.pendingDeposit, stage: 'seen', amount, deadline: Date.parse(e.deadline), outs })
        break
      }
      case 'DepositActivated':
        stage(e.depositTxId, 'active')
        break
      case 'DepositExpired':
        stage(e.depositTxId, 'expired')
        break
      case 'CommitApproved': {
        // This event names the outputs, not the deposit.
        const refs = Object.keys(e.utxoToCommit)
        for (const d of this.pending.values())
          if (d.outs.some((o) => refs.includes(o.ref))) {
            d.stage = 'approved'
            // The money can be spent a moment before the deposit is reported as final.
            this.history.know(entries(d.outs))
          }
        break
      }
      case 'CommitFinalized': {
        const d = this.pending.get(e.depositTxId)
        if (!d) break
        this.pending.delete(d.id)
        this.history.know(entries(d.outs))
        this.history.add({ id: d.id, kind: 'deposit', time, from: [], to: d.outs })
        break
      }
      case 'CommitRecovered':
        this.pending.delete(e.recoveredTxId)
        break
      case 'DecommitRequested':
        this.withdrawals.set(decodeTx(e.decommitTx.cborHex).txId, e.decommitTx.cborHex)
        break
      case 'DecommitInvalid': {
        const { txId } = decodeTx(e.decommitTx.cborHex)
        const why = e.decommitInvalidReason
        if (why?.tag === 'DecommitAlreadyInFlight' || why?.tag === 'DepositInFlight') this.busyFor.add(txId)
        // Asking twice for the same withdrawal doesn't cancel the first one.
        if (why?.otherDecommitTxId !== txId) this.withdrawals.delete(txId)
        break
      }
      case 'DecommitApproved': {
        // The request says whose money this was, which matters when it goes to someone else.
        const tx = this.withdrawals.get(e.decommitTxId)
        this.withdrawals.delete(e.decommitTxId)
        this.settling = e.decommitTxId
        if (tx) this.history.addTx(tx, time, 'withdrawal')
        else this.history.add({ id: e.decommitTxId, kind: 'withdrawal', time, from: fromHydraUtxo(e.utxoToDecommit), to: [], pending: true })
        break
      }
      case 'DecommitFinalized': {
        if (this.settling) {
          this.history.settle(this.settling)
          this.settling = null
          break
        }
        const outs = fromHydraUtxo(e.distributedUTxO)
        if (outs[0]) this.history.add({ id: outs[0].ref.split('#')[0]!, kind: 'withdrawal', time, from: outs, to: [] })
        break
      }
    }
  }
}
