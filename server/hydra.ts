import WebSocket from 'ws'
import type { TxOut, Utxo, Value } from '../src/core/value'
import type { UnsignedTx } from '../src/core/tx'

// Hydra uses plain JSON numbers for amounts, which can be larger than JavaScript's exact range.
type Reviver = (key: string, value: unknown, context: { source?: string }) => unknown
const exactIntegers: Reviver = (_, v, { source }) => (typeof v === 'number' && source && /^-?\d+$/.test(source) ? BigInt(source) : v)
export const parseHydra = (text: string) => JSON.parse(text, exactIntegers as Parameters<typeof JSON.parse>[1])
const rawJson = (JSON as unknown as { rawJSON(text: string): unknown }).rawJSON
export const writeHydra = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? rawJson(x.toString()) : x))

type HydraValue = Record<string, bigint | Record<string, bigint>>
export type HydraUtxo = Record<string, { address: string; value: HydraValue; datum?: unknown; datumhash?: unknown; inlineDatum?: unknown; inlineDatumRaw?: string | null; referenceScript?: unknown }>

export function fromHydraUtxo(utxo: HydraUtxo): Utxo[] {
  return Object.entries(utxo).map(([ref, o]) => {
    const value: Value = {}
    for (const [k, v] of Object.entries(o.value)) {
      if (typeof v === 'bigint') value[k] = v
      else for (const [name, n] of Object.entries(v)) value[k + name] = n
    }
    const special = [o.datum, o.datumhash, o.inlineDatum, o.referenceScript].some((x) => x != null)
    return { ref, address: o.address, value, ...(special && { special: true }), ...(o.inlineDatumRaw && { datum: o.inlineDatumRaw }) }
  })
}

export function toHydraUtxo(utxos: Utxo[]): HydraUtxo {
  return Object.fromEntries(
    utxos.map((u) => {
      const value: HydraValue = {}
      for (const [unit, n] of Object.entries(u.value)) {
        if (unit === 'lovelace') value.lovelace = n
        else ((value[unit.slice(0, 56)] ??= {}) as Record<string, bigint>)[unit.slice(56)] = n
      }
      return [u.ref, { address: u.address, value }]
    }),
  )
}

const envelope = (cborHex: string) => ({ type: 'Tx ConwayEra', description: '', cborHex })

export class HydraError extends Error {
  constructor(
    message: string,
    readonly status = 502,
  ) {
    super(message)
  }
}

export interface HydraEvent {
  tag: string
  timestamp?: string
  [key: string]: any
}

/** The few calls to a hydra-node that the app needs. Closing a head is deliberately not one of them. */
export class HydraNode {
  constructor(private readonly url: string) {}

  private async call(method: string, path: string, body?: unknown, timeoutMs = 60_000): Promise<{ status: number; body: any }> {
    let res: Response
    let text: string
    try {
      res = await fetch(this.url + path, {
        method,
        signal: AbortSignal.timeout(timeoutMs),
        ...(body !== undefined && { body: writeHydra(body), headers: { 'content-type': 'application/json' } }),
      })
      text = await res.text()
    } catch (e) {
      if ((e as Error).name === 'TimeoutError') return { status: 202, body: null }
      throw new HydraError('The Hydra node is not reachable')
    }
    let parsed: any = text
    try {
      parsed = parseHydra(text)
    } catch {
      // Some errors are plain text.
    }
    if (!res.ok) throw new HydraError(describe(parsed), res.status < 500 ? 400 : 503)
    return { status: res.status, body: parsed }
  }

  utxo = async (): Promise<Utxo[]> => fromHydraUtxo((await this.call('GET', '/snapshot/utxo')).body)
  rules = async (): Promise<{ coinsPerByte: bigint; contractCosts: bigint[] }> => {
    const { utxoCostPerByte, costModels } = (await this.call('GET', '/protocol-parameters')).body
    return { coinsPerByte: utxoCostPerByte, contractCosts: costModels?.PlutusV3 ?? [] }
  }
  /** The node usually answers as soon as a payment is valid, so false means “accepted, not confirmed yet”. */
  submit = async (txHex: string): Promise<boolean> => (await this.call('POST', '/transaction', envelope(txHex))).status === 200
  /** Withdrawals settle on Cardano, so this only waits long enough to hear about a refusal. */
  decommit = async (txHex: string) => void (await this.call('POST', '/decommit', envelope(txHex), 8_000))
  draftDeposit = async (blueprint: UnsignedTx, inputs: Utxo[], changeAddress: string): Promise<string> =>
    (await this.call('POST', '/commit', { blueprintTx: envelope(blueprint.hex), utxo: toHydraUtxo(inputs), changeAddress })).body.cborHex
  submitToCardano = async (txHex: string) => void (await this.call('POST', '/cardano-transaction', envelope(txHex)))
  recover = async (depositId: string) => void (await this.call('DELETE', `/commits/${depositId}`, undefined, 20_000))

  /** Follows the node's events, reconnecting when needed. Each connection replays the full history first. */
  follow(on: { connected: () => void; event: (e: HydraEvent) => void; lost: () => void }): () => void {
    let stopped = false
    let socket: WebSocket
    let delay = 500
    let retry: NodeJS.Timeout
    const connect = () => {
      socket = new WebSocket(`${this.url.replace(/^http/, 'ws')}/?history=yes&snapshot-utxo=no`, { maxPayload: 256 * 1024 * 1024 })
      socket.on('open', () => {
        delay = 500
        on.connected()
      })
      socket.on('message', (data) => {
        try {
          on.event(parseHydra(data.toString()))
        } catch (e) {
          console.error('Could not process a Hydra event:', (e as Error).message)
        }
      })
      socket.on('error', () => {})
      socket.on('close', () => {
        on.lost()
        if (!stopped) retry = setTimeout(connect, (delay = Math.min(delay * 2, 15_000)))
      })
    }
    connect()
    return () => {
      stopped = true
      clearTimeout(retry)
      socket.close()
    }
  }
}

function describe(body: any): string {
  const tag = body?.tag
  if (tag === 'DepositTooLow') return `This deposit needs at least ${Number(body.minimumValue) / 1e6} ada with it. Raise the ada amount and try again.`
  if (tag === 'DepositTooLarge') return 'This deposit is too large to be accepted. Try a smaller one.'
  if (tag === 'SubmitTxInvalid') {
    if (/already holds/.test(body.validationError)) return 'This payment was already made'
    if (/BadInputs/.test(body.validationError)) return 'That money was already spent. Refresh and try again.'
    return 'Hydra rejected this payment'
  }
  if (tag === 'SubmitTxRejected') return 'The Hydra node is catching up. Try again shortly.'
  if (typeof body === 'string' && body.length < 200) return body
  return `The Hydra node refused this${tag ? ` (${tag})` : ''}`
}
