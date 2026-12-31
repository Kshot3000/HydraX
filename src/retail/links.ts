import { type Network, checkAddress } from '../core/network'

/** What a device needs to become a register. The owner is in here, so that a server can't swap in another. */
export interface RegisterLink {
  key: string
  owner: string
  chain: string
}

export const registerLink = (r: RegisterLink, base: string) => `${base}#register?${new URLSearchParams({ ...r })}`

export function readRegisterLink(text: string, network?: Network): RegisterLink | null {
  const at = text.indexOf('#register?')
  if (at < 0) return null
  const q = new URLSearchParams(text.slice(at + 10))
  const [key, owner, chain] = ['key', 'owner', 'chain'].map((n) => q.get(n) ?? '') as [string, string, string]
  if (!/^[0-9a-f]{32}$/.test(key) || !owner || !chain) throw new Error('This register code is incomplete')
  if (network) checkAddress(owner, network)
  return { key, owner, chain }
}
