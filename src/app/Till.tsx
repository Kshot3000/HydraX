import { useEffect, useMemo, useState } from 'react'
import { renderSVG } from 'uqr'
import type { Head } from '../core/api'
import { type Bill, newTillKey } from '../core/till'
import { MAX_TILL_NAME, type TillLink, tillLink } from './paymentLink'
import type { Till } from './saved'
import { Copy, Face, Field, Message, type Say, Top, useAction } from './ui'

const POLL = 1200
const WRITE_TIME = 30_000

/** What a customer sees after tapping a sticker, until the shop has typed the amount. */
export function AtTill({ head, till, open, type, back }: { head: Head; till: TillLink; open: (b: Bill) => void; type: () => void; back: () => void }) {
  const [problem, setProblem] = useState(false)
  useEffect(() => {
    let on = true
    let timer: ReturnType<typeof setTimeout>
    const look = async () => {
      try {
        const bill = await head.tillBill(till.id)
        if (!on) return
        if (bill) return open(bill)
        setProblem(false)
      } catch {
        if (on) setProblem(true)
      }
      if (on) timer = setTimeout(() => void look(), POLL)
    }
    void look()
    return () => {
      on = false
      clearTimeout(timer)
    }
  }, [head, till.id])
  return (
    <section className="sheet bill">
      <Top title={`Pay ${till.name}`} back={back} />
      <div className="figure" role="status">
        <Face name={till.name} address={till.to} />
        <h2>{till.name}</h2>
        <p>{problem ? 'The bill can’t be loaded right now. Still trying.' : 'The bill shows here once the shop has entered it.'}</p>
      </div>
      <button type="button" className="main plain" onClick={type}>
        Enter the amount myself
      </button>
    </section>
  )
}

/** Sets up a till: one sticker or printed code that always leads to the current bill. */
export function TillSetup({ till, address, base, change }: { till: Till | undefined; address: string; base: string; /** Left out for a chain's register, which head office sets up. */ change?: (t: Till | null) => void }) {
  const [name, setName] = useState('')
  const [written, setWritten] = useState(false)
  const [message, say] = useState<Parameters<Say>[0]>(null)
  const { busy, run } = useAction(say)
  const link = till && tillLink(till, address, base)
  const code = useMemo(() => link && renderSVG(link, { border: 2 }), [link])

  if ((!till || !link) && change)
    return (
      <form
        className="phone"
        onSubmit={(e) => {
          e.preventDefault()
          change({ key: newTillKey(), name: name.trim() })
        }}
      >
        <p>Customers tap a sticker with their phone, see your bill and pay. Their phone needs no app.</p>
        <Field id="till-name" label="Name customers see" placeholder="Corner Café" maxLength={MAX_TILL_NAME} value={name} onChange={(e) => setName(e.target.value)} required />
        <button className="main" disabled={!name.trim()}>
          Set up my till
        </button>
      </form>
    )

  if (!till) return null
  const canWrite = 'NDEFReader' in window
  const touch = (label: string, act: (nfc: NDEFReader, signal: AbortSignal) => Promise<void>, after: string) =>
    run(label, async () => {
      try {
        await act(new NDEFReader(), AbortSignal.timeout(WRITE_TIME))
      } catch (e) {
        const { name } = e as Error
        throw new Error(
          name === 'NotAllowedError'
            ? 'Allow NFC for this page, then try again'
            : name === 'NotSupportedError' || name === 'NotReadableError'
              ? 'Turn on NFC in your phone’s settings, then try again'
              : name === 'AbortError' || name === 'TimeoutError'
                ? 'No sticker was found. Hold it flat against the back of your phone.'
                : 'That sticker didn’t work. It may be locked or too small. Use an NTAG215 or NTAG216.',
        )
      }
      return after
    })
  return (
    <div className="phone">
      <p>
        {change ? 'Enter an amount and press Request for each sale. ' : ''}Whoever taps the sticker for <b>{till.name}</b>, or scans this code, sees that bill.
      </p>
      <div className="qr" role="img" aria-label="QR code for your till" dangerouslySetInnerHTML={{ __html: code! }} />
      {canWrite && (
        <button
          type="button"
          className="main"
          disabled={!!busy}
          onClick={() =>
            void touch('Hold a sticker to your phone', async (nfc, signal) => {
              await nfc.write({ records: [{ recordType: 'url', data: link! }] }, { signal })
              setWritten(true)
            }, 'Your sticker is ready. Tap it with another phone to test it.')
          }
        >
          {busy ?? 'Write a sticker'}
        </button>
      )}
      {written && !busy && (
        <>
          <button type="button" className="main plain" onClick={() => void touch('Hold the sticker to your phone', (nfc, signal) => nfc.makeReadOnly({ signal }), 'Locked. Nobody can change this sticker now.')}>
            Lock the sticker
          </button>
          <small>Lock it before you put it out, so nobody can point it at their own wallet. This can’t be undone.</small>
        </>
      )}
      <Message message={message} />
      <small>{canWrite ? 'Use NTAG215 or NTAG216 stickers.' : 'To make a sticker, open this page in Chrome on an Android phone, or copy the link into a tag writing app. Use NTAG215 or NTAG216 stickers, and lock them.'}</small>
      <p className="links">
        <Copy text={link!}>Copy the link</Copy>
        {change && (
          <button type="button" className="quiet" onClick={() => change(null)}>
            Remove this till
          </button>
        )}
      </p>
    </div>
  )
}
