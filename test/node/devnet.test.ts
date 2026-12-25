// Settles a deposit and a withdrawal on a private Cardano network, with a real cardano-node and hydra-node.
// Needs Docker and git. Start it with `npm run test:node`.
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { createApp } from '../../server/app'
import { type HydraUtxo, fromHydraUtxo, parseHydra } from '../../server/hydra'
import { readOut, toJson } from '../../src/core/api'
import { buildPayment, buildSend, buildSplit, buildWithdrawal, checkDraft, planDeposit } from '../../src/core/payments'
import type { Utxo } from '../../src/core/value'
import { person } from '../helpers'

const HYDRA = '2.5.0'
const HYDRA_IMAGE = `ghcr.io/cardano-scaling/hydra-node:${HYDRA}`
const CARDANO_IMAGE = 'ghcr.io/intersectmbo/cardano-node:11.2.1'
const CARDANO = `hydrax-cardano-${process.pid}`
const NODE = `hydrax-hydra-${process.pid}`
const PORT = 14002
const MAGIC = ['--testnet-magic', '42']
const alice = person(1)
const bob = person(2)
const carol = person(3)
const dir = mkdtempSync(join(tmpdir(), 'hydrax-devnet-'))

const run = (cmd: string, args: string[]) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const docker = (...args: string[]) => run('docker', args)
const cli = (...args: string[]) => docker('exec', CARDANO, 'cardano-cli', ...args)
const onCardano = (address: string): Utxo[] => fromHydraUtxo(parseHydra(cli('conway', 'query', 'utxo', '--address', address, ...MAGIC, '--output-json')) as HydraUtxo)
const soon = <T>(check: () => T | Promise<T>, timeout = 40_000) => vi.waitFor(check, { timeout, interval: 300 })

let token: string
let rules: { token: string; coinsPerByte: bigint }
let app: ReturnType<typeof createApp>
let base: string
const get = async (path: string) => (await fetch(base + path)).json()
const post = async (path: string, body: unknown) => (await fetch(base + path, { method: 'POST', body: toJson(body) })).json()
const money = async (address: string): Promise<Utxo[]> => (await get(`/api/utxos?addresses=${address}`)).map(readOut)
const sum = (utxos: Utxo[]) => utxos.reduce((n, u) => n + (u.value[token] ?? 0n), 0n)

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

