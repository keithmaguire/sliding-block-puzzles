import type { Plugin } from 'vite'

// One owner: Workbox revisions every bundled resource. No runtime cache layer.
export const precacheOptions = {
  globPatterns: ['**/*.{js,css,html,ico,png,svg,webmanifest,woff,woff2,wasm,json}'],
  maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
  importScripts: ['retired-cache-cleanup.js'],
}

export const retiredCacheNames = [
  'sliding-puzzle-resource-cache-v2',
  'puzzle-index-cache-v2',
  'wasm-cache',
  'puzzle-cache-v2',
] as const

// Imported by the generated worker, not the page. Exact names deliberately avoid
// deleting other applications' caches on a shared origin.
export const retiredCacheCleanupSource = `self.addEventListener('activate', event => {
  event.waitUntil(Promise.all(${JSON.stringify(retiredCacheNames)}.map(name => caches.delete(name))));
});\n`

export function retiredCacheCleanupPlugin(): Plugin {
  return {
    name: 'retired-cache-cleanup',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'retired-cache-cleanup.js',
        source: retiredCacheCleanupSource,
      })
    },
  }
}
