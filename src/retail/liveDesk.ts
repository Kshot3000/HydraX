import { readOut, toJson } from '../core/api'
import { type Desk, type ShopEvent, reviveChain, reviveCharge, reviveSummary } from '../core/shops'
import type { Utxo } from '../core/value'

/** Silence for this long means the connection is gone. The server says something every 25 seconds. */
const SILENCE = 60_000

/** What a chain or register may do on a HydraX server, through the same API that a shop's own systems use. */
export function liveDesk(key: string): Desk {
  const ask = (path: string, init: RequestInit = {}) => fetch(`/api/v1${path}`, { ...init, headers: { authorization: `Bearer ${key}`, ...init.headers } })
  async function call(path: string, method = 'GET', body?: unknown): Promise<any> {
    const res = await ask(path, { method, ...(body !== undefined && { body: toJson(body) }) }).catch(() => {
      throw new Error('Could not reach the HydraX server')
    })
    const data = await res.json().catch(() => ({ error: 'The HydraX server is not answering properly' }))
    if (!res.ok) throw Object.assign(new Error(data.error ?? 'Something went wrong'), { status: res.status })
    return data
  }
  const period = (from: number, to: number) => `?from=${Math.floor(from)}&to=${Math.floor(to)}`
  return {
    chain: () =>
      call('/chain').then(reviveChain, (e) => {
        if (e.status === 401) return null
        throw e
      }),
    save: async (chain) => reviveChain(await call('/chain', 'PUT', chain)),
    charge: async (n) => reviveCharge(await call('/charges', 'POST', n)),
    cancel: async (id) => void (await call(`/charges/${id}/cancel`, 'POST')),
    charges: async (from, to) => (await call(`/charges${period(from, to)}`)).charges.map(reviveCharge),
    sales: async (from, to) => reviveSummary(await call(`/sales${period(from, to)}`)),
    csv: async (from, to) => {
      const res = await ask(`/sales.csv${period(from, to)}`)
      if (!res.ok) throw new Error('The sales couldn’t be loaded')
      return res.blob()
    },
    drawers: async () => ((await call('/drawers')) as Utxo[]).map(readOut),
    follow(heard, online) {
      const stop = new AbortController()
      const listen = async () => {
        const quiet = new AbortController()
        let timer = setTimeout(() => quiet.abort(), SILENCE)
        try {
          const res = await ask('/events', { signal: AbortSignal.any([stop.signal, quiet.signal]) })
          if (!res.ok || !res.body) throw new Error()
          online(true)
          let rest = ''
          for (const reader = res.body.pipeThrough(new TextDecoderStream()).getReader(); ; ) {
            const { value, done } = await reader.read()
            if (done) break
            clearTimeout(timer)
            timer = setTimeout(() => quiet.abort(), SILENCE)
            const parts = (rest + value).split('\n\n')
            rest = parts.pop()!
            for (const p of parts) if (p.startsWith('data: ')) {
              const { type, charge } = JSON.parse(p.slice(6))
              heard({ type, charge: reviveCharge(charge) } as ShopEvent)
            }
          }
        } catch {}
        clearTimeout(timer)
      }
      void (async () => {
        for (let wait = 500; !stop.signal.aborted; wait = Math.min(wait * 2, 10_000)) {
          const began = Date.now()
          await listen()
          if (stop.signal.aborted) return
          online(false)
          if (Date.now() - began > SILENCE) wait = 500
          await new Promise((r) => setTimeout(r, wait))
        }
      })()
      return () => stop.abort()
    },
  }
}
