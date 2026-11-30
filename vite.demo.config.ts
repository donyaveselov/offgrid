// The web preview (npm run build:demo): the renderer with an in-memory bridge, no Electron. Relative URLs, so the
// folder works under any path, such as a page that shows it in an iframe.
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: 'src/renderer/demo',
  base: './',
  plugins: [react()],
  resolve: { alias: { '@shared': resolve('src/shared') } },
  build: {
    outDir: resolve('dist/demo'),
    emptyOutDir: true,
    assetsInlineLimit: 0,
    // Browsers with light-dark(): older targets get it lowered to a media query, and the theme setting stops working.
    target: ['chrome123', 'edge123', 'firefox120', 'safari17.5'],
    // One chunk, as in the app: most of it is the Markdown and code highlighting.
    chunkSizeWarningLimit: 600
  }
})
