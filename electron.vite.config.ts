import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'

const alias = { '@shared': resolve('src/shared') }

/** Production only: the dev server needs inline scripts and a websocket for hot reload. */
const csp: Plugin = {
  name: 'offgrid-csp',
  apply: 'build',
  transformIndexHtml: () => [{
    tag: 'meta',
    injectTo: 'head-prepend',
    attrs: {
      'http-equiv': 'Content-Security-Policy',
      content: "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'"
    }
  }]
}

export default defineConfig({
  main: {
    resolve: { alias },
    build: {
      outDir: 'dist/main',
      rollupOptions: { input: 'src/main/index.ts', external: ['@qvac/sdk', 'electron'], output: { format: 'es' } }
    }
  },
  preload: {
    resolve: { alias },
    build: {
      outDir: 'dist/preload',
      // A sandboxed preload must be CommonJS.
      rollupOptions: {
        input: 'src/preload/index.ts',
        external: ['electron'],
        output: { format: 'cjs', entryFileNames: 'index.cjs' }
      }
    }
  },
  renderer: {
    root: 'src/renderer',
    resolve: { alias },
    plugins: [react(), csp],
    build: { outDir: resolve('dist/renderer'), assetsInlineLimit: 0, rollupOptions: { input: 'src/renderer/index.html' } }
  }
})
