import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { shouldKeepCreatorMounted } from './appViewState'
import App from './App'

const wiring = vi.hoisted(() => ({ states: [] as unknown[], game: vi.fn() }))
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>()
  return { ...actual, useState: (initial: unknown) => [wiring.states.length ? wiring.states.shift() : initial, vi.fn()] }
})
vi.mock('./wasm', () => ({ useWasm: () => ({ status: 'ready', api: {} }) }))
vi.mock('./components/GameScreen', () => ({ GameScreen: (props: unknown) => { wiring.game(props); return null } }))
vi.mock('./components/PuzzleCreator', () => ({ PuzzleCreator: () => null }))
vi.mock('./components/DocSelector', () => ({ DocSelector: () => null }))

// Render the actual App routing boundary, with only child views/engine replaced.
describe('App game session wiring', () => {
  it.each([
    ['game', 'browser', true, 'persistent'],
    ['game', 'creator', true, 'preview'],
    ['doc-selector', 'creator', false, 'preview'],
    ['doc-selector', 'browser', false, 'persistent'],
  ])('passes activity and session isolation for %s returning to %s', (view, returnView, active, sessionMode) => {
    wiring.game.mockClear()
    wiring.states = [view, { id: 'same-id' }, returnView, undefined, 0, true, 'game']
    renderToStaticMarkup(createElement(App))
    expect(wiring.game).toHaveBeenCalledWith(expect.objectContaining({ active, sessionMode }))
  })
})

describe('shouldKeepCreatorMounted', () => {
  it('keeps the creator mounted while the creator view is active', () => {
    expect(shouldKeepCreatorMounted('creator', true)).toBe(true)
  })

  it('keeps the creator mounted during game when an authoring session exists', () => {
    expect(shouldKeepCreatorMounted('game', true)).toBe(true)
  })

  it('keeps the creator mounted in the browser while the draft persists', () => {
    expect(shouldKeepCreatorMounted('browser', true)).toBe(true)
  })

  it('keeps the creator mounted during docs while an authoring session exists', () => {
    expect(shouldKeepCreatorMounted('doc-selector', true)).toBe(true)
    expect(shouldKeepCreatorMounted('how-to-play', true)).toBe(true)
  })

  it('does not keep the creator mounted before any authoring session starts', () => {
    expect(shouldKeepCreatorMounted('browser', false)).toBe(false)
    expect(shouldKeepCreatorMounted('puzzle-format', false)).toBe(false)
  })
})
