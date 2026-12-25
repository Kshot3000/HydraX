import { practicePeople } from '../app/wallets'
import { USDCX } from '../core/network'
import { balance, buildPayment } from '../core/payments'
import { PracticeHead } from '../core/practiceHead'
import { addSignatures } from '../core/tx'
import { amountOf, formatAmount, parseAmount } from '../core/value'

const $ = (id: string) => document.getElementById(id)!

/** The app's payment code against the simulated head, with keys that live as long as the page. */
export function startDemo() {
  const token = USDCX.preprod
  let head = new PracticeHead()
  let people = practicePeople(head)
  let busy = false
  let title = 'Paid'

  const show = async () => {
    const rows = await Promise.all(
      people.map(async (p) => {
        const li = document.createElement('li')
        const sum = document.createElement('b')
        sum.textContent = formatAmount(balance(await head.utxos(p.addresses), token))
        li.append(p.name === 'You' ? 'You have' : p.name, sum)
        return li
      }),
    )
    $('balances').replaceChildren(...rows)
  }
  const print = (title: string, amount: string, to: string, ada: string, time: string, id: string) => {
    $('slip-title').textContent = title
    $('slip-amount').firstChild!.textContent = `${amount} `
    $('slip-to').textContent = to
    $('slip-ada').textContent = ada
    $('slip-time').textContent = time
    $('slip-id').textContent = id
    const paper = $('receipt')
    paper.classList.remove('print')
    void paper.offsetWidth
    paper.classList.add('print')
  }

  $('pay').addEventListener('submit', async (e) => {
    e.preventDefault()
    if (busy) return
    busy = true
    title = 'Paid'
    try {
      const amount = parseAmount(($('amount') as HTMLInputElement).value)
      const chosen = Number(new FormData(e.target as HTMLFormElement).get('who'))
      const { coinsPerByte } = await head.status()
      const attempt = async () => {
        const you = people[0]!
        const to = people[chosen]!
        const started = performance.now()
        const tx = buildPayment(await head.utxos(you.addresses), [{ address: to.address, amount }], you.address, { token, coinsPerByte })
        await head.pay(addSignatures(tx.hex, await you.sign(tx.hex)))
        return { tx, to, ms: performance.now() - started }
      }
      const { tx, to, ms } = await attempt().catch((error: Error) => {
        // Ada travels with every payment, so it runs out first. Hand out fresh play money.
        if (!/more ada/.test(error.message)) throw error
        head = new PracticeHead()
        people = practicePeople(head)
        title = 'Paid, with fresh play money'
        return attempt()
      })
      print(title, formatAmount(amount), to.name, formatAmount(amountOf(tx.outputs[0]!.value, 'lovelace')), `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`, `${tx.txId.slice(0, 8)}…${tx.txId.slice(-6)}`)
    } catch (error) {
      print((error as Error).message, '0.00', 'Nobody', '–', '–', '–')
    }
    await show()
    busy = false
  })
  void show()
}
