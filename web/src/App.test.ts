// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement as h, StrictMode } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { shouldKeepCreatorMounted } from './appViewState'
import App from './App'

const wiring = vi.hoisted(() => ({ game: vi.fn() }))
const puzzle = { id: 'same-id' }
vi.mock('./wasm', () => ({ useWasm: () => ({ status: 'ready', api: {} }) }))
vi.mock('./components/GameScreen', () => ({
  GameScreen: (props: { onDocs: () => void; onBack: () => void }) => {
    wiring.game(props)
    return h('div', null,
      h('button', { onClick: props.onDocs }, 'Game docs'),
      h('button', { onClick: props.onBack }, 'Game back'))
  },
}))
vi.mock('./components/PuzzleBrowser', () => ({
  PuzzleBrowser: (props: { onSelect: (p: unknown) => void; onDocs: () => void }) => h('div', null,
    h('button', { onClick: () => props.onSelect(puzzle) }, 'Select puzzle'),
    h('button', { onClick: props.onDocs }, 'Open docs')),
}))
vi.mock('./components/PuzzleCreator', () => ({
  PuzzleCreator: (props: { onTryIt: (p: unknown) => void }) =>
    h('button', { onClick: () => props.onTryIt(puzzle) }, 'Try It'),
}))
vi.mock('./components/DocSelector', () => ({
  DocSelector: (props: { onAdmin?: () => void; onBack: () => void }) => h('div', null,
    h('button', { onClick: props.onAdmin }, 'Admin'),
    h('button', { onClick: props.onBack }, 'Docs back')),
}))
vi.mock('./components/AdminPage', () => ({
  AdminPage: (props: { onCreate: () => void }) =>
    h('button', { onClick: props.onCreate }, 'Create new puzzle'),
}))

afterEach(() => { cleanup(); wiring.game.mockClear() })
function click(name: string) { fireEvent.click(screen.getByRole('button', { name })) }

// Mount actual React and App state; only the engine and child-view boundaries are
// replaced. Navigate through public callbacks instead of prescribing hook order.
describe('App game session wiring', () => {
  it.each(['persistent', 'preview'] as const)('retains %s session isolation when opening and returning from docs', sessionMode => {
    render(h(StrictMode, null, h(App)))
    click('Play')
    if (sessionMode === 'preview') {
      click('Open docs'); click('Admin'); click('Create new puzzle'); click('Try It')
    } else click('Select puzzle')
    expect(wiring.game.mock.lastCall?.[0]).toEqual(expect.objectContaining({ active: true, sessionMode }))
    click('Game docs')
    expect(wiring.game.mock.lastCall?.[0]).toEqual(expect.objectContaining({ active: false, sessionMode }))
    expect(screen.queryByRole('button', { name: 'Game back' })).toBeNull()
    click('Docs back')
    expect(wiring.game.mock.lastCall?.[0]).toEqual(expect.objectContaining({ active: true, sessionMode }))
    click('Game back')
    expect(screen.getByRole('button', { name: sessionMode === 'preview' ? 'Try It' : 'Select puzzle' })).toBeDefined()
  })
})

describe('shouldKeepCreatorMounted', () => {
  it.each(['creator', 'game', 'browser', 'doc-selector', 'how-to-play'] as const)('keeps an existing authoring session mounted during %s', view => {
    expect(shouldKeepCreatorMounted(view, true)).toBe(true)
  })

  it.each(['browser', 'puzzle-format'] as const)('does not mount the creator before a session starts in %s', view => {
    expect(shouldKeepCreatorMounted(view, false)).toBe(false)
  })
})
