// The Hydra node's own Cardano wallet, which pays the fees for opening the head, deposits and withdrawals.
//   nodeWallet.ts make <folder>            makes the key, unless there is one, and prints the address
//   nodeWallet.ts check <folder> <url>     checks the Cardano service and prints the balance
import { ed25519 } from '@noble/curves/ed25519.js'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { concat, fromHex, toHex } from '../src/core/bytes'
import { addressFromBytes } from '../src/core/network'
import { hash224 } from '../src/core/tx'

const [action, folder = '.', url = ''] = process.argv.slice(2)
const file = join(folder, 'cardano.sk')

if (action === 'make' && !existsSync(file)) {
  // The format of cardano-cli, which the Hydra node reads. "5820" means that 32 bytes follow.
  const key = { type: 'PaymentSigningKeyShelley_ed25519', description: 'Payment Signing Key', cborHex: '5820' + toHex(ed25519.utils.randomSecretKey()) }
  writeFileSync(file, JSON.stringify(key, null, 4), { mode: 0o600 })
}
const secret = fromHex(JSON.parse(readFileSync(file, 'utf8')).cborHex.slice(4))
const address = addressFromBytes(concat(Uint8Array.of(0x60), fromHex(hash224(ed25519.getPublicKey(secret)))))

if (action === 'check') {
  const ask = async (path: string) => {
    const res = await fetch(`${url}/api/v0${path}`, { headers: { project_id: readFileSync(join(folder, 'cardano-service.key'), 'utf8') }, signal: AbortSignal.timeout(20_000) })
    if (!res.ok && res.status !== 404) throw new Error(`it answered ${res.status}${res.status === 401 || res.status === 403 ? ', so the key is probably wrong' : ''}`)
    return { ok: res.ok, body: await res.json().catch(() => null) }
  }
  try {
    const { body } = await ask('/genesis')
    if (body?.network_magic !== 1) throw new Error('it isn’t on the preprod network')
    const { ok, body: wallet } = await ask(`/addresses/${address}`)
    const lovelace = ok ? BigInt(wallet.amount.find((a: { unit: string }) => a.unit === 'lovelace')?.quantity ?? 0) : 0n
    console.log(`${lovelace / 1_000_000n} test ada (keep at least 30)`)
  } catch (e) {
    console.log(`The Cardano service can’t be used: ${(e as Error).message}`)
    process.exitCode = 1
  }
} else console.log(address)
