import react from '@vitejs/plugin-react'
import { type Plugin, defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

// The website is index.html and the app is app.html.
// Set VITE_SITE_URL to the public address to add the tags that chat apps and social sites use for link previews.
// `--mode practice` builds the app as one self-contained page with a simulated head and play money.
// `--mode site` builds the website as one self-contained page. Set VITE_APP_URL and VITE_PRACTICE_URL to say where its buttons lead.
export default defineConfig(({ mode }) => {
  const practice = mode === 'practice'
  const single = practice || mode === 'site'
  process.env.VITE_APP_URL ??= 'app.html'
  process.env.VITE_PRACTICE_URL ??= 'app.html?practice'
  return {
    base: './',
    plugins: [react(), linkPreview(), ...(single ? [viteSingleFile()] : [])],
    define: { __PRACTICE__: JSON.stringify(practice) },
    build: {
      outDir: single ? `dist-${mode}` : 'dist',
      rollupOptions: { input: practice ? 'app.html' : single ? 'index.html' : ['index.html', 'app.html'] },
    },
    server: { proxy: { '/api': 'http://127.0.0.1:8787' } },
  }
})

function linkPreview(): Plugin {
  const site = process.env.VITE_SITE_URL?.replace(/\/?$/, '/')
  const tags = { 'og:type': 'website', 'og:url': site, 'og:title': 'HydraX', 'og:description': 'Send dollars as easily as a text, with USDCx on Cardano.', 'og:image': `${site}social.jpg`, 'twitter:card': 'summary_large_image' }
  return {
    name: 'link-preview',
    transformIndexHtml: (_, { path }) => (site && path === '/index.html' ? Object.entries(tags).map(([property, content]) => ({ tag: 'meta', attrs: { [property.startsWith('og:') ? 'property' : 'name']: property, content } })) : []),
  }
}
