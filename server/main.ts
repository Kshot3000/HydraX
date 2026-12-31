import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseAmount } from '../src/core/value'
import { createApp } from './app'

const { HYDRA_API = 'http://127.0.0.1:4001', CARDANO_NETWORK = 'preprod', PORT = '8787', HOST = '127.0.0.1', MIN_DEPOSIT = '1', ALLOW_MAINNET, BEHIND_PROXY, CARDANO_SERVICE, CARDANO_SERVICE_KEY_FILE, HISTORY_DIR, SALES_PER_MINUTE } = process.env

if (CARDANO_NETWORK !== 'preprod' && CARDANO_NETWORK !== 'mainnet') throw new Error('CARDANO_NETWORK must be preprod or mainnet')
if (CARDANO_NETWORK === 'mainnet' && ALLOW_MAINNET !== 'yes')
  throw new Error('Mainnet moves real money and this app has not been audited. Set ALLOW_MAINNET=yes if you accept that.')

const { server } = createApp({
  hydraUrl: HYDRA_API,
  network: CARDANO_NETWORK,
  minDeposit: parseAmount(MIN_DEPOSIT),
  behindProxy: BEHIND_PROXY === 'yes',
  ...(CARDANO_SERVICE && CARDANO_SERVICE_KEY_FILE && { cardano: { url: CARDANO_SERVICE.replace(/\/$/, ''), key: readFileSync(CARDANO_SERVICE_KEY_FILE, 'utf8').trim() } }),
  ...(HISTORY_DIR && { historyFile: join(HISTORY_DIR, `${CARDANO_NETWORK}.jsonl`), shopFile: join(HISTORY_DIR, `shops-${CARDANO_NETWORK}.jsonl`) }),
  ...(SALES_PER_MINUTE && { salesPerMinute: Number(SALES_PER_MINUTE) }),
  staticDir: fileURLToPath(new URL('../dist', import.meta.url)),
})
server.listen(Number(PORT), HOST, () => console.log(`HydraX is running on http://${HOST}:${PORT} (${CARDANO_NETWORK}, Hydra node at ${HYDRA_API})`))
