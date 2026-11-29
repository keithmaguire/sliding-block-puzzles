import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { getManifest } from 'workbox-build'
import { precacheOptions, retiredCacheCleanupSource, retiredCacheNames } from './pwaCaching'

describe('single Workbox precache policy', () => {
  it('revisions all bundled resources and changes WASM/index revisions on deployment', async () => {
    const root = await mkdtemp(join(tmpdir(), 'puzzle-precache-'))
    const files = ['index.html', 'assets/app.js', 'assets/app.css', 'assets/font.woff2',
      'sliding-puzzle.wasm', 'wasm_exec.js', 'puzzles/index.json', 'puzzles/a.json',
      'icon.svg', 'icon-192.png', 'manifest.webmanifest']
    try {
      for (const file of files) {
        await mkdir(dirname(join(root, file)), { recursive: true })
        await writeFile(join(root, file), `first:${file}`)
      }
      const options = { globDirectory: root, globPatterns: precacheOptions.globPatterns,
        maximumFileSizeToCacheInBytes: precacheOptions.maximumFileSizeToCacheInBytes }
      const first = await getManifest(options)
      expect(first.warnings).toEqual([])
      expect(first.manifestEntries.map(e => e.url).sort()).toEqual([...files].sort())
      expect(first.manifestEntries.every(e => typeof e.revision === 'string' && e.revision.length > 0)).toBe(true)
      expect((await getManifest(options)).manifestEntries).toEqual(first.manifestEntries)
      for (const file of ['sliding-puzzle.wasm', 'puzzles/index.json']) {
        await writeFile(join(root, file), `second:${file}`)
      }
      const second = await getManifest(options)
      for (const entry of first.manifestEntries) {
        const revision = second.manifestEntries.find(e => e.url === entry.url)?.revision
        if (['sliding-puzzle.wasm', 'puzzles/index.json'].includes(entry.url)) {
          expect(revision).not.toBe(entry.revision)
        } else {
          expect(revision).toBe(entry.revision)
        }
      }
      expect(precacheOptions).not.toHaveProperty('runtimeCaching')
      expect(precacheOptions.importScripts).toEqual(['retired-cache-cleanup.js'])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('activation waits for deletion of only exact retired application cache names', async () => {
    const unrelated = ['other-app', 'wasm-cache-other', 'puzzle-cache-v3', 'workbox-precache-v2-app']
    const names = new Set<string>([...retiredCacheNames, ...unrelated])
    let activate: (event: { waitUntil: (p: Promise<unknown>) => void }) => void = () => {
      throw new Error('activate handler not registered')
    }
    const remove = vi.fn(async (name: string) => names.delete(name))
    runInNewContext(retiredCacheCleanupSource, {
      self: { addEventListener: (type: string, handler: typeof activate) => {
        expect(type).toBe('activate')
        activate = handler
      } },
      caches: { delete: remove },
    })
    expect(remove).not.toHaveBeenCalled()
    let pending: Promise<unknown> | undefined
    activate({ waitUntil: promise => { pending = promise } })
    expect(pending).toBeDefined()
    await pending
    expect([...names]).toEqual(unrelated)
    expect(remove.mock.calls.map(([name]) => name)).toEqual([...retiredCacheNames])
    // Upgrades are idempotent when retired caches are already absent.
    activate({ waitUntil: promise => { pending = promise } })
    await pending
    expect([...names]).toEqual(unrelated)
  })
})