beforeAll(async () => {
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
  const [first] = await soon(() => {
    const found = onCardano(faucet)
    expect(found.length).toBeGreaterThan(0)
    return found
  })

  // Mint a stand-in for USDCx, give some to Alice, and give the Hydra node ada for its fees.
  const keyHash = cli('conway', 'address', 'key-hash', '--payment-verification-key-file', '/d/credentials/faucet.vk')
  writeFileSync(join(dir, 'policy.json'), JSON.stringify({ type: 'sig', keyHash }))
  const policy = cli('conway', 'transaction', 'policyid', '--script-file', '/d/policy.json')
  token = `${policy}5553444378`
  rules = { token, coinsPerByte: 4310n }
  const minted = `500000000 ${policy}.5553444378`
  submit('seed', ['--tx-in', first!.ref, '--change-address', faucet, '--mint', minted, '--mint-script-file', '/d/policy.json',
    '--tx-out', `${alice.address}+60000000+${minted}`, '--tx-out', `${addressOf('alice')}+1000000000`], ['faucet'])
  await soon(() => expect(sum(onCardano(alice.address))).toBe(500_000_000n))

  const scripts = docker('run', '--rm', '-v', `${dir}:/d`, HYDRA_IMAGE, 'publish-scripts', ...MAGIC, '--node-socket', socket, '--cardano-signing-key', '/d/credentials/faucet.sk')
  docker('run', '--rm', '-v', `${dir}:/d`, HYDRA_IMAGE, 'gen-hydra-key', '--output-file', '/d/hydra')
  docker('run', '-d', '--name', NODE, '-p', `127.0.0.1:${PORT}:4001`, '-v', `${dir}:/d`, HYDRA_IMAGE,
    '--node-id', '1', '--api-host', '0.0.0.0', '--api-port', '4001', '--listen', '127.0.0.1:5001', '--hydra-scripts-tx-id', scripts, '--hydra-signing-key', '/d/hydra.sk',
    '--cardano-signing-key', '/d/credentials/alice.sk', '--ledger-protocol-parameters', '/d/pp.json', ...MAGIC, '--node-socket', socket, '--persistence-dir', '/d/state',
    '--contestation-period', '3s', '--deposit-period', '10s', '--deposit-activation', '5s')

  app = createApp({ hydraUrl: `http://127.0.0.1:${PORT}`, network: 'preprod', minDeposit: 1n, token })
  await new Promise<void>((done) => app.server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  await soon(async () => expect((await get('/api/status')).problem).toBe('The Hydra head is not open'))
  const operator = new WebSocket(`ws://127.0.0.1:${PORT}`)
  await new Promise((done) => operator.on('open', done))
  operator.send(JSON.stringify({ tag: 'Init' }))
  await soon(async () => expect((await get('/api/status')).ready).toBe(true))
  operator.close()
}, 200_000)

afterAll(() => {
  app?.stop()
  for (const name of [NODE, CARDANO]) {
    try {
      docker('rm', '-f', name)
    } catch {}
  }
})

test('a deposit made on Cardano can be spent in the head', async () => {
  const wallet = onCardano(alice.address)
  const plan = planDeposit(wallet, 100_000_000n, 10_000_000n, alice.address, rules)
  const draft = await post('/api/deposit/draft', plan)
  expect(draft.error).toBeUndefined()
  checkDraft(draft.cborHex, plan, wallet.map((u) => u.ref))
  expect(await post('/api/deposit/submit', { cborHex: alice.sign(draft.cborHex) })).toEqual({})
  await soon(async () => expect(await get(`/api/deposits?addresses=${alice.address}`)).toHaveLength(1))
  await soon(async () => expect(sum(await money(alice.address))).toBe(100_000_000n))
  await soon(async () => expect(await get(`/api/deposits?addresses=${alice.address}`)).toEqual([]))
  expect(sum(onCardano(alice.address))).toBe(400_000_000n)

  const tx = buildPayment(await money(alice.address), [{ address: bob.address, amount: 30_000_000n }], alice.address, rules)
  expect(await post('/api/pay', { cborHex: alice.sign(tx.hex) })).toEqual({ confirmed: true })
  expect((await get(`/api/activity?addresses=${alice.address}`)).map((a: any) => [a.kind, a.amount])).toEqual([['payment', '-30000000'], ['deposit', '100000000']])
}, 100_000)

test('part of a balance can be withdrawn to Cardano', async () => {
  const { split, output } = buildSplit(await money(bob.address), 30_000_000n, bob.address, rules)
  expect(split).toBeNull()
  // Alice takes out part of hers, which needs a split first.
  const part = buildSplit(await money(alice.address), 20_000_000n, alice.address, rules)
  expect(await post('/api/pay', { cborHex: alice.sign(part.split!.hex) })).toEqual({ confirmed: true })
  expect(await post('/api/withdraw', { cborHex: alice.sign(buildWithdrawal(part.output, alice.address).hex) })).toEqual({})
  await soon(() => expect(sum(onCardano(alice.address))).toBe(420_000_000n))
  expect(sum(await money(alice.address))).toBe(50_000_000n)
  await soon(async () => {
    const [latest] = await get(`/api/activity?addresses=${alice.address}`)
    expect(latest).toMatchObject({ kind: 'withdrawal', amount: '-20000000' })
    expect(latest.pending).toBeUndefined()
  })
  // She also pays Carol, who only has a Cardano wallet.
  const send = buildSend(await money(alice.address), { address: carol.address, amount: 5_000_000n }, alice.address, rules)
  expect(await post('/api/pay', { cborHex: alice.sign(send.split!.hex) })).toEqual({ confirmed: true })
  expect(await post('/api/withdraw', { cborHex: alice.sign(buildWithdrawal(send.output, carol.address).hex) })).toEqual({})
  await soon(() => expect(sum(onCardano(carol.address))).toBe(5_000_000n))
  await soon(async () => expect((await get(`/api/activity?addresses=${alice.address}`))[0]).toMatchObject({ amount: '-5000000', others: [carol.address] }))
  // The head goes on working, and Bob can withdraw all he has.
  expect(await post('/api/withdraw', { cborHex: bob.sign(buildWithdrawal(output, bob.address).hex) })).toEqual({})
  await soon(() => expect(sum(onCardano(bob.address))).toBe(30_000_000n))
}, 100_000)
