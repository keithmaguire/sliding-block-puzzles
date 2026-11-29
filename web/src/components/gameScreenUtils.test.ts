import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getLoadedGameState, persistGameState, shouldReloadGameState } from './gameScreenUtils'
import { getPuzzleSession, puzzleDefinitionKey, savePuzzleSession, serializeWasmBlocks } from '../puzzleSession'
import type { PlayablePuzzle } from '../puzzleTypes'
import type { PuzzleApi, WasmOk, WasmRestoreBlocks } from '../wasm'
import { makeStorage } from '../testStorage'
import { PUZZLE_SESSIONS_KEY } from '../localMemory'

const puzzle: PlayablePuzzle = {
  id: 'session-regression', title: 'Original', board: { width: 4, height: 3 },
  blocks: ['A', 'B'].map((id, i) => ({ id, movable: true, cells: [[i, 0]], appearance: { type: 'plain', color: 'red' } })),
  win_condition: { type: 'description_only' },
  setup_options: { allow_shuffle: true, removable_blocks: ['B'] },
}
const setup: PlayablePuzzle = { ...puzzle, blocks: [{ ...puzzle.blocks[0], cells: [[2, 1]] }] }

// Stateful API boundary double: distinguishes engine baseline from restored positions.
function engine() {
  let baseline: WasmOk
  let current: WasmOk
  const api: PuzzleApi = {
    loadPuzzle: vi.fn((json: string) => {
      const p = JSON.parse(json) as PlayablePuzzle
      baseline = { ok: true, blocks: Object.fromEntries(p.blocks.map(b => [b.id, { cells: b.cells.map(([col, row]) => ({ col, row })) }])), moveCount: 0, won: false }
      current = structuredClone(baseline)
      return current
    }),
    restoreState: vi.fn((blocks: WasmRestoreBlocks, moveCount: number) => (current = { ok: true, blocks: Object.fromEntries(Object.entries(blocks).map(([id, cells]) => [id, { cells }])), moveCount, won: false })),
    reset: () => (current = structuredClone(baseline)),
    getState: () => current,
    undo: () => current,
    tryMove: () => current,
  }
  return api
}

function save() {
  savePuzzleSession(puzzle.id, {
    definitionKey: puzzleDefinitionKey(puzzle), puzzle: setup,
    blocks: { A: [[3, 1]] }, moveCount: 7, shuffleAvailable: false,
  })
}

beforeEach(() => vi.stubGlobal('localStorage', makeStorage()))

