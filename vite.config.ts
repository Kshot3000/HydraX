import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { type Plugin, defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

// The website is index.html, the app is app.html, and what stores use is retail.html.
// Set VITE_SITE_URL to the public address to add the tags that chat apps and social sites use for link previews.
// `--mode practice` builds the app as one self-contained page with a simulated head and play money.
// `--mode site` builds the website as one self-contained page. Set VITE_APP_URL and VITE_PRACTICE_URL to say where its buttons lead.
export default defineConfig(({ mode }) => {
  const practice = mode === 'practice'
  const single = practice || mode === 'site'
  process.env.VITE_APP_URL ??= 'app.html'
  process.env.VITE_PRACTICE_URL ??= 'app.html?practice'
  process.env.VITE_RETAIL_URL ??= mode === 'site' ? 'https://hydrax.kshot.tech/retail.html?practice' : 'retail.html?practice'
  // The film is too large to go inside a single page.
  process.env.VITE_FILM_URL ??= `${mode === 'site' ? 'https://hydrax.kshot.tech' : '.'}/stores`
  return {
    base: './',
    plugins: [react(), linkPreview(), single ? viteSingleFile() : installable()],
    define: { __PRACTICE__: JSON.stringify(practice) },
    build: {
      outDir: single ? `dist-${mode}` : 'dist',
      rollupOptions: { input: practice ? 'app.html' : single ? 'index.html' : ['index.html', 'app.html', 'retail.html'] },
    },
    server: { proxy: { '/api': 'http://127.0.0.1:8787' } },
  }
})

/** What a phone needs to put the app on its home screen and open it without a connection. */
function installable(): Plugin {
  const start = process.env.VITE_APP_URL!.startsWith('app.html') ? process.env.VITE_APP_URL : 'app.html'
  const icon = (size: number, purpose: string) => ({ src: `icon-${purpose}-${size}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose })
  const manifest = {
    id: 'app.html', name: 'HydraX', short_name: 'HydraX', description: 'Pay and get paid in USDCx on Cardano.',
    start_url: start, scope: './', display: 'standalone', orientation: 'portrait', background_color: '#0b0c0f', theme_color: '#0b0c0f',
    icons: [icon(192, 'any'), icon(512, 'any'), icon(512, 'maskable')],
  }
  return {
    name: 'installable',
    enforce: 'post',
    transformIndexHtml: (_, { path }) =>
      path === '/app.html'
        ? [
            { tag: 'link', attrs: { rel: 'manifest', href: './app.webmanifest' } },
            { tag: 'link', attrs: { rel: 'apple-touch-icon', href: './icon-maskable-180.png' } },
          ]
        : [],
    generateBundle(_, bundle) {
      const html = bundle['app.html']
      if (html?.type !== 'asset') throw new Error('The build made no app.html')
      const page = String(html.source)
      const files = ['app.html', ...new Set([...page.matchAll(/assets\/[\w.-]+/g)].map(([f]) => f)), ...Object.keys(bundle).filter((f) => /geist-latin-wght-normal/.test(f))]
      const version = `hydrax-${createHash('sha256').update(page).digest('hex').slice(0, 12)}`
      const worker = readFileSync(new URL('src/app/sw.js', import.meta.url), 'utf8').replace("'__VERSION__'", JSON.stringify(version)).replace("['__FILES__']", JSON.stringify(files))
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: worker })
      this.emitFile({ type: 'asset', fileName: 'app.webmanifest', source: JSON.stringify(manifest) })
    },
  }
}

/** What chats and social networks show for a link. They need full addresses, so there is no card without one. */
function linkPreview(): Plugin {
  const site = process.env.VITE_SITE_URL?.replace(/\/?$/, '/')
  const text: Record<string, string> = {
    '/index.html': 'Send dollars as easily as a text, with USDCx on Cardano.',
    '/app.html': 'Pay, split bills and get paid in USDCx on Cardano, with no payment fee.',
    '/retail.html': 'Registers, head office and an API for a chain of stores that takes USDCx on Cardano.',
  }
  const card = (path: string) => ({
    'og:type': 'website',
    'og:site_name': 'HydraX',
    // Payment links and practice mode have an address of their own, so only the website names one.
    ...(path === '/index.html' && { 'og:url': site }),
    'og:title': 'HydraX',
    'og:description': text[path],
    'og:image': `${site}share.jpg`,
    'og:image:width': '1200',
    'og:image:height': '630',
    'og:image:alt': 'The HydraX app on a phone, ready to pay 12.50 USDCx',
    'twitter:card': 'summary_large_image',
  })
  return {
    name: 'link-preview',
    transformIndexHtml: (_, { path }) => (site && text[path] ? Object.entries(card(path)).map(([property, content]) => ({ tag: 'meta', attrs: { [property.startsWith('og:') ? 'property' : 'name']: property, content } })) : []),
  }
}
