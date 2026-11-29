import type { PlayablePuzzle, PuzzleJSON } from '../puzzleTypes'
import {
  defaultVisualState,
  puzzleJSONToVisualState,
  visualStateToPuzzleJSON,
  type VisualState,
} from './puzzleEditorState'

export function makeInitialVisualState(initialPuzzle?: PlayablePuzzle): VisualState {
  if (initialPuzzle) {
    return { ...defaultVisualState(), ...puzzleJSONToVisualState(initialPuzzle) }
  }
  return defaultVisualState()
}

export function snapshotAuthoringState(state: VisualState): string {
  return JSON.stringify({
    puzzle: visualStateToPuzzleJSON(state),
    metadata: {
      title: state.title,
      source: state.source,
      difficulty: state.difficulty,
    },
  })
}

export interface AuthoringState {
  visualState: VisualState
  undoHistory: VisualState[]
  cleanSnapshot: string
}

export type AuthoringAction =
  | { type: 'edit'; visualState: VisualState }
  | { type: 'undo' }
  | { type: 'import'; state: AuthoringState }
  | { type: 'clear' }

export function initializeAuthoringState(puzzle?: PlayablePuzzle): AuthoringState {
  const visualState = makeInitialVisualState(puzzle)
  return { visualState, undoHistory: [], cleanSnapshot: snapshotAuthoringState(visualState) }
}

// Every transition is pure: React can replay it without duplicating history or
// scheduling another state update. Import validation and conversion happen before dispatch.
export function authoringReducer(state: AuthoringState, action: AuthoringAction): AuthoringState {
  switch (action.type) {
    case 'edit':
      return { ...state, visualState: action.visualState, undoHistory: pushUndoHistory(state.undoHistory, state.visualState) }
    case 'undo': {
      const { restored, nextHistory } = popUndoHistory(state.undoHistory)
      return restored ? { ...state, visualState: restored, undoHistory: nextHistory } : state
    }
    case 'import':
      return action.state
    case 'clear':
      return initializeAuthoringState()
  }
}

export function canTryPuzzle(puzzle: PuzzleJSON): boolean {
  return puzzle.blocks.length > 0
}

export function pushUndoHistory(history: VisualState[], previous: VisualState): VisualState[] {
  return [...history, previous].slice(-3)
}

export function popUndoHistory(history: VisualState[]): { nextHistory: VisualState[]; restored: VisualState | null } {
  const restored = history[history.length - 1] ?? null
  return {
    nextHistory: restored ? history.slice(0, -1) : history,
    restored,
  }
}

// Association lifetime follows editor operations, not equality with an old import
// snapshot: erasing and repainting the same cells must not revive old selectors.
// Return new maps so undo's previous state retains its original associations.
export function reconcileAuthoringAssociations(previous: VisualState, next: VisualState): VisualState {
  const liveBlocks = new Set(next.blocks
    .filter((block) => next.startGrid.some((row) => row.includes(block.id)))
    .map((block) => block.id))
  const lostBlocks = new Set(previous.blocks
    .filter((block) => !liveBlocks.has(block.id))
    .map((block) => block.id))
  const liveTargets = new Set(next.winGrid.flat().filter((cell) => cell !== '' && cell !== '?'))
  const targetMatches = Object.fromEntries(Object.entries(next.targetMatches ?? {})
    .filter(([id]) => !lostBlocks.has(id) && liveTargets.has(id)))
  const importedBlockSnapshots = Object.fromEntries(Object.entries(next.importedBlockSnapshots ?? {})
    .filter(([id]) => !lostBlocks.has(id)))
  let importedWin = next.importedWin
  if (importedWin) {
    const lostAssociation = Object.values(importedWin.targetBlockIds).some((id) => lostBlocks.has(id))
    if (previous.winType !== next.winType ||
        (importedWin.condition.type !== 'any_of' &&
          (lostAssociation || JSON.stringify(previous.winGrid) !== JSON.stringify(next.winGrid)))) {
      importedWin = undefined
    } else if (lostAssociation) {
      // Preserve any_of's actual contract; only detach its preview block IDs.
      importedWin = {
        ...importedWin,
        targetBlockIds: Object.fromEntries(Object.entries(importedWin.targetBlockIds)
          .filter(([, id]) => !lostBlocks.has(id))),
      }
    }
  }
  return { ...next, targetMatches, importedBlockSnapshots, importedWin }
}
