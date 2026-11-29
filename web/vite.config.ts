import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { precacheOptions, retiredCacheCleanupPlugin } from './pwaCaching'

// https://vite.dev/config/
export default defineConfig(({ command }) => ({
  base: command === 'build' ? './' : '/',
  test: {
    environment: 'node',
  },
  plugins: [
    react(),
    retiredCacheCleanupPlugin(),
    VitePWA({
      registerType: 'autoUpdate',
      // Glob the final output once, including public WASM/runtime/puzzles and fonts.
      includeManifestIcons: false,
      manifest: {
        name: 'Sliding Puzzle',
        short_name: 'Sliding Puzzle',
        description: 'A collection of sliding block puzzles.',
        theme_color: '#1a1a2e',
        background_color: '#1a1a2e',
        display: 'standalone',
        start_url: './',
        scope: './',
        icons: [
          {
            src: 'icon-192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: 'icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: precacheOptions,
    }),
  ],
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  assetsInclude: ['**/*.wasm'],
}))
