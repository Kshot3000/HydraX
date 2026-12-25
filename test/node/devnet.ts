// A private Cardano network with a real cardano-node and hydra-node, in Docker. It makes blocks from the moment it starts, and its money is worth nothing.
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type HydraUtxo, fromHydraUtxo, parseHydra } from '../../server/hydra'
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

function submit(name: string, args: string[], signers: string[]) {
  cli('conway', 'transaction', 'build', ...MAGIC, ...args, '--out-file', `/d/${name}.tx`)
  cli('conway', 'transaction', 'sign', ...MAGIC, '--tx-body-file', `/d/${name}.tx`, ...signers.flatMap((s) => ['--signing-key-file', `/d/credentials/${s}.sk`]), '--out-file', `/d/${name}.signed`)
  cli('conway', 'transaction', 'submit', ...MAGIC, '--tx-file', `/d/${name}.signed`)
}

export async function startDevnet() {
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
  await give(faucet, 1n, 5_000_000n, '--tx-out', `${addressOf('alice')}+1000000000`)

  const scripts = docker('run', '--rm', '-v', `${dir}:/d`, HYDRA_IMAGE, 'publish-scripts', ...MAGIC, '--node-socket', socket, '--cardano-signing-key', '/d/credentials/faucet.sk')
  docker('run', '--rm', '-v', `${dir}:/d`, HYDRA_IMAGE, 'gen-hydra-key', '--output-file', '/d/hydra')
  docker('run', '-d', '--name', NODE, '-p', `127.0.0.1:${PORT}:4001`, '-v', `${dir}:/d`, HYDRA_IMAGE,
    '--node-id', '1', '--api-host', '0.0.0.0', '--api-port', '4001', '--listen', '127.0.0.1:5001', '--hydra-scripts-tx-id', scripts, '--hydra-signing-key', '/d/hydra.sk',
    '--cardano-signing-key', '/d/credentials/alice.sk', '--ledger-protocol-parameters', '/d/pp.json', ...MAGIC, '--node-socket', socket, '--persistence-dir', '/d/state',
    '--contestation-period', '3s', '--deposit-period', '10s', '--deposit-activation', '5s')

  return { hydraUrl: `http://127.0.0.1:${PORT}`, opened: join(dir, 'opened'), token, give }
}

export function stopDevnet() {
  for (const name of [NODE, CARDANO]) {
    try {
      docker('rm', '-f', name)
    } catch {}
  }
}
