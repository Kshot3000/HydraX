import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { concat, fromHex, toHex } from '../core/bytes'
import { accountFrom, entropyFrom, phraseFrom } from '../core/keys'
import type { Head } from '../core/api'
import type { Network } from '../core/network'
import { read, write } from './saved'
import type { Wallet } from './wallets'

// A wallet that lives behind a passkey. The passkey gives a secret only after Face ID, a fingerprint or the screen lock.
// - A new wallet is worked out from that secret. Nothing is stored, and it follows the passkey to the person's other devices.
// - A wallet restored from a phrase can't be, so its phrase is kept in this browser, encrypted with that secret.
// Changing SECRET_INPUT, the labels or HOME would lock people out of their wallets.

const HOME = 'hydrax.kshot.tech'
const SECRET_INPUT = sha256(new TextEncoder().encode('HydraX wallet 1'))
const NEW = 0
const RESTORED = 1

const atHome = () => location.hostname === HOME || location.hostname.endsWith('.' + HOME)
const rpId = () => (atHome() ? HOME : location.hostname)
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n))
const label = (secret: Uint8Array, use: string, length: number) => hkdf(sha256, secret, undefined, new TextEncoder().encode(`HydraX ${use}`), length)

export const canHavePhoneWallet = () => !__PRACTICE__ && window.isSecureContext && 'PublicKeyCredential' in window

type Sealed = Record<string, { iv: string; data: string }>
const SEALED = 'hydrax-sealed-phrases'
const LAST = 'hydrax-passkey'
export const usedBefore = () => read<string | null>(LAST, null) !== null

const UNSUPPORTED = 'This phone or browser can’t keep a wallet yet. It needs iOS 18.4 or later, or Android with Google Password Manager, in Safari or Chrome.'

async function passkey(request: () => Promise<Credential | null>): Promise<PublicKeyCredential> {
  try {
    const c = await request()
    if (c) return c as PublicKeyCredential
  } catch (e) {
    const { name } = e as Error
    if (name === 'NotSupportedError' || name === 'SecurityError') throw new Error(UNSUPPORTED)
    if (name !== 'NotAllowedError' && name !== 'AbortError') throw new Error('Your phone couldn’t open the wallet. Try again.')
  }
  throw new Error('That was cancelled, or there is no HydraX wallet on this device')
}

const secretOf = (c: PublicKeyCredential): Uint8Array | null => {
  const s = c.getClientExtensionResults().prf?.results?.first
  return s ? new Uint8Array(s as ArrayBuffer) : null
}

async function unlock(id: string | null) {
  const c = await passkey(() =>
    navigator.credentials.get({
      publicKey: {
        rpId: rpId(),
        challenge: random(32),
        userVerification: 'required',
        allowCredentials: id ? [{ type: 'public-key', id: fromHex(id) as BufferSource }] : [],
        extensions: { prf: { eval: { first: SECRET_INPUT as BufferSource } } },
      },
    }),
  )
  const secret = secretOf(c)
  if (!secret) throw new Error(UNSUPPORTED)
  const handle = (c.response as AuthenticatorAssertionResponse).userHandle
  return { id: toHex(new Uint8Array(c.rawId)), secret, kind: handle && new Uint8Array(handle)[0] }
}

async function register(kind: number) {
  const name = `HydraX wallet, ${new Date().toLocaleDateString(undefined, { dateStyle: 'medium' })}`
  const c = await passkey(() =>
    navigator.credentials.create({
      publicKey: {
        rp: { id: rpId(), name: 'HydraX' },
        user: { id: concat(Uint8Array.of(kind), random(15)) as BufferSource, name, displayName: name },
        challenge: random(32),
        pubKeyCredParams: [-7, -257].map((alg) => ({ type: 'public-key' as const, alg })),
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        extensions: { prf: { eval: { first: SECRET_INPUT as BufferSource } } },
      },
    }),
  )
  if (!c.getClientExtensionResults().prf?.enabled) throw new Error(UNSUPPORTED)
  const id = toHex(new Uint8Array(c.rawId))
  // Some phones only give the secret when the passkey is used, which means asking twice.
  return { id, secret: secretOf(c) ?? (await unlock(id)).secret }
}

const sealingKey = (secret: Uint8Array) => crypto.subtle.importKey('raw', label(secret, 'phrase lock', 32) as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt'])

async function seal(id: string, secret: Uint8Array, entropy: Uint8Array) {
  const iv = random(12)
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, await sealingKey(secret), entropy as BufferSource)
  write(SEALED, { ...read<Sealed>(SEALED, {}), [id]: { iv: toHex(iv), data: toHex(new Uint8Array(data)) } })
  if (!read<Sealed>(SEALED, {})[id]) throw new Error('This browser won’t keep anything, so it can’t hold your wallet. Leave private browsing and try again.')
  void navigator.storage?.persist?.()
}

async function entropyOf({ id, secret, kind }: Awaited<ReturnType<typeof unlock>>): Promise<Uint8Array> {
  if (kind !== RESTORED) return label(secret, 'wallet', 16)
  const kept = read<Sealed>(SEALED, {})[id]
  if (!kept) throw new Error('This wallet came from a recovery phrase that this browser no longer has. Restore it with the phrase.')
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromHex(kept.iv) as BufferSource }, await sealingKey(secret), fromHex(kept.data) as BufferSource))
}

function walletFrom(id: string, entropy: Uint8Array, network: Network, head: Head): Wallet {
  write(LAST, id)
  const { address, sign } = accountFrom(entropy, network)
  return {
    name: 'This phone',
    address,
    addresses: [address],
    sign: async (tx) => sign(tx),
    cardanoUtxos: () => head.onCardano(address),
    phrase: async () => phraseFrom(await entropyOf(await unlock(id))),
  }
}

export async function createPhoneWallet(network: Network, head: Head): Promise<Wallet> {
  const { id, secret } = await register(NEW)
  return walletFrom(id, await entropyOf({ id, secret, kind: NEW }), network, head)
}

/** Opens the wallet used here last, or lets the person choose among their passkeys. */
export async function openPhoneWallet(network: Network, head: Head, choose = false): Promise<Wallet> {
  const opened = await unlock(choose ? null : read<string | null>(LAST, null))
  return walletFrom(opened.id, await entropyOf(opened), network, head)
}

export async function restorePhoneWallet(phrase: string, network: Network, head: Head): Promise<Wallet> {
  const entropy = entropyFrom(phrase)
  const { id, secret } = await register(RESTORED)
  await seal(id, secret, entropy)
  return walletFrom(id, entropy, network, head)
}
