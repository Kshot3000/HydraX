import { existsSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { parseHydra } from './hydra'

const RECONNECT_MS = 3_000

/** Opens a head on a new node, retrying until the node's wallet can pay for it. Never opens a second one: a closed head may still owe people money. */
export async function openHead(url: string, openedFile: string, retryMs = 60_000): Promise<void> {
  if (existsSync(openedFile)) return
  const opened = () => writeFileSync(openedFile, new Date().toISOString())
  for (;;) {
    const done = await new Promise<boolean>((resolve) => {
      const socket = new WebSocket(`${url.replace(/^http/, 'ws')}/?history=no`)
      const finish = (ok: boolean) => {
        clearTimeout(timer)
        socket.terminate()
        resolve(ok)
      }
      let timer = setTimeout(() => finish(false), retryMs)
      socket.on('error', () => {}) // The node isn't up yet, and “close” follows.
      socket.on('close', () => {
        clearTimeout(timer)
        timer = setTimeout(() => finish(false), RECONNECT_MS)
      })
      socket.on('message', (data) => {
        const e = parseHydra(data.toString())
        if (e.tag === 'HeadIsOpen' || (e.tag === 'Greetings' && e.headStatus !== 'Idle')) return finish(true)
        if (e.tag === 'Greetings' && e.chainSyncedStatus === 'InSync') socket.send(JSON.stringify({ tag: 'Init' }))
        if (e.tag === 'PostTxOnChainFailed') console.log('The head can’t be opened yet. The node’s wallet probably needs test ada.')
      })
    })
    if (done) return opened()
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await openHead(process.env.HYDRA_API ?? 'http://127.0.0.1:4001', process.env.OPENED_FILE ?? 'opened')
  console.log('The head is open')
}
