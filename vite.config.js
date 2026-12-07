import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

const pwaManifest = JSON.parse(readFileSync('manifest.webmanifest', 'utf8'))

export default defineConfig(({ mode }) => {
  const base = mode === 'capacitor' ? './' : '/nishuplayer/'

  return {
    base,
    plugins: [
      react({
        jsxImportSource: 'react',
      }),
      VitePWA({
        registerType: 'autoUpdate',
        manifest: {
          ...pwaManifest,
          id: base,
          start_url: base,
          scope: base,
        },
        includeAssets: false,
        workbox: {
          navigateFallback: 'index.html',
          cleanupOutdatedCaches: true,
        },
      }),
    ],
    server: {
      port: 5173,
      strictPort: false,
    },
    build: {
      outDir: 'dist',
      sourcemap: false,
    },
  }
})
