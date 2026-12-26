import { useCallback, useEffect, useRef, useState } from 'react'
import type { Head, Status } from '../core/api'
import { type Offer, buildTakeBackOnCardano, offerAddress, readOffer } from '../core/trade'
import { addSignatures } from '../core/tx'
import { formatAmount } from '../core/value'
import { rulesFor } from './Send'
import { Message, type Say, useAction } from './ui'
import type { Account } from './useHead'
import type { Wallet } from './wallets'

const what = (o: Offer) => (o.usdcx > 0n ? `${formatAmount(o.usdcx)} USDCx` : `${formatAmount(o.ada)} ada`)

/** Trade offers that went to Cardano when their head closed. Shows nothing when there are none. */
export function LeftOffers({ head, status, wallet, account, done }: { head: Head; status: Status; wallet: Wallet; account: Account | null; done: () => void }) {
  const [offers, setOffers] = useState<Offer[]>([])
  /** Taken back, though Cardano may not show it yet. */
  const gone = useRef(new Set<string>())
  const [message, say] = useState<Parameters<Say>[0]>(null)
  const { busy, run } = useAction(say)
  const { network, ready } = status
  // Offers take a while to reach Cardano after a head closes. The account is loaded again now and then.
  const again = ready || account

  const look = useCallback(async () => {
    const found = await head.onCardano(offerAddress(network)).catch(() => null)
    if (found) setOffers(found.flatMap((u) => readOffer(u, rulesFor(status)) ?? []).filter((o) => wallet.addresses.includes(o.owner) && !gone.current.has(o.utxo.ref)))
    // A new status object comes with every refresh, but only these parts of it matter.
  }, [head, network, wallet, again])
  useEffect(() => void look(), [look])

  const takeBack = (o: Offer) =>
    run('Preparing', async (progress) => {
      const [utxos, rules] = await Promise.all([wallet.cardanoUtxos(), head.cardanoRules()])
      const tx = buildTakeBackOnCardano(o, utxos, wallet.address, rules)
      progress('Waiting for your wallet')
      const signed = addSignatures(tx.hex, await wallet.sign(tx.hex))
      progress('Sending to Cardano')
      await head.reclaimOffer(signed)
      gone.current.add(o.utxo.ref)
      setOffers((all) => all.filter((x) => x !== o))
      done()
      return 'It’s on its way to your Cardano wallet, usually within minutes.'
    })

  if (!offers.length && !message) return null
  return (
    <section className="left">
      {offers.length > 0 && (
        <>
          <h3>Left on Cardano</h3>
          <p className="ada">The head closed while your trade offers were open. Taking one back costs a Cardano fee of about 0.3 ada.</p>
          <ul className="repeats">
            {offers.map((o) => (
              <li key={o.utxo.ref}>
                <b>{what(o)}</b>
                <button type="button" className="quiet start" disabled={!!busy} onClick={() => void takeBack(o)}>
                  Take it back
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <Message message={busy ? { text: busy } : message} />
    </section>
  )
}
