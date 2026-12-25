import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

// The website is index.html and the app is app.html.
// `--mode practice` builds the app as one self-contained page with a simulated head and play money.
// `--mode site` builds the website as one self-contained page. Set VITE_APP_URL and VITE_PRACTICE_URL to say where its buttons lead.
export default defineConfig(({ mode }) => {
  const practice = mode === 'practice'
  const single = practice || mode === 'site'
  process.env.VITE_APP_URL ??= 'app.html'
  process.env.VITE_PRACTICE_URL ??= 'app.html?practice'
  return {
    base: './',
    plugins: [react(), ...(single ? [viteSingleFile()] : [])],
    define: { __PRACTICE__: JSON.stringify(practice) },
    build: {
      outDir: single ? `dist-${mode}` : 'dist',
      chunkSizeWarningLimit: 800, // three.js, which loads after the page
      rollupOptions: { input: practice ? 'app.html' : single ? 'index.html' : ['index.html', 'app.html'] },
    },
    server: { proxy: { '/api': 'http://127.0.0.1:8787' } },
  }
})
