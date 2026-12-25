import { practicePeople } from '../app/wallets'
import { USDCX } from '../core/network'
import { balance, buildPayment } from '../core/payments'
import { PracticeHead } from '../core/practiceHead'
import { addSignatures } from '../core/tx'
import { formatAmount, parseAmount } from '../core/value'

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', '⌫']
const FACES: Record<string, [string, string, string]> = { Maya: ['#ffd9cf', '#7a1d0c', 'Friend'], 'Corner Café': ['#ffe9b0', '#6b4700', 'Shop'] }

/** The phone at the top of the page. It pays with the app's own code, play money and a simulated head. */
export function startDemo(root: HTMLElement) {
  const token = USDCX.preprod
  let head = new PracticeHead()
  let people = practicePeople(head)
  let typed = '12.50'
  let untouched = true
  let busy = false

  const face = (name: string) => `<span class="face" style="--f:${FACES[name]![0]};--t:${FACES[name]![1]}">${name[0]}</span>`
  root.innerHTML = `<div class="app" data-step="amount">
    <div class="top"><span class="face" style="--f:#e4def9;--t:#3f2a86">Y</span><span><span class="balance"></span><small>USDCx, play money</small></span></div>
    <div class="amount" aria-live="polite"><span></span><small>USDCx</small></div>
    <p class="problem" role="status"></p>
    <div class="pad">${KEYS.map((k) => `<button type="button" data-key="${k}"${k === '⌫' ? ' aria-label="Delete"' : ''}>${k}</button>`).join('')}</div>
    <button type="button" class="go">Pay</button>
    <div class="sheet"><h3></h3>${Object.keys(FACES).map((name) => `<button type="button" data-person="${name}">${face(name)}<span>${name}<small>${FACES[name]![2]}</small></span></button>`).join('')}<button type="button" class="back">Back</button></div>
    <div class="paid" role="status"><svg viewBox="0 0 84 84" fill="none" stroke="currentColor" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="42" cy="42" r="38" stroke-width="4"/><path d="m26 43 11 11 21-24"/></svg><strong></strong><span></span><small></small><button type="button" class="done">Done</button></div>
  </div>`
  const app = root.firstElementChild as HTMLElement
  const $ = (selector: string) => app.querySelector<HTMLElement>(selector)!
  const step = (name: 'amount' | 'who' | 'paid') => (app.dataset.step = name)

  const show = async () => {
    $('.amount span').textContent = typed || '0'
    $('.amount').classList.toggle('long', typed.length > 5)
    $('.balance').textContent = formatAmount(balance(await head.utxos(people[0]!.addresses), token))
  }
  const press = (key: string) => {
    if (untouched && key !== '⌫') typed = ''
    untouched = false
    if (key === '⌫') typed = typed.slice(0, -1)
    else if ((key === '.' && typed.includes('.')) || /\.\d\d$/.test(typed) || typed.length > 6) return
    else typed = key === '.' && !typed ? '0.' : typed === '0' && key !== '.' ? key : typed + key
  }
  const pay = async (name: string) => {
    const amount = parseAmount(typed)
    const { coinsPerByte } = await head.status()
    const attempt = async () => {
      const you = people[0]!
      const to = people.find((p) => p.name === name)!
      const started = performance.now()
      const tx = buildPayment(await head.utxos(you.addresses), [{ address: to.address, amount }], you.address, { token, coinsPerByte })
      await head.pay(addSignatures(tx.hex, await you.sign(tx.hex)))
      return performance.now() - started
    }
    const ms = await attempt().catch((error: Error) => {
      // Ada travels with every payment, so it runs out first. Start over with fresh play money.
      if (!/more ada/.test(error.message)) throw error
      head = new PracticeHead()
      people = practicePeople(head)
      return attempt()
    })
    $('.paid strong').textContent = formatAmount(amount)
    $('.paid span').textContent = `USDCx paid to ${name}`
    $('.paid small').textContent = `A real Cardano transaction, built, signed and checked on your device in ${Math.max(1, Math.round(ms))} ms`
    step('paid')
  }

  app.addEventListener('click', async (e) => {
    const button = (e.target as Element).closest('button')
    if (!button || busy) return
    busy = true
    $('.problem').textContent = ''
    try {
      if (button.dataset.key) press(button.dataset.key)
      else if (button.className === 'go') {
        const amount = parseAmount(typed || '0')
        const short = amount - balance(await head.utxos(people[0]!.addresses), token)
        if (amount <= 0n) throw new Error('Type an amount first')
        if (short > 0n) throw new Error(`That’s ${formatAmount(short)} more than you have`)
        $('.sheet h3').textContent = `Pay ${formatAmount(amount)} to`
        step('who')
      } else if (button.className === 'back') step('amount')
      else if (button.dataset.person) await pay(button.dataset.person)
      else if (button.className === 'done') {
        typed = ''
        step('amount')
      }
    } catch (error) {
      step('amount')
      $('.problem').textContent = (error as Error).message
    }
    await show()
    busy = false
  })
  void show()
}
