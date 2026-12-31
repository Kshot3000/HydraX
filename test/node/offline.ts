// A real hydra-node in offline mode: a real head ledger, without Cardano. Needs Docker.
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { toHydraUtxo, writeHydra } from '../../server/hydra'
import type { Utxo } from '../../src/core/value'

const IMAGE = 'ghcr.io/cardano-scaling/hydra-node:2.5.0'
export const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

export function startOffline(name: string, port: number, start: Utxo[]) {
  const dir = mkdtempSync(join(tmpdir(), 'hydrax-node-'))
  chmodSync(dir, 0o777)
  writeFileSync(join(dir, 'utxo.json'), writeHydra(toHydraUtxo(start)))
  copyFileSync(new URL('protocol-parameters.json', import.meta.url), join(dir, 'pp.json'))
  docker('run', '--rm', '-v', `${dir}:/data`, IMAGE, 'gen-hydra-key', '--output-file', '/data/hydra')
  docker('run', '-d', '--name', name, '-p', `127.0.0.1:${port}:4001`, '-v', `${dir}:/data`, IMAGE,
    '--offline-head-seed', '0001', '--initial-utxo', '/data/utxo.json', '--hydra-signing-key', '/data/hydra.sk',
    '--ledger-protocol-parameters', '/data/pp.json', '--persistence-dir', '/data/state', '--api-host', '0.0.0.0', '--api-port', '4001')
}
