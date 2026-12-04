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
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/[^/]+\/v1\/tracks\/[^/]+\/stream(?:\?.*)?$/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'nishu-offline-audio-v1',
                cacheableResponse: { statuses: [200] },
                expiration: { maxEntries: 120, maxAgeSeconds: 60 * 60 * 24 * 30 },
                rangeRequests: true,
              },
            },
            {
              urlPattern: /^https:\/\/[^/]*storage\.jamendo\.com\/.*$/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'nishu-offline-audio-v1',
                cacheableResponse: { statuses: [200] },
                expiration: { maxEntries: 120, maxAgeSeconds: 60 * 60 * 24 * 30 },
                rangeRequests: true,
              },
            },
            {
              urlPattern: /^https:\/\/archive\.org\/download\/.+\.(?:mp3|flac|wav|m4a)(?:\?.*)?$/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'nishu-offline-audio-v1',
                cacheableResponse: { statuses: [200] },
                expiration: { maxEntries: 120, maxAgeSeconds: 60 * 60 * 24 * 30 },
                rangeRequests: true,
              },
            },
          ],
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
