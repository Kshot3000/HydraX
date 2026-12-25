import { type FormEvent, useEffect, useState } from 'react'
import type { Head } from '../core/api'
import type { Network } from '../core/network'
import { createPhoneWallet, openPhoneWallet, restorePhoneWallet, usedBefore } from './phoneWallet'
import { markBackedUp } from './saved'
import { Message, type Say, useAction } from './ui'
import type { Wallet } from './wallets'

/** Create, open or restore the wallet that lives on this phone. */
export function PhoneWallet({ head, network, open }: { head: Head; network: Network | undefined; open: (w: Wallet) => void }) {
  const [restoring, setRestoring] = useState(false)
  const [phrase, setPhrase] = useState('')
  const [message, say] = useState<Parameters<Say>[0]>(null)
  const { busy, run } = useAction(say)
  const known = usedBefore()
  const start = (action: (n: Network, h: Head) => Promise<Wallet>) => void run('Waiting for your phone', async () => open(await action(network!, head)))
  const off = !network || !!busy

  if (restoring)
    return (
      <form
        className="phone"
        onSubmit={(e: FormEvent) => {
          e.preventDefault()
          start((n, h) => restorePhoneWallet(phrase, n, h))
        }}
      >
        <div className="field">
          <label htmlFor="phrase">Your recovery phrase</label>
          <textarea id="phrase" rows={4} autoCapitalize="none" autoComplete="off" autoCorrect="off" spellCheck={false} value={phrase} onChange={(e) => setPhrase(e.target.value)} aria-describedby="phrase-hint" required />
          <small id="phrase-hint">Phrases from other Cardano wallets work too, but don’t bring one that guards your savings.</small>
        </div>
        <Message message={message} />
        <button className="main" disabled={off}>
          {busy ?? 'Restore my wallet'}
        </button>
        <button type="button" className="quiet" onClick={() => (setRestoring(false), setPhrase(''), say(null))}>
          Go back
        </button>
      </form>
    )
  return (
    <div className="phone">
      <Message message={message} />
      <button type="button" className="main" disabled={off} onClick={() => start((n, h) => (known ? openPhoneWallet(n, h) : createPhoneWallet(n, h)))}>
        {busy ?? (known ? 'Open my wallet' : 'Create my wallet')}
      </button>
      <small>{known ? 'Opens with your face, fingerprint or screen lock.' : 'Takes a few seconds. It opens with your face, fingerprint or screen lock.'}</small>
      <p className="links">
        <button type="button" className="quiet" disabled={off} onClick={() => start((n, h) => openPhoneWallet(n, h, true))}>
          {known ? 'Open another' : 'I already have one'}
        </button>
        {known && (
          <button type="button" className="quiet" disabled={off} onClick={() => start(createPhoneWallet)}>
            Create new
          </button>
        )}
        <button type="button" className="quiet" disabled={off} onClick={() => setRestoring(true)}>
          Use a recovery phrase
        </button>
      </p>
    </div>
  )
}

/** Shows the recovery phrase, after the phone checks that it's really its owner asking. */
export function Backup({ wallet, saved, done }: { wallet: Wallet; saved: boolean; done: () => void }) {
  const [words, setWords] = useState<string[] | null>(null)
  const [message, say] = useState<Parameters<Say>[0]>(null)
  const { busy, run } = useAction(say)
  useEffect(() => {
    const hide = () => document.hidden && setWords(null)
    document.addEventListener('visibilitychange', hide)
    return () => document.removeEventListener('visibilitychange', hide)
  }, [])
  return (
    <div className="phone">
      <p>
        These words are the only way back in if you lose your passkey, and they open this wallet in other Cardano wallets too. Write them on paper. Anyone who has them can take your money, and HydraX will never ask for them.
      </p>
      {words ? (
        <>
          <ol className="words">
            {words.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ol>
          <button
            type="button"
            className="main"
            onClick={() => {
              markBackedUp(wallet.address)
              setWords(null)
              done()
            }}
          >
            I’ve written them down
          </button>
        </>
      ) : (
        <button type="button" className={saved ? 'main plain' : 'main'} disabled={!!busy} onClick={() => void run('Waiting for your phone', async () => setWords((await wallet.phrase!()).split(' ')))}>
          {busy ?? (saved ? 'Show my words again' : 'Show my words')}
        </button>
      )}
      <Message message={message} />
    </div>
  )
}
