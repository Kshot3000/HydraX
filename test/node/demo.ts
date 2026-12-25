// The whole app on a real Hydra head, on your own computer. Start it with `npm run demo`. Needs Docker and git.
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'vite'
import { createApp } from '../../server/app'
import { openHead } from '../../server/openHead'
import { toJson } from '../../src/core/api'
import { USDCX } from '../../src/core/network'
import { onCardano, soon, startDevnet, stopDevnet } from './devnet'

const PORT = 8787

export async function startDemo(seen: (address: string, give: Awaited<ReturnType<typeof startDevnet>>['give']) => void) {
  const net = await startDevnet()

  // The app only accepts the real USDCx, so this copy of it is built for the stand-in.
  const staticDir = join(tmpdir(), `hydrax-demo-${process.pid}`)
  const standIn = { name: 'stand-in', transform: (code: string, id: string) => (id.endsWith('/src/core/network.ts') ? code.replace(USDCX.preprod.slice(0, 56), net.token.slice(0, 56)) : undefined) }
  await build({ logLevel: 'error', plugins: [standIn], build: { outDir: staticDir } })

  // Answers what a Blockfrost service would, from the Cardano node.
  const lookup = createServer((req, res) => {
    const address = req.url!.split('/')[4]!
    seen(address, net.give)
    res.end(toJson(onCardano(address).map(({ ref, value }) => ({ tx_hash: ref.slice(0, 64), output_index: Number(ref.slice(65)), amount: Object.entries(value).map(([unit, n]) => ({ unit, quantity: String(n) })) }))))
  })
  await new Promise<void>((done) => lookup.listen(0, '127.0.0.1', done))
  const cardano = { url: `http://127.0.0.1:${(lookup.address() as { port: number }).port}`, key: 'none' }

  const app = createApp({ hydraUrl: net.hydraUrl, network: 'preprod', minDeposit: 1n, token: net.token, staticDir, cardano })
  await new Promise<void>((done, fail) => app.server.once('error', fail).listen(PORT, '127.0.0.1', done))
  await openHead(net.hydraUrl, net.opened, 10_000)
  const url = `http://localhost:${PORT}`
  await soon(async () => {
    if (!((await (await fetch(`${url}/api/status`)).json()) as { ready: boolean }).ready) throw new Error('The head is not open yet')
  })
  return { ...net, url }
}

if (import.meta.url === pathToFileURL(process.argv[1]!).href) {
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.on(signal, () => {
      stopDevnet()
      process.exit()
    })
  console.log('Starting a private Cardano network and a Hydra node. The first time takes a few minutes.')
  try {
    const given = new Set<string>()
    let queue = Promise.resolve()
    const { url } = await startDemo((address, give) => {
      if (given.has(address)) return
      given.add(address)
      queue = queue.then(() => give(address, 100_000_000n, 20_000_000n)).then(
        () => console.log(`Sent 100 test USDCx on Cardano to ${address}`),
        (e: Error) => console.error(e.message),
      )
    })
    console.log(`\nThe head is open. Go to ${url}/app.html and create a wallet: 100 test USDCx arrives on Cardano, ready to add.\nOpen a second browser profile to pay someone. Press Ctrl+C to stop.\n`)
  } catch (e) {
    console.error(e)
    stopDevnet()
    process.exit(1)
  }
}
