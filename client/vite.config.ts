import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'

const shared = fileURLToPath(new URL('../shared', import.meta.url))

/**
 * DRACOLoader names decoder files beside it by `new URL(…, import.meta.url)`, so Vite would put hashed copies of all of
 * them in the build. The game sets its own path (`src/render/assets.ts`) and never asks for those.
 */
const DRACO_FILES = /new URL\(\s*'\.\.\/libs\/draco\/[^']+',\s*import\.meta\.url\s*\)\.toString\(\)/g
const noDracoCopies: Plugin = {
  name: 'no-draco-copies',
  apply: 'build',
  // Before Vite looks for assets.
  enforce: 'pre',
  transform: {
    filter: { id: /DRACOLoader\.js/ },
    handler: (code) => ({ code: code.replace(DRACO_FILES, "''"), map: null }),
  },
}

const server = process.env.MALL_SERVER ?? 'ws://127.0.0.1:8787'

export default defineConfig({
  plugins: [noDracoCopies],
  resolve: { alias: { '@shared': shared } },
  // three.js is one ~900 kB module. The budget that matters is counted by `pnpm size`.
  build: { chunkSizeWarningLimit: 1200 },
  server: {
    fs: { allow: ['.', shared] },
    // The game server is reached through the page's own address, so a phone needs only this one port.
    proxy: { '/ws': { target: server, ws: true }, '/ice': { target: server.replace(/^ws/, 'http') }, '/status': { target: server.replace(/^ws/, 'http') } },
  },
})
