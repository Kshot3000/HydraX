import { type ReactNode, useState } from 'react'

export type Say = (message: { text: string; bad?: boolean } | null) => void

export function Field({ id, label, hint, suffix, ...input }: { id: string; label: string; hint?: ReactNode; suffix?: ReactNode } & React.InputHTMLAttributes<HTMLInputElement>) {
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

export function Copy({ text, children = 'Copy', className = 'quiet' }: { text: string; children?: ReactNode; className?: string }) {
  const [state, setState] = useState<'copied' | 'failed' | null>(null)
  const copy = async () => {
    setState(await navigator.clipboard.writeText(text).then(() => 'copied' as const, () => 'failed' as const))
    setTimeout(() => setState(null), 2000)
  }
  return (
    <button type="button" className={className} onClick={() => void copy()}>
      {state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : children}
    </button>
  )
}

export function Message({ message }: { message: Parameters<Say>[0] }) {
  return <div role="status">{message && <p className={message.bad ? 'message bad' : 'message'}>{message.text}</p>}</div>
}

export function Top({ title, back }: { title: string; back: () => void }) {
  return (
    <div className="top">
      <button type="button" className="round" onClick={back} aria-label="Back">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M15 5l-7 7 7 7" />
        </svg>
      </button>
      <h2>{title}</h2>
    </div>
  )
}

const COLOURS = ['#0b3c49', '#c2410c', '#6d28d9', '#0f766e', '#be185d', '#1d4ed8']

/** A coloured disc with initials. The colour comes from the address, so it stays the same. */
export function Face({ name, address }: { name: string; address: string }) {
  let n = 0
  for (const c of address) n = (n * 31 + c.charCodeAt(0)) >>> 0
  const initials = name.startsWith('addr') ? name.slice(-2) : name.split(/\s+/).slice(0, 2).map((w) => w[0]).join('')
  return (
    <span className="face" style={{ background: COLOURS[n % COLOURS.length] }} aria-hidden="true">
      {initials.toUpperCase()}
    </span>
  )
}

export const shorten = (address: string) => `${address.slice(0, 14)}…${address.slice(-6)}`
