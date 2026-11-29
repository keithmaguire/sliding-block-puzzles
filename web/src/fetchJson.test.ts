import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchJson } from './fetchJson'

afterEach(() => vi.unstubAllGlobals())

describe('fetchJson (outside a controlling service worker)', () => {
  it('reads the online response without touching CacheStorage', async () => {
    const response = new Response('{"ok":true}')
    const open = vi.fn(() => { throw new Error('CacheStorage must not be used') })
    vi.stubGlobal('caches', { open })
    const network = vi.fn(async () => response)
    vi.stubGlobal('fetch', network)
    expect(await fetchJson('/puzzles/index.json')).toEqual({ ok: true })
    expect(network).toHaveBeenCalledExactlyOnceWith('/puzzles/index.json')
    expect(open).not.toHaveBeenCalled()
  })

  it('does not hide network failures behind previously fetched data', async () => {
    const error = new TypeError('NetworkError')
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response('{"id":"online"}'))
      .mockRejectedValue(error))
    expect(await fetchJson('/puzzles/a.json')).toEqual({ id: 'online' })
    await expect(fetchJson('/puzzles/a.json')).rejects.toBe(error)
  })

  it('rejects HTTP errors instead of parsing them as resource JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })))
    await expect(fetchJson('/puzzles/index.json')).rejects.toThrow('/puzzles/index.json: 503')
  })

  it('preserves JSON parse failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not JSON')))
    await expect(fetchJson('/puzzles/index.json')).rejects.toBeInstanceOf(SyntaxError)
  })
})
