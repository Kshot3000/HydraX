import { useState } from 'react'
import { parseAmount } from '../core/value'
import { MAX_REQUEST_NOTE } from './paymentLink'
import { Copy, Field } from './ui'

const GUIDE = 'https://github.com/Kshot3000/HydraX/blob/main/docs/checkout.md'
const quoted = (text: string) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/** Makes the code for a pay button on someone's own website. */
export function WebsiteButton({ address, base, practice }: { address: string; base: string; practice: boolean }) {
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  let valid = false
  try {
    valid = parseAmount(amount) > 0n
  } catch {}
  const code = `<script src="${new URL('checkout.js', base).href}" async></script>\n<hydrax-pay to="${address}" amount="${quoted(amount.trim())}"${note.trim() && ` note="${quoted(note.trim())}"`}></hydrax-pay>`
  return (
    <div className="phone">
      <p>Put a pay button on your website. It turns to “Paid” when the money is in your wallet.</p>
      <Field id="web-amount" label="Price" inputMode="decimal" placeholder="12.50" value={amount} onChange={(e) => setAmount(e.target.value.replace(',', '.'))} suffix="USDCx" />
      <Field id="web-note" label="What it’s for" placeholder="Poster" maxLength={MAX_REQUEST_NOTE} value={note} onChange={(e) => setNote(e.target.value)} />
      {valid && (
        <>
          <pre>{code}</pre>
          <Copy text={code} className="main">
            Copy the code
          </Copy>
        </>
      )}
      <small>
        {practice && 'This is practice, so this code can’t take payments. '}
        Paste it into your page. Before you send anything, <a href={GUIDE}>check the payment on your own server</a>.
      </small>
    </div>
  )
}
