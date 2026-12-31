// Films two phones using the app on a real Hydra head, and checks the result on Cardano. Start it with `npm run demo:film`.
// Needs Docker, git, ffmpeg and Chrome. CHROME says where Chrome is, if it isn't in the usual place.
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { amountOf } from '../../src/core/value'
import { person } from '../helpers'
import { startDemo } from './demo'
import { onCardano, soon, stopDevnet } from './devnet'
import { type Device, check, createWallet, cutFilm, device, dir, font, openBrowser, pause, type } from './studio'

const OUT = process.argv[2] ?? 'hydrax-demo.mp4'
const PHONE = { width: 390, height: 720 }

const stage = (title: string, text: string, proof: string) => `<style>
  @font-face { font-family: Geist; src: url(data:font/woff2;base64,${font}); font-weight: 100 900 }
  body { margin: 0; width: 1920px; height: 1080px; background: #050607; color: #fff; font-family: Geist; position: relative }
  main { position: absolute; left: 96px; top: 96px; width: 660px; height: 888px; display: flex; flex-direction: column }
  .name { font-size: 34px; font-weight: 600 } h1 { font-size: 68px; line-height: 1.05; font-weight: 600; letter-spacing: -.03em; margin: auto 0 28px }
  p { font-size: 32px; line-height: 1.4; color: #b4bac2; margin: 0 } .proof { font-size: 26px; color: #8fb4ff; margin: 32px 0 auto; white-space: pre-line; line-height: 1.5 }
  footer { font-size: 23px; line-height: 1.45; color: #858c95 } b { position: absolute; top: 30px; width: 520px; text-align: center; font-size: 25px; font-weight: 500; color: #b4bac2 }
</style><b style="left:804px">Maya’s phone</b><b style="left:1348px">Corner Café’s phone</b>
<main><div class="name">HydraX</div><h1>${title}</h1><p>${text}</p><div class="proof">${proof}</div>
<footer>Real hydra-node 2.5.0 and cardano-node on a private Cardano network. Test tokens stand in for USDCx. Passkeys and the NFC sticker are simulated.</footer></main>`

