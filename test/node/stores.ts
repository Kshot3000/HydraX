// A day at a chain of stores on a real Hydra head, clicked through and filmed: head office, a register and a customer's
// phone, with a crowd paying at the other registers. Start it with `npm run demo:stores`. Needs what demo:film needs.
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { readOut, toJson } from '../../src/core/api'
import { after, buildFloats, buildSale, drawerDatum } from '../../src/core/drawer'
import { checkDraft, planDeposit } from '../../src/core/payments'
import { registerKey } from '../../src/core/registerKeys'
import { type Chain, chargeNote } from '../../src/core/shops'
import { type Utxo, amountOf } from '../../src/core/value'
import { person } from '../helpers'
import { startDemo } from './demo'
import { onCardano, soon, stopDevnet } from './devnet'
import { type Device, type Frame, check, createWallet, cutFilm, device, dir, font, openBrowser, pause } from './studio'

const OUT = process.argv[2] ?? 'hydrax-stores.mp4'
const CROWD = Number(process.argv[3] ?? 800)
const PACE = 40

const STORES = ['Harbor Street', 'Old Mill', 'Union Square', 'Station Hall', 'Lakeshore', 'North Gate', 'Canal Walk', 'Cedar Hill']
const ITEMS = `code,name,price,group,no tax
4011,Bananas,1.25,Produce,yes
4046,Avocado,1.50,Produce,yes
4087,Tomatoes,2.80,Produce,yes
5001,Sourdough loaf,5.50,Bakery,yes
5002,Butter croissant,2.75,Bakery
5004,"Bagels, six",4.80,Bakery,yes
6001,Flat white,4.50,Drinks
6002,Cold brew,4.95,Drinks
6003,Orange juice,6.20,Drinks,yes
7001,Olive oil,12.50,Pantry,yes
7005,Coffee beans,14.90,Pantry,yes
8003,Tote bag,6.00,Home`

const stage = (title: string, text: string, proof = '') => `<style>
  @font-face { font-family: Geist; src: url(data:font/woff2;base64,${font}); font-weight: 100 900 }
  body { margin: 0; width: 1920px; height: 1080px; background: #050607; color: #fff; font-family: Geist; position: relative }
  h1 { position: absolute; left: 60px; top: 44px; margin: 0; font-size: 60px; line-height: 1.1; font-weight: 600; letter-spacing: -.03em }
  p { position: absolute; left: 60px; top: 130px; margin: 0; width: 1240px; font-size: 29px; line-height: 1.4; color: #b4bac2 }
  .proof { position: absolute; right: 60px; top: 58px; width: 500px; font-size: 25px; line-height: 1.45; color: #8fb4ff; text-align: right; white-space: pre-line }
  footer { position: absolute; left: 60px; bottom: 26px; font-size: 20px; color: #858c95 } b { position: absolute; top: 262px; font-size: 22px; font-weight: 500; color: #b4bac2 }
</style><h1>${title}</h1><p>${text}</p><div class="proof">${proof}</div>
<b style="left:60px">Head office</b><b style="left:930px">Register 1, Harbor Street</b><b style="left:1520px">A customer’s phone</b>
<footer>HydraX Retail. Real hydra-node 2.5.0 and cardano-node on a private Cardano network. Test tokens stand in for USDCx. Passkeys and the NFC sticker are simulated.</footer>`
const PLACES = [
  { viewport: { width: 1120, height: 912 }, width: 840, height: 684, left: 60, top: 306 },
  { viewport: { width: 820, height: 1000 }, width: 560, height: 684, left: 930, top: 306 },
  { viewport: { width: 390, height: 784 }, width: 340, height: 684, left: 1520, top: 306 },
]

