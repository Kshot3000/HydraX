import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

// `--mode practice` builds one self-contained page with a simulated head and play money.
export default defineConfig(({ mode }) => {
  const practice = mode === 'practice'
  return {
    plugins: [react(), ...(practice ? [viteSingleFile()] : [])],
    define: { __PRACTICE__: JSON.stringify(practice) },
    build: { outDir: practice ? 'dist-practice' : 'dist' },
    server: { proxy: { '/api': 'http://127.0.0.1:8787' } },
  }
})