const browser = await openBrowser()
const phones: Device[] = []
try {
  console.log('Starting a private Cardano network and a Hydra node')
  const { url, token, give } = await startDemo(() => {})
  const held = (address: string) => onCardano(address).reduce((n, u) => n + amountOf(u.value, token), 0n)
  const inHead = async (address: string) => ((await (await fetch(`${url}/api/utxos?addresses=${address}`)).json()) as [string, string, Record<string, string>][]).length
  const scenes: { at: number; html: string }[] = []
  const scene = (title: string, text: string, proof = '') => scenes.push({ at: Date.now(), html: stage(title, text, proof) })

  phones.push(await device(browser, 'maya', PHONE), await device(browser, 'cafe', PHONE))
  const [maya, cafe] = phones.map((p) => p.page) as [Page, Page]
  scene('Pay with a tap', 'Two people open a wallet with their fingerprint. No extension and no app to install.')
  const [mayaAddress, cafeAddress] = await Promise.all([createWallet(maya, url), createWallet(cafe, url)])
  await pause(1200)

  // The app looks at Cardano now and then. The film skips the wait.
  const cutFrom = Date.now()
  await give(mayaAddress, 100_000_000n, 20_000_000n)
  await maya.waitForSelector('text=Add 100.00 from Cardano')
  const cut = Date.now() - cutFrom
  scene('Add money from Cardano', 'Maya has 100 USDCx on Cardano, and moves it into the Hydra head.', 'Deposits are sped up here. They take a little over an hour with Hydra’s standard settings.')
  await pause(2000)
  await maya.click('text=Add 100.00 from Cardano')
  await pause(1200)
  await maya.click('.move .main:has-text("Add money")')
  await maya.waitForSelector('.pending')
  await maya.waitForFunction(() => document.querySelector('.balance')!.textContent!.includes('100.00'))
  check(held(mayaAddress) === 0n && (await inHead(mayaAddress)) > 0, 'Maya’s 100 left Cardano and is in the head')
  await pause(1000)
  await maya.click('[aria-label=Back]')

  scene('Any phone is a till', 'The café writes its sticker once, then types each amount.')
  await cafe.click('.purse')
  await cafe.click('text=Take payments in a shop')
  await cafe.fill('#till-name', 'Corner Café')
  await pause(900)
  await cafe.click('text=Set up my till')
  await pause(900)
  await cafe.click('text=Write a sticker')
  await cafe.waitForSelector('text=Your sticker is ready')
  const sticker = (await cafe.getAttribute('html', 'data-sticker'))!
  await pause(1300)
  await cafe.click('[aria-label=Back]')
  await type(cafe, '4.50')
  await cafe.click('.ways >> text=Request')
  await cafe.waitForSelector('.on-till')
  await pause(1000)

  scene('Maya taps the sticker', 'Her phone opens the bill that is on the till right now.')
  await maya.goto('about:blank')
  await maya.goto(sticker)
  await maya.click('text=Open my wallet')
  const pay = maya.locator('button:has-text("Pay 4.50")')
  await pay.waitFor()
  await pause(2500)
  const before = Date.now()
  await pay.click()
  const took = await Promise.all([maya, cafe].map((p) => p.waitForSelector('.done').then(() => Date.now() - before)))
  const seconds = (Math.max(...took) / 1000).toFixed(2)
  check(true, `Paid. Maya saw it after ${took[0]} ms and the café after ${took[1]} ms`)
  scene(`Paid in ${seconds} seconds`, 'Confirmed by the Hydra head, with no fee. Both phones know at once.', `Measured from Maya’s tap to “Paid” on both phones.`)
  await pause(4500)
  await Promise.all([maya.click('text=Done'), cafe.click('text=Done')])

  const carol = person(3).address
  scene('Send to any Cardano wallet', 'Carol has never used HydraX, so her 10 USDCx goes to her wallet on Cardano.')
  await type(maya, '10')
  await maya.click('.ways >> text=Pay')
  await maya.fill('#to', carol)
  await maya.waitForSelector('.where')
  await pause(1800)
  await maya.click('.foot .main')
  await maya.waitForSelector('.done')
  await soon(() => {
    if (held(carol) !== 10_000_000n) throw new Error('Carol has nothing on Cardano yet')
  })
  const [got] = onCardano(carol)
  check(true, `Carol holds 10 on Cardano, in ${got!.ref}`)
  scene('It arrived on Cardano', 'This is the Cardano node’s own answer, not the app’s.', `cardano-cli query utxo\n${carol.slice(0, 18)}…${carol.slice(-6)}\n10.00 test USDCx\n${got!.ref.slice(0, 20)}…`)
  await pause(3500)
  await maya.click('text=Done')
  await maya.click('.purse')
  await cafe.click('.purse')
  await maya.waitForFunction(() => document.querySelector('.balance')!.textContent!.includes('85.50'))
  await cafe.waitForFunction(() => document.querySelector('.balance')!.textContent!.includes('4.50'))
  check(held(cafeAddress) === 0n, 'Maya has 85.50 and the café 4.50, in the head')
  scene('Every dollar adds up', 'Maya 85.50, Corner Café 4.50 and Carol 10.00.', 'github.com/Kshot3000/HydraX\nnpm run demo')
  await pause(4500)
  await cutFilm(browser, OUT, scenes, phones.map((device, i) => ({ device, width: 520, height: 960, left: [804, 1348][i]!, top: 80 })), { from: cutFrom, length: cut })
} catch (e) {
  console.error(e)
  for (const [i, p] of phones.entries()) await p.page.screenshot({ path: join(dir, `stuck-${i}.png`) }).catch(() => {})
  console.error(`What the phones showed is in ${dir}`)
  process.exitCode = 1
} finally {
  await browser.close()
  stopDevnet()
  process.exit()
}
