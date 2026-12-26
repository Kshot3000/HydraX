const PATIENCE = 10_000
const taken = new Set<string>()

/**
 * Only one thing at a time may spend a wallet's money, in this window or another. Otherwise two of them could pick
 * the same money, and one would fail halfway. Resolves with null if it's taken and `patient` is false.
 */
export async function exclusive<T>(name: string, work: () => Promise<T>, patient = true): Promise<T | null> {
  const key = `hydrax-${name}`
  if (navigator.locks) {
    if (!patient) return navigator.locks.request(key, { ifAvailable: true }, (lock) => (lock ? work() : null))
    let started = false
    try {
      return await navigator.locks.request(key, { signal: AbortSignal.timeout(PATIENCE) }, () => {
        started = true
        return work()
      })
    } catch (e) {
      if (started) throw e
      throw new Error('Another payment from this wallet is still being made. Try again in a moment.')
    }
  }
  // Pages opened from a file have no locks, and only themselves to look out for.
  for (const end = Date.now() + PATIENCE; taken.has(key); await new Promise((r) => setTimeout(r, 50))) {
    if (!patient) return null
    if (Date.now() > end) throw new Error('Another payment from this wallet is still being made. Try again in a moment.')
  }
  taken.add(key)
  try {
    return await work()
  } finally {
    taken.delete(key)
  }
}

/** Runs something that spends this wallet's money. */
export const spending = async <T>(address: string, work: () => Promise<T>): Promise<T> => (await exclusive(`spend-${address}`, work)) as T
