import { useSyncExternalStore } from 'react'

/** Chrome's offer to install the app, which it only makes when the app isn't installed yet. */
interface InstallEvent extends Event {
  prompt(): Promise<unknown>
}

let offer: InstallEvent | null = null
const listeners = new Set<() => void>()
const set = (next: InstallEvent | null) => {
  offer = next
  for (const l of listeners) l()
}
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault()
  set(e as InstallEvent)
})
addEventListener('appinstalled', () => set(null))
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export const isInstalled = () => matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
const isApple = () => 'standalone' in navigator

export function keepForOffline() {
  if (import.meta.env.PROD && !__PRACTICE__) navigator.serviceWorker?.register('sw.js').catch(() => {})
}

export function Install() {
  const event = useSyncExternalStore(subscribe, () => offer)
  if (__PRACTICE__ || isInstalled() || !(event || isApple())) return null
  return (
    <details className="move">
      <summary>Add to your home screen</summary>
      <div className="phone">
        {event ? (
          <>
            <p>HydraX then opens like any other app, right on the amount.</p>
            <button
              type="button"
              className="main"
              onClick={() => {
                // Chrome lets each offer be used once, and makes a new one if it's declined.
                set(null)
                void event.prompt()
              }}
            >
              Add HydraX
            </button>
          </>
        ) : (
          <p>
            Press <b>Share</b> in Safari, then <b>Add to Home Screen</b>. HydraX then opens like any other app. If you opened your wallet with a recovery phrase, you need it once more there.
          </p>
        )}
      </div>
    </details>
  )
}