const browser = await openBrowser()
const devices: Device[] = []
try {
  console.log('Starting a private Cardano network and a Hydra node')
  const { url, token, give } = await startDemo(() => {}, 100_000)
  const rules = { token, coinsPerByte: 4310n }
  const call = async (path: string, body?: unknown, key?: string) => {
    const res = await fetch(`${url}/api${path}`, { method: body ? 'POST' : 'GET', headers: key ? { authorization: `Bearer ${key}` } : {}, ...(body !== undefined && { body: toJson(body) }) })
    const data = (await res.json()) as any
    if (!res.ok) throw new Error(`${path}: ${data.error}`)
    return data
  }
  const money = async (address: string) => (await call(`/utxos?addresses=${address}`)).map(readOut) as Utxo[]
  const sum = (utxos: Utxo[]) => utxos.reduce((n, u) => n + amountOf(u.value, token), 0n)

  for (const [i, name] of ['office', 'register', 'phone'].entries()) devices.push(await device(browser, name, PLACES[i]!.viewport, i === 2 ? 2 : 1.5))
  const [office, register, phone] = devices.map((d) => d.page) as [Page, Page, Page]

  // The app is made for phones. On a wide screen some of its buttons aren't there.
  await office.setViewportSize(PLACES[2]!.viewport)
  // Before the film: everyone moves test money into the head, as they would long before they go shopping.
  const [officeAddress, phoneAddress] = await Promise.all([createWallet(office, url), createWallet(phone, url)])
  const crowd = person(9)
  await give(officeAddress, 100_000_000n, 600_000_000n)
  await give(phoneAddress, 100_000_000n, 20_000_000n)
  await give(crowd.address, 100_000_000n * BigInt(CROWD), 20_000_000_000n)
  const wallet = onCardano(crowd.address)
  const plan = planDeposit(wallet, 100_000_000n * BigInt(CROWD), 19_000_000_000n, crowd.address, rules)
  const draft = await call('/deposit/draft', plan)
  checkDraft(draft.cborHex, plan, wallet.map((u) => u.ref))
  await call('/deposit/submit', { cborHex: crowd.sign(draft.cborHex) })
  for (const [page, ada] of [[office, '580'], [phone, '15']] as const) {
    await page.click('text=Add 100.00 from Cardano')
    await page.fill('#move-ada', ada)
    await page.click('.move .main:has-text("Add money")')
  }
  await Promise.all([office, phone].map((p) => p.waitForFunction(() => document.querySelector('.balance')!.textContent!.includes('100.00'))))
  let own = await soon(async () => {
    const utxos = await money(crowd.address)
    if (!utxos.length) throw new Error('The deposit did not arrive')
    return utxos
  })
  const purses: Utxo[] = []
  const shopper = (i: number) => person(10 + (i % 200))
  while (purses.length < CROWD) {
    const group = Array.from({ length: Math.min(80, CROWD - purses.length) }, (_, k) => shopper(purses.length + k).address)
    const tx = buildFloats(group, 90_000_000n, own, crowd.address, rules)
    own = after(own, tx, crowd.address)
    purses.push(...tx.outputs.slice(0, group.length).map((o, k) => ({ ...o, ref: `${tx.txId}#${k}` })))
    await call('/pay', { cborHex: crowd.sign(tx.hex) })
  }
  await phone.goto(`${url}/app.html`)
  await office.setViewportSize(PLACES[0]!.viewport)
  for (const page of [office, register, phone]) page.setDefaultTimeout(15_000)
  await Promise.all([office.goto(`${url}/retail.html`), register.goto(`${url}/retail.html`)])
  await pause(1000)

  const scenes: { at: number; html: string }[] = []
  const scene = (title: string, text: string, proof = '') => scenes.push({ at: Date.now(), html: stage(title, text, proof) })
  scene('Set up a chain of stores', 'Head office opens with a fingerprint. Stores and prices come from the spreadsheets the chain already has.')
  await pause(1500)
  await office.click('text=Open my wallet')
  await office.fill('#chain-name', 'Lantern Market')
  await pause(900)
  await office.click('button:text-is("Start")')
  await office.click('.bar >> text=Items')
  await office.setInputFiles('input[type=file]', { name: 'items.csv', mimeType: 'text/csv', buffer: Buffer.from(ITEMS) })
  await office.waitForSelector('text=Olive oil')
  await pause(1300)
  await office.click('.bar >> text=Stores')
  await office.setInputFiles('input[type=file]', { name: 'stores.csv', mimeType: 'text/csv', buffer: Buffer.from(STORES.map((name, i) => `00${i + 1},${name},${i % 2 ? 6.25 : 8.875},5`).join('\n')) })
  await office.waitForSelector('text=40 registers')
  await pause(1300)

  scene('A cash drawer for every register', 'Each one is a smart contract. Anyone can pay in, and only head office can take the money out.', '40 drawers in one transaction')
  await office.click('text=Open the drawers')
  await office.waitForSelector('text=40 registers ready to sell')
  await office.fill('[aria-label="USDCx for each register"]', '2')
  await office.click('text=Give to 40 registers')
  await office.waitForSelector('text=/40 registers got/')
  check((await money(officeAddress)).length > 0, 'Head office opened 40 drawers and gave each register money for refunds')
  await office.click('li button:has-text("Harbor Street")')
  await office.click('.registers button:text-is("Register 1")')
  const link = (await office.getAttribute('.pair a', 'href'))!
  await pause(1500)

  scene('Any tablet becomes a register', 'It scans one code. It has no wallet, and never holds the day’s money.')
  await register.goto('about:blank')
  await register.goto(link)
  await register.waitForSelector('.items button')
  await register.click('.bar >> text=Setup')
  await register.click('text=Write a sticker')
  await register.waitForSelector('text=Your sticker is ready')
  const sticker = (await register.getAttribute('html', 'data-sticker'))!
  await pause(1000)
  await register.click('.bar >> text=Sell')
  await office.click('.bar >> text=Live')
  await pause(700)

  scene('Ring it up', 'Tap items, search, or scan barcodes. Each store has its own sales tax.')
  for (const name of ['Sourdough loaf', 'Avocado', 'Flat white', 'Olive oil']) {
    await register.click(`.items button:has-text("${name}")`)
    await pause(450)
  }
  await pause(500)
  await register.click('.basket .main')
  await register.waitForSelector('.stage-bill .qr')
  await pause(1100)
  scene('The customer taps', 'The sticker opens this bill on their own phone. They need no ada for it, and there is no fee.')
  await phone.goto('about:blank')
  await phone.goto(sticker)
  await phone.click('text=Open my wallet')
  const pay = phone.locator('button:has-text("Pay 24.40")')
  await pay.waitFor()
  await pause(1800)
  const adaOf = async () => (await money(phoneAddress)).reduce((n, u) => n + amountOf(u.value, 'lovelace'), 0n)
  const ada = await adaOf()
  const before = Date.now()
  await pay.click()
  const took = await Promise.all([phone.waitForSelector('.done'), register.waitForSelector('.stage-paid')].map((p) => p.then(() => Date.now() - before)))
  check(true, `Paid. The customer saw it after ${took[0]} ms and the register after ${took[1]} ms`)
  check((await adaOf()) === ada && sum(await money(phoneAddress)) === 75_600_000n, 'The customer paid 24.40 and no ada')
  scene(`Paid in ${(Math.max(...took) / 1000).toFixed(2)} seconds`, 'Final on the Hydra head. The register, the phone and head office all know at once.', 'Measured from the customer’s tap\nto “Paid” on both screens')
  await pause(3200)
  await register.click('text=Next customer')
  await phone.click('text=Done')

  const chainKey = (await office.evaluate(() => Object.values(JSON.parse(localStorage.getItem('hydrax-chains')!))[0])) as string
  const chain = (await call('/v1/chain', undefined, chainKey)) as Chain
  const registers = chain.stores.flatMap((s) => s.registers.map((r) => ({ ...r, tax: s.tax })))
  const costs = (await call('/status')).contractCosts.map(BigInt)
  scene('Then the lunch rush', `${CROWD} more customers pay at all ${registers.length} registers. Every sale is its own transaction on the same head.`, `${CROWD} customers, one Hydra node`)
  const began = performance.now()
  const waits: number[] = []
  let total = 0n
  await Promise.all(
    registers.map(async (r, n) => {
      const drawers = async () => (await call('/v1/drawers', undefined, chainKey)).map(readOut).find((u: Utxo) => u.datum === drawerDatum(chain.owner, r.id, token)) as Utxo
      let drawer = await drawers()
      for (let i = n; i < CROWD; i += registers.length) {
        await pause(Math.max(0, began + (i * 1000) / PACE - performance.now()))
        const amount = BigInt(350 + ((i * 7919) % 4200)) * 10_000n
        const charge = await call('/v1/charges', { amount }, registerKey(chainKey, r.n))
        const who = shopper(i)
        const tx = buildSale(drawer, amount, [purses[i]!], who.address, rules, costs, chargeNote(charge))
        const t = performance.now()
        const { confirmed } = await call('/pay', { cborHex: who.sign(tx.hex) })
        waits.push(performance.now() - t)
        if (!confirmed) throw new Error('A sale was not confirmed')
        total += amount
        drawer = { ...tx.outputs[0]!, ref: `${tx.txId}#0` }
      }
    }),
  )
  const seconds = (performance.now() - began) / 1000
  waits.sort((a, b) => a - b)
  const half = Math.round(waits[Math.floor(waits.length / 2)]!)
  const books = await call('/v1/sales', undefined, chainKey)
  check(books.count === CROWD + 1 && BigInt(books.sales) === total + 24_400_000n, `${CROWD} sales in ${seconds.toFixed(1)} seconds, half of them paid within ${half} ms, and the books add up`)
  scene(`${CROWD} sales in ${seconds.toFixed(0)} seconds`, 'Head office watched each one arrive, and the books add up to the cent.', `Half of them were paid within\n${(half / 1000).toFixed(2)} seconds`)
  await pause(3500)

  scene('Collect every drawer', 'One click empties all the registers into head office’s wallet, while they go on selling.')
  await office.evaluate(() => document.querySelector('.collect')!.scrollIntoView({ block: 'center', behavior: 'smooth' }))
  await pause(1700)
  await office.click('.collect .main')
  await office.waitForSelector('text=/Collected [0-9]/')
  console.log(await office.textContent('.collect [role=status]'))
  await pause(3500)

  scene('Refunds go back to who paid', 'They come out of a small float, so a stolen register can never spend the sales.')
  await register.click('.bar >> text=Sales')
  await register.click('li:has-text("Sourdough") button:has-text("Refund")')
  await register.fill('#refund', '1.50')
  await pause(1200)
  await register.click('text=Give it back')
  await register.waitForSelector('text=Refunded 1.50')
  await phone.click('.purse')
  await phone.waitForFunction(() => document.querySelector('.balance')!.textContent!.includes('77.10'))
  check(true, 'The refund of 1.50 reached the customer')
  await pause(2500)
  const held = sum(await money(officeAddress))
  check(held === 100_000_000n - 80_000_000n + total + 24_400_000n, 'Head office holds every sale')
  scene('Built on Hydra, open source', 'Contract, server, registers and head office. Run this yourself.', 'github.com/Kshot3000/HydraX\nnpm run demo:stores')
  await pause(4000)

  await cutFilm(browser, OUT, scenes, devices.map((device, i): Frame => ({ device, ...PLACES[i]! })))
} catch (e) {
  console.error(e)
  for (const [i, d] of devices.entries()) await d.page.screenshot({ path: join(dir, `stuck-${i}.png`) }).catch(() => {})
  console.error(`What the screens showed is in ${dir}`)
  process.exitCode = 1
} finally {
  await browser.close()
  stopDevnet()
  process.exit()
}
