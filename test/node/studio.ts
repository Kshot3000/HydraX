// What the films share: devices with a passkey that are recorded, and the cutting. Needs ffmpeg and Chrome.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Browser, type Page, chromium } from 'playwright-core'

export const dir = mkdtempSync(join(tmpdir(), 'hydrax-film-'))
export const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
export const check = (ok: boolean, what: string) => {
  if (!ok) throw new Error(`Not so: ${what}`)
  console.log(`✓ ${what}`)
}
/** CHROME says where Chrome is, if it isn't in the usual place. */
export const openBrowser = () => chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' })

export interface Shot {
  at: number
  file: string
}

export type Device = Awaited<ReturnType<typeof device>>
/** A phone, tablet or computer with a passkey, filmed from now on. */
export async function device(browser: Browser, name: string, viewport: { width: number; height: number }, deviceScaleFactor = 2) {
  const context = await browser.newContext({ viewport, deviceScaleFactor, hasTouch: true })
  const page = await context.newPage()
  page.setDefaultTimeout(40_000)
  // Stands in for the phone's NFC chip, and remembers what was written to the sticker. A string, because tsx changes functions.
  await page.addInitScript(`window.NDEFReader = class {
    async write(m) { document.documentElement.dataset.sticker = m.records[0].data }
    async makeReadOnly() {}
  }`)
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true },
  })
  const shots: Shot[] = []
  mkdirSync(join(dir, name))
  cdp.on('Page.screencastFrame', ({ data, sessionId, metadata }) => {
    const file = join(dir, name, `${shots.length}.jpg`)
    writeFileSync(file, Buffer.from(data, 'base64'))
    shots.push({ at: metadata.timestamp! * 1000, file })
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
  })
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: viewport.width * deviceScaleFactor, maxHeight: viewport.height * deviceScaleFactor })
  return { page, shots }
}

/** Creates a wallet and returns its address. */
export async function createWallet(page: Page, url: string) {
  await page.goto(`${url}/app.html`)
  await pause(2800)
  await page.click('text=Create my wallet')
  await page.waitForSelector('.keys')
  await page.click('.purse')
  const address = await page.getAttribute('.mine span', 'title')
  await page.click('[aria-label=Back]')
  return address!
}

export async function type(page: Page, amount: string) {
  for (const key of amount) {
    await page.click(`.keys button:text-is("${key}")`)
    await pause(220)
  }
}

export const font = readFileSync(new URL('../../node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2', import.meta.url)).toString('base64')

export interface Frame {
  device: Device
  width: number
  height: number
  left: number
  top: number
}
/** Puts the recordings on a 1920 by 1080 stage. The stretch that `skip` names is left out. */
export async function cutFilm(browser: Browser, out: string, scenes: { at: number; html: string }[], frames: Frame[], skip = { from: Number.POSITIVE_INFINITY, length: 0 }) {
  const end = Date.now()
  console.log('Cutting the film')
  const set = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
  const stills: Shot[] = []
  for (const [i, s] of scenes.entries()) {
    await set.setContent(s.html)
    await set.evaluate(() => document.fonts.ready)
    stills.push({ at: s.at, file: join(dir, `scene-${i}.png`) })
    await set.screenshot({ path: stills[i]!.file })
  }
  const inFilm = (at: number) => (at < skip.from ? at : Math.max(skip.from, at - skip.length))
  const start = scenes[0]!.at + 600
  const inputs = [stills, ...frames.map((f) => f.device.shots)].flatMap((shots, n) => {
    const list = shots.flatMap((s, i) => {
      const length = inFilm(shots[i + 1]?.at ?? end) - Math.max(inFilm(s.at), start)
      return length > 0 ? [`file '${s.file}'\nduration ${(length / 1000).toFixed(3)}`] : []
    })
    writeFileSync(join(dir, `${n}.txt`), `${list.join('\n')}\nfile '${shots.at(-1)!.file}'\n`)
    return ['-f', 'concat', '-safe', '0', '-i', join(dir, `${n}.txt`)]
  })
  const graph = [
    '[0]fps=30,format=yuv420p[s0]',
    ...frames.map((f, i) => `[${i + 1}]fps=30,scale=${f.width}:${f.height}:flags=lanczos,setsar=1[f${i}]`),
    ...frames.map((f, i) => `[s${i}][f${i}]overlay=${f.left}:${f.top}[s${i + 1}]`),
    `[s${frames.length}]format=yuv420p`,
  ].join(';')
  execFileSync('ffmpeg', ['-v', 'error', '-y', ...inputs, '-filter_complex', graph, '-t', ((inFilm(end) - start) / 1000).toFixed(2), '-c:v', 'libx264', '-crf', '20', '-preset', 'veryfast', '-movflags', '+faststart', out], { stdio: 'inherit' })
  console.log(`Saved ${out}`)
}