describe('production session load and persistence path', () => {
  it('resumes current positions but resets to selected shuffled/removed baseline across repeated resumes', () => {
    save()
    for (let i = 0; i < 2; i++) {
      const api = engine()
      const game = getLoadedGameState(api, puzzle)
      expect(game.playPuzzle).toEqual(setup)
      expect(game.restored?.moveCount).toBe(7)
      expect(serializeWasmBlocks(game.restored!.blocks)).toEqual({ A: [[3, 1]] })
      expect(game.shuffleAvailable).toBe(false)
      persistGameState(puzzle, game, 'persistent')
      expect(getPuzzleSession(puzzle.id)?.puzzle).toEqual(setup)
      const reset = api.reset()
      expect(reset.ok && serializeWasmBlocks(reset.blocks)).toEqual({ A: [[2, 1]] })
      expect(reset.ok && reset.moveCount).toBe(0)
    }
  })

  it.each([
    { ...puzzle, title: 'Edited' },
    { ...puzzle, board: { width: 5, height: 3 } },
    { ...puzzle, blocks: [{ ...puzzle.blocks[0], movement: 'vertical' as const }, puzzle.blocks[1]] },
    { ...puzzle, win_condition: { type: 'any_of' as const, conditions: [] } },
    { ...puzzle, setup_options: {} },
  ])('rejects changed definitions with the same ID: %j', changed => {
    save()
    const api = engine()
    const game = getLoadedGameState(api, changed)
    expect(game.playPuzzle).toEqual(changed)
    expect(game.restored?.moveCount).toBe(0)
    expect(api.restoreState).not.toHaveBeenCalled()
    expect(shouldReloadGameState({ api, puzzleId: puzzle.id, definitionKey: puzzleDefinitionKey(puzzle), sessionMode: 'persistent' }, api, changed.id, puzzleDefinitionKey(changed), 'persistent')).toBe(true)
  })

  it('persists selected setup before any moves and retains it across resume', () => {
    const api = engine()
    const game = getLoadedGameState(api, puzzle)
    const selected = api.loadPuzzle(JSON.stringify(setup))
    expect(selected.ok).toBe(true)
    const selectedGame = { ...game, playPuzzle: setup, restored: selected.ok ? selected : null, shuffleAvailable: false }
    persistGameState(puzzle, selectedGame, 'persistent')
    const resumed = getLoadedGameState(engine(), puzzle)
    expect(resumed.playPuzzle).toEqual(setup)
    expect(resumed.restored?.moveCount).toBe(0)
    expect(resumed.shuffleAvailable).toBe(false)
    persistGameState(puzzle, resumed, 'persistent')
    expect(getPuzzleSession(puzzle.id)?.puzzle).toEqual(setup)
  })

  it('definition identity ignores object-key insertion ordering', () => {
    const reordered = Object.fromEntries(Object.entries(puzzle).reverse()) as unknown as PlayablePuzzle
    expect(puzzleDefinitionKey(reordered)).toBe(puzzleDefinitionKey(puzzle))
  })

  it('safely ignores legacy snapshots without definition identity', () => {
    localStorage.setItem(PUZZLE_SESSIONS_KEY, JSON.stringify({ [puzzle.id]: { puzzle: setup, blocks: { A: [[3, 1]] }, moveCount: 7 } }))
    const api = engine()
    expect(getLoadedGameState(api, puzzle).playPuzzle).toEqual(puzzle)
    expect(api.restoreState).not.toHaveBeenCalled()
  })

  it('Try It bypasses saved state and cannot write or clear a normal session even on win', () => {
    save()
    const before = localStorage.getItem(PUZZLE_SESSIONS_KEY)
    const api = engine()
    const preview = getLoadedGameState(api, { ...puzzle, title: 'Draft' }, 'preview')
    expect(preview.playPuzzle.title).toBe('Draft')
    expect(preview.restored?.moveCount).toBe(0)
    expect(api.restoreState).not.toHaveBeenCalled()
    persistGameState(puzzle, preview, 'preview')
    persistGameState(puzzle, { ...preview, restored: { ...preview.restored!, won: true } }, 'preview')
    expect(localStorage.getItem(PUZZLE_SESSIONS_KEY)).toBe(before)
    expect(getLoadedGameState(engine(), puzzle).restored?.moveCount).toBe(7)
  })

  it('manual completion clears the session even when the engine has not detected a win', () => {
    save()
    const game = getLoadedGameState(engine(), puzzle)
    expect(game.restored?.won).toBe(false)
    persistGameState(puzzle, { ...game, won: true }, 'persistent')
    expect(getPuzzleSession(puzzle.id)).toBeNull()
    const reopened = getLoadedGameState(engine(), puzzle)
    expect(reopened.playPuzzle).toEqual(puzzle)
    expect(reopened.restored?.moveCount).toBe(0)
  })

  it('does not persist an old render under a new definition or session mode', () => {
    save()
    const oldGame = getLoadedGameState(engine(), puzzle)
    const before = localStorage.getItem(PUZZLE_SESSIONS_KEY)
    persistGameState({ ...puzzle, title: 'Changed' }, oldGame, 'persistent')
    persistGameState(puzzle, oldGame, 'preview')
    expect(localStorage.getItem(PUZZLE_SESSIONS_KEY)).toBe(before)
  })

  it('reloads the definition after a failed restore rather than retaining a partially restored engine', () => {
    save()
    const api = engine()
    api.restoreState = vi.fn(() => ({ ok: false as const, error: 'bad snapshot' }))
    const game = getLoadedGameState(api, puzzle)
    expect(api.loadPuzzle).toHaveBeenCalledTimes(2)
    expect(game.playPuzzle).toEqual(puzzle)
    expect(game.restored?.moveCount).toBe(0)
    expect(game.shuffleAvailable).toBe(true)
    expect(getPuzzleSession(puzzle.id)).toBeNull()
  })

  it('does not reload equivalent definitions but reloads mode and ID changes', () => {
    const api = engine()
    const key = { api, puzzleId: puzzle.id, definitionKey: puzzleDefinitionKey(puzzle), sessionMode: 'persistent' as const }
    expect(shouldReloadGameState(key, api, puzzle.id, puzzleDefinitionKey(structuredClone(puzzle)), 'persistent')).toBe(false)
    expect(shouldReloadGameState(key, api, puzzle.id, key.definitionKey, 'preview')).toBe(true)
    expect(shouldReloadGameState(key, api, 'other', key.definitionKey, 'persistent')).toBe(true)
  })
})
