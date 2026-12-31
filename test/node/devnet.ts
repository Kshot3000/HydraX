// A private Cardano network with a real cardano-node and hydra-node, in Docker. It makes blocks from the moment it starts, and its money is worth nothing.
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { type HydraUtxo, fromHydraUtxo, parseHydra } from '../../server/hydra'
import { toJson } from '../../src/core/api'
import { type Utxo, amountOf } from '../../src/core/value'

const HYDRA = '2.5.0'
const HYDRA_IMAGE = `ghcr.io/cardano-scaling/hydra-node:${HYDRA}`
const CARDANO_IMAGE = 'ghcr.io/intersectmbo/cardano-node:11.2.1'
const CARDANO = `hydrax-cardano-${process.pid}`
const NODE = `hydrax-hydra-${process.pid}`
const PORT = 14002
const MAGIC = ['--testnet-magic', '42']
const dir = mkdtempSync(join(tmpdir(), 'hydrax-devnet-'))

const run = (cmd: string, args: string[]) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const docker = (...args: string[]) => run('docker', args)
const cli = (...args: string[]) => docker('exec', CARDANO, 'cardano-cli', ...args)
/** What an address holds, asked of the Cardano node itself. */
export const onCardano = (address: string): Utxo[] => fromHydraUtxo(parseHydra(cli('conway', 'query', 'utxo', '--address', address, ...MAGIC, '--output-json')) as HydraUtxo)

