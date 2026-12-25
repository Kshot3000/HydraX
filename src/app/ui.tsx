import { type ReactNode, useState } from 'react'

export type Say = (message: { text: string; bad?: boolean } | null) => void

export function Field({ id, label, hint, suffix, ...input }: { id: string; label: string; hint?: ReactNode; suffix?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <span className="input">
        <input id={id} autoComplete="off" spellCheck={false} aria-describedby={hint ? `${id}-hint` : undefined} {...input} />
        {suffix && <span>{suffix}</span>}
      </span>
      {hint && <small id={`${id}-hint`}>{hint}</small>}
    </div>
  )
}

/** Runs one action at a time, and reports how it went. */
export function useAction(say: Say) {
  const [busy, setBusy] = useState<string | null>(null)
  const run = async (label: string, action: (progress: (label: string) => void) => Promise<string | void>) => {
    if (busy) return
    setBusy(label)
    say(null)
    try {
      const text = await action(setBusy)
      if (text) say({ text })
    } catch (e) {
      say({ text: (e as Error).message, bad: true })
    } finally {
      setBusy(null)
    }
  }
  return { busy, run }
}

export function Copy({ text, children = 'Copy' }: { text: string; children?: ReactNode }) {
  const [state, setState] = useState<'copied' | 'failed' | null>(null)
  const copy = async () => {
    setState(await navigator.clipboard.writeText(text).then(() => 'copied' as const, () => 'failed' as const))
    setTimeout(() => setState(null), 2000)
  }
  return (
    <button type="button" className="quiet" onClick={() => void copy()}>
      {state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : children}
    </button>
  )
}

export const shorten = (address: string) => `${address.slice(0, 14)}…${address.slice(-6)}`
