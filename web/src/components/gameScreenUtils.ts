import type { PuzzleApi, WasmOk } from '../wasm'
import type { PlayablePuzzle } from '../puzzleTypes'
import { getSupportedSetupOptions } from '../puzzleTypes'
import { clearPuzzleSession, getPuzzleSession, puzzleDefinitionKey, savePuzzleSession, serializeWasmBlocks, sessionBlocksToWasm, shouldPersistPuzzleSession } from '../puzzleSession'
import { getInitialShuffleAvailability } from './gameSetupState'
import { appendDebugLog } from '../debugLog'

export type SessionMode = 'persistent' | 'preview'

export interface GameLoadKey {
  api: PuzzleApi
  puzzleId: string
  definitionKey?: string
  sessionMode?: SessionMode
}

export function shouldReloadGameState(lastLoaded: GameLoadKey | null, api: PuzzleApi, puzzleId: string, definitionKey?: string, sessionMode?: SessionMode): boolean {
  return lastLoaded?.api !== api || lastLoaded?.puzzleId !== puzzleId ||
    lastLoaded?.definitionKey !== definitionKey || lastLoaded?.sessionMode !== sessionMode
}

export interface LoadedGameState {
  definitionKey: string
  sessionMode: SessionMode
  playPuzzle: PlayablePuzzle
  restored: WasmOk | null
  loadError: string | null
  removableIds: Set<string>
  shuffleAvailable: boolean
  won: boolean
}

/** Persist only a matching normal game; preview and transitional renders must be storage-neutral. */
export function persistGameState(puzzle: PlayablePuzzle, game: LoadedGameState, sessionMode: SessionMode): void {
  const state = game.restored
  if (!state || game.loadError || sessionMode !== 'persistent' || game.sessionMode !== sessionMode ||
      game.definitionKey !== puzzleDefinitionKey(puzzle)) return
  if (game.won || state.won || !shouldPersistPuzzleSession(puzzle, game.playPuzzle, state.moveCount, game.shuffleAvailable)) {
    clearPuzzleSession(puzzle.id)
    return
  }
  savePuzzleSession(puzzle.id, {
    definitionKey: game.definitionKey,
    puzzle: game.playPuzzle,
    blocks: serializeWasmBlocks(state.blocks),
    moveCount: state.moveCount,
    shuffleAvailable: game.shuffleAvailable,
  })
  appendDebugLog('game.saveSession', { puzzleId: puzzle.id, moveCount: state.moveCount, blockIds: Object.keys(state.blocks) })
}

/** Shared production load path: load the selected baseline before restoring current positions. */
export function getLoadedGameState(api: PuzzleApi, puzzle: PlayablePuzzle, sessionMode: SessionMode = 'persistent'): LoadedGameState {
  let session = sessionMode === 'persistent' ? getPuzzleSession(puzzle.id, puzzle) : null
  let playPuzzle = session?.puzzle ?? puzzle
  let loaded = api.loadPuzzle(JSON.stringify(playPuzzle))
  appendDebugLog('game.loadPuzzle', { puzzleId: puzzle.id, fromSession: Boolean(session), ok: loaded.ok })
  if (session) {
    const restored = loaded.ok ? api.restoreState(sessionBlocksToWasm(session.blocks), session.moveCount) : loaded
    if (restored.ok) {
      appendDebugLog('game.restoreState', { puzzleId: puzzle.id, ok: true, moveCount: session.moveCount, blockIds: Object.keys(session.blocks) })
      loaded = restored
    } else {
      // A rejected setup/restore may have mutated the engine. Reload the authoritative definition.
      appendDebugLog('game.restoreState.failed', { puzzleId: puzzle.id, error: restored.error })
      clearPuzzleSession(puzzle.id)
      session = null
      playPuzzle = puzzle
      loaded = api.loadPuzzle(JSON.stringify(puzzle))
    }
  }
  const startingWonNeedsPlay = !session && loaded.ok && loaded.won && loaded.moveCount === 0 &&
    getSupportedSetupOptions(playPuzzle)?.allow_shuffle === true
  return {
    definitionKey: puzzleDefinitionKey(puzzle),
    sessionMode,
    playPuzzle,
    restored: loaded.ok ? loaded : null,
    loadError: loaded.ok ? null : loaded.error,
    removableIds: new Set(getSupportedSetupOptions(playPuzzle)?.removable_blocks ?? []),
    shuffleAvailable: getInitialShuffleAvailability(puzzle, session?.shuffleAvailable),
    won: loaded.ok && !startingWonNeedsPlay ? loaded.won : false,
  }
}