/** Answers what a Blockfrost service would, from the Cardano node. */
export async function cardanoService(seen: (address: string) => void = () => {}): Promise<{ url: string; key: string }> {
  const server = createServer((req, res) => {
    const [, , , what, address] = req.url!.split(/[/?]/)
    if (what === 'epochs') {
      const p = JSON.parse(cli('conway', 'query', 'protocol-parameters', ...MAGIC))
      return void res.end(JSON.stringify({
        min_fee_a: p.txFeePerByte, min_fee_b: p.txFeeFixed, coins_per_utxo_size: String(p.utxoCostPerByte), collateral_percent: p.collateralPercentage,
        price_mem: p.executionUnitPrices.priceMemory, price_step: p.executionUnitPrices.priceSteps, cost_models_raw: p.costModels,
      }))
    }
    seen(address!)
    res.end(toJson(onCardano(address!).map(({ ref, value, datum }) => ({ tx_hash: ref.slice(0, 64), output_index: Number(ref.slice(65)), amount: Object.entries(value).map(([unit, n]) => ({ unit, quantity: String(n) })), inline_datum: datum ?? null }))))
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  server.unref()
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, key: 'none' }
}

/** Tries again until it works. */
export async function soon<T>(check: () => T | Promise<T>, timeout = 40_000): Promise<T> {
  for (const end = Date.now() + timeout; ; ) {
    try {
      return await check()
    } catch (e) {
      if (Date.now() > end) throw e
      await new Promise((r) => setTimeout(r, 300))
    }
  }
}

/** Hydra's own development network files, for the version under test. */
function devnetFiles(): string {
  const cache = fileURLToPath(new URL(`../../node_modules/.cache/hydra-${HYDRA}`, import.meta.url))
  if (!existsSync(join(cache, 'hydra-cluster/config/devnet'))) {
    run('git', ['clone', '-q', '--depth', '1', '--branch', HYDRA, '--filter=blob:none', '--sparse', 'https://github.com/cardano-scaling/hydra', cache])
    run('git', ['-C', cache, 'sparse-checkout', 'set', 'hydra-cluster/config'])
  }
  return join(cache, 'hydra-cluster/config')
}

/** Ends the head for good, and pays everything in it out on Cardano. Only for tests: the app never does this. */
export async function closeHead(url: string) {
  const socket = new WebSocket(`${url.replace(/^http/, 'ws')}/?history=no`)
  try {
    await new Promise<void>((done, fail) => {
      socket.on('error', fail)
      socket.on('message', (data) => {
        const { tag } = parseHydra(data.toString())
        if (tag === 'Greetings') socket.send('{"tag":"Close"}')
        if (tag === 'ReadyToFanout') socket.send('{"tag":"Fanout"}')
        if (tag === 'HeadIsFinalized') done()
      })
    })
  } finally {
    socket.terminate()
  }
}

function submit(name: string, args: string[], signers: string[]) {
  cli('conway', 'transaction', 'build', ...MAGIC, ...args, '--out-file', `/d/${name}.tx`)
  cli('conway', 'transaction', 'sign', ...MAGIC, '--tx-body-file', `/d/${name}.tx`, ...signers.flatMap((s) => ['--signing-key-file', `/d/credentials/${s}.sk`]), '--out-file', `/d/${name}.signed`)
  cli('conway', 'transaction', 'submit', ...MAGIC, '--tx-file', `/d/${name}.signed`)
}

/** With more than one operator, each runs a node of their own, and the head only takes what all of them signed. */
export async function startDevnet(operators: 1 | 2 | 3 = 1) {
  const files = devnetFiles()
  cpSync(join(files, 'devnet'), dir, { recursive: true })
  cpSync(join(files, 'credentials'), join(dir, 'credentials'), { recursive: true })
  mkdirSync(join(dir, 'ipc'))
  writeFileSync(join(dir, 'topology.json'), '{"localRoots": [], "publicRoots": []}')
  copyFileSync(new URL('protocol-parameters.json', import.meta.url), join(dir, 'pp.json'))
  const start = Math.floor(Date.now() / 1000)
  const edit = (file: string, from: RegExp, to: string) => writeFileSync(join(dir, file), readFileSync(join(dir, file), 'utf8').replace(from, to), { mode: 0o600 })
  edit('genesis-byron.json', /"startTime": \d+/, `"startTime": ${start}`)
  edit('genesis-shelley.json', /"systemStart": ".*?"/, `"systemStart": "${new Date(start * 1000).toISOString().replace('.000', '')}"`)
  for (const key of ['kes.skey', 'vrf.skey', 'byron-delegate.key']) run('chmod', ['400', join(dir, key)])

  const socket = '/d/node.socket'
  docker('run', '-d', '--name', CARDANO, '-v', `${dir}:/d`, '-e', 'CARDANO_BLOCK_PRODUCER=true', '-e', `CARDANO_SOCKET_PATH=${socket}`, '-e', `CARDANO_NODE_SOCKET_PATH=${socket}`, CARDANO_IMAGE,
    'run', '--config', '/d/cardano-node.json', '--topology', '/d/topology.json', '--database-path', '/d/db', '--shelley-kes-key', '/d/kes.skey', '--shelley-vrf-key', '/d/vrf.skey',
    '--shelley-operational-certificate', '/d/opcert.cert', '--byron-delegation-certificate', '/d/byron-delegation.cert', '--byron-signing-key', '/d/byron-delegate.key')
  const addressOf = (who: string) => cli('conway', 'address', 'build', '--payment-verification-key-file', `/d/credentials/${who}.vk`, ...MAGIC)
  const faucet = await soon(() => addressOf('faucet'))
  await soon(() => {
    if (!onCardano(faucet).length) throw new Error('The faucet is empty')
  })

  // Mint a stand-in for USDCx, and give the Hydra node ada for its fees.
  const keyHash = cli('conway', 'address', 'key-hash', '--payment-verification-key-file', '/d/credentials/faucet.vk')
  writeFileSync(join(dir, 'policy.json'), JSON.stringify({ type: 'sig', keyHash }))
  const policy = cli('conway', 'transaction', 'policyid', '--script-file', '/d/policy.json')
  const token = `${policy}5553444378`
  /** Sends new test USDCx, and ada to go with it, to an address on Cardano. */
  const give = async (address: string, amount: bigint, lovelace: bigint, ...more: string[]) => {
    const { ref } = onCardano(faucet).reduce((a, b) => (amountOf(a.value, 'lovelace') > amountOf(b.value, 'lovelace') ? a : b))
    const minted = `${amount} ${policy}.5553444378`
    submit('gift', ['--tx-in', ref, '--change-address', faucet, '--mint', minted, '--mint-script-file', '/d/policy.json', '--tx-out', `${address}+${lovelace}+${minted}`, ...more], ['faucet'])
    await soon(() => {
      if (onCardano(faucet).some((u) => u.ref === ref)) throw new Error('The gift is not on Cardano yet')
    })
  }
  const crew = ['alice', 'bob', 'carol'].slice(0, operators)
  await give(faucet, 1n, 5_000_000n, ...crew.flatMap((who) => ['--tx-out', `${addressOf(who)}+1000000000`]))

  const scripts = docker('run', '--rm', '-v', `${dir}:/d`, HYDRA_IMAGE, 'publish-scripts', ...MAGIC, '--node-socket', socket, '--cardano-signing-key', '/d/credentials/faucet.sk')
  for (const who of crew) docker('run', '--rm', '-v', `${dir}:/d`, HYDRA_IMAGE, 'gen-hydra-key', '--output-file', `/d/hydra-${who}`)
  docker('network', 'create', NODE)
  crew.forEach((who, i) => {
    const others = crew.filter((o) => o !== who)
    docker('run', '-d', '--name', `${NODE}-${who}`, '--network', NODE, ...(i ? [] : ['-p', `127.0.0.1:${PORT}:4001`]), '-v', `${dir}:/d`, HYDRA_IMAGE,
      '--node-id', who, '--api-host', '0.0.0.0', '--api-port', '4001', '--listen', '0.0.0.0:5001', '--advertise', `${NODE}-${who}:5001`, '--hydra-scripts-tx-id', scripts, '--hydra-signing-key', `/d/hydra-${who}.sk`,
      '--cardano-signing-key', `/d/credentials/${who}.sk`, '--ledger-protocol-parameters', '/d/pp.json', ...MAGIC, '--node-socket', socket, '--persistence-dir', `/d/state-${who}`,
      ...others.flatMap((o) => ['--peer', `${NODE}-${o}:5001`, '--hydra-verification-key', `/d/hydra-${o}.vk`, '--cardano-verification-key', `/d/credentials/${o}.vk`]),
      // A busy node must not look like one that lost touch with Cardano, which it does after half the contestation period.
      '--contestation-period', operators > 1 ? '60s' : '3s', '--deposit-period', '10s', '--deposit-activation', '5s')
  })

  return { hydraUrl: `http://127.0.0.1:${PORT}`, opened: join(dir, 'opened'), token, give }
}

export function stopDevnet() {
  for (const args of [...['alice', 'bob', 'carol'].map((who) => ['rm', '-f', `${NODE}-${who}`]), ['rm', '-f', CARDANO], ['network', 'rm', NODE]]) {
    try {
      docker(...args)
    } catch {}
  }
}
