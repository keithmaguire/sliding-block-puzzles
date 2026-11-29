import { beforeEach, describe, expect, it, vi } from 'vitest'
import { isValidElement, type ReactNode } from 'react'
import { PuzzleCreator } from './PuzzleCreator'
import { PuzzleEditorVisual } from './PuzzleEditorVisual'
import { makeInitialVisualState } from './puzzleCreatorState'
import { visualStateToPuzzleJSON, type VisualState } from './puzzleEditorState'
import type { PuzzleJSON } from '../puzzleTypes'

// No DOM package is installed. Run the real component event handlers with a
// minimal hook driver; this does not claim mounted/DOM interaction coverage.
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0 }))
vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useState: <T,>(initial: T | (() => T)) => {
    const index = hooks.cursor++
    if (!(index in hooks.slots)) hooks.slots[index] = typeof initial === 'function' ? (initial as () => T)() : initial
    return [hooks.slots[index], (next: T | ((old: T) => T)) => {
      hooks.slots[index] = typeof next === 'function' ? (next as (old: T) => T)(hooks.slots[index] as T) : next
    }]
  },
  useRef: <T,>(current: T) => ({ current }),
  useEffect: () => {},
  useCallback: <T,>(callback: T) => callback,
}))

type Props = Record<string, unknown>
function elements(node: ReactNode): Props[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement<Props>(node)) return []
  return [node.props, ...elements(node.props.children as ReactNode)]
}
function click(tree: ReactNode, label: string) {
  const button = elements(tree).find((props) => props.children === label && typeof props.onClick === 'function')
  expect(button, label).toBeDefined()
  ;(button!.onClick as () => void)()
}

beforeEach(() => {
  hooks.slots = []
  hooks.cursor = 0
  vi.unstubAllGlobals()
})

describe('authoring component handlers', () => {
  it('does not confirm clean import/clear, but confirms metadata and gameplay changes', () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('window', { confirm })
    function render() {
      hooks.cursor = 0
      return PuzzleCreator({ onBack: vi.fn(), onTryIt: vi.fn() })
    }
    let tree = render()
    click(tree, 'Import JSON')
    click(tree, 'Clear Puzzle')
    expect(confirm).not.toHaveBeenCalled()
    hooks.slots[0] = { ...(hooks.slots[0] as VisualState), title: 'Dirty metadata' }
    tree = render()
    click(tree, 'Clear Puzzle')
    expect(confirm).toHaveBeenCalledTimes(1)
    expect((hooks.slots[0] as VisualState).title).toBe('Dirty metadata')
    confirm.mockReturnValue(true)
    click(tree, 'Clear Puzzle')
    tree = render()
    click(tree, 'Clear Puzzle')
    expect(confirm).toHaveBeenCalledTimes(2)
    hooks.slots[0] = { ...(hooks.slots[0] as VisualState), minMoves: '5' }
    click(render(), 'Import JSON')
    expect(confirm).toHaveBeenCalledTimes(3)
  })

  it('rejects an invalid imported board without replacing the current draft', async () => {
    const initialPuzzle: PuzzleJSON = {
      id: 'keep-draft', board: { width: 3, height: 2 },
      blocks: [{ id: 'A', movable: true, cells: [[0, 0]], appearance: { type: 'plain', color: 'red' } }],
      win_condition: { type: 'description_only' },
    }
    const tree = PuzzleCreator({ initialPuzzle, onBack: vi.fn(), onTryIt: vi.fn() })
    const before = hooks.slots[0]
    const input = elements(tree).find((props) => props.type === 'file')!
    const invalid = { ...initialPuzzle, blocks: [{ ...initialPuzzle.blocks[0], cells: [[3, 0]] }] }
    ;(input.onChange as (event: unknown) => void)({ target: {
      files: [{ size: JSON.stringify(invalid).length, text: async () => JSON.stringify(invalid) }], value: 'bad.json',
    } })
    await vi.waitFor(() => expect(hooks.slots[4]).toMatch(/bounds/i))
    expect(hooks.slots[0]).toBe(before)
  })

  it.each(['file-size', 'board', 'text-size'] as const)('preserves draft, undo and clean snapshot on oversized %s import', async (kind) => {
    const tree = PuzzleCreator({ onBack: vi.fn(), onTryIt: vi.fn() })
    const draft = { ...(hooks.slots[0] as VisualState), title: 'Unsaved draft' }
    hooks.slots[0] = draft
    hooks.slots[1] = [draft]
    const history = hooks.slots[1]
    const clean = hooks.slots[2]
    const text = vi.fn(async () => kind === 'text-size' ? ' '.repeat(1024 * 1024 + 1) : JSON.stringify({
      id: 'huge', board: { width: 1000000, height: 1000000 }, blocks: [], win_condition: { type: 'description_only' },
    }))
    const input = elements(tree).find((props) => props.type === 'file')!
    ;(input.onChange as (event: unknown) => void)({ target: {
      files: [{ size: kind === 'file-size' ? 1024 * 1024 + 1 : 200, text }], value: 'huge.json',
    } })
    await vi.waitFor(() => expect(hooks.slots[4]).toMatch(kind === 'board' ? /2 to 12/ : /1 MiB/))
    expect(text).toHaveBeenCalledTimes(kind === 'file-size' ? 0 : 1)
    expect(hooks.slots[0]).toBe(draft)
    expect(hooks.slots[1]).toBe(history)
    expect(hooks.slots[2]).toBe(clean)
  })

  it('defends the editor color sinks even for directly supplied unsafe state', () => {
    const state = makeInitialVisualState()
    state.startGrid[0][0] = 'A'
    state.activeTool = 'A'
    state.blocks = [{ id: 'A', color: 'url(https://invalid.example/probe)', appearanceType: 'plain', movable: true, appearanceValue: '', textColor: 'white' }]
    const tree = PuzzleEditorVisual({ state, onChange: vi.fn() })
    const styles = elements(tree).map((props) => props.style).filter(Boolean)
    expect(JSON.stringify(styles)).not.toContain('invalid.example')
    expect(styles).toContainEqual(expect.objectContaining({ backgroundColor: '#808080' }))
  })

  it('erases occupied win cells on mouse down and drag without selecting the block', () => {
    const state = makeInitialVisualState()
    state.activePhase = 'win'
    state.activeTool = 'erase'
    state.winGrid[0][0] = 'A'
    state.winGrid[0][1] = 'A'
    const onChange = vi.fn()
    const tree = PuzzleEditorVisual({ state, onChange })
    const cells = elements(tree).filter((props) => typeof props.onMouseDown === 'function')
    ;(cells[0].onMouseDown as () => void)()
    const next = onChange.mock.lastCall![0] as VisualState
    expect(next.activeTool).toBe('erase')
    expect(next.selectedBlockId).toBeNull()
    expect(next.winGrid[0][0]).toBe('?')
    expect(next.winGrid[0][1]).toBe('A')
    ;(cells[1].onMouseEnter as (event: { buttons: number }) => void)({ buttons: 1 })
    expect((onChange.mock.lastCall![0] as VisualState).winGrid[0][1]).toBe('?')
    expect(cells).toHaveLength(state.width * state.height)
  })

  it('exports the edited blue target through real color and target-move handlers', () => {
    let state = makeInitialVisualState({
      id: 'color-edit', board: { width: 3, height: 2 },
      blocks: [{ id: 'A', movable: true, cells: [[0, 0]], appearance: { type: 'plain', color: '#ff0000' } }],
      win_condition: { type: 'position', positions: [{ match: { appearance: { color: '#ff0000' } }, col: 1, row: 0 }] },
    })
    state.selectedBlockId = 'A'
    const onChange = (next: VisualState) => { state = next }
    let tree = PuzzleEditorVisual({ state, onChange })
    const blue = elements(tree).find((props) => (props.style as { backgroundColor?: string })?.backgroundColor === '#0000ff' && typeof props.onClick === 'function')!
    ;(blue.onClick as () => void)()
    const expected = { type: 'position', positions: [{ match: { appearance: { type: 'plain', color: '#0000ff' } }, col: 1, row: 0 }] }
    expect(visualStateToPuzzleJSON(state).win_condition).toEqual(expected)
    state = { ...state, activePhase: 'win', activeTool: 'A' }
    tree = PuzzleEditorVisual({ state, onChange })
    const cells = elements(tree).filter((props) => typeof props.onMouseDown === 'function')
    ;(cells[2].onMouseDown as () => void)()
    expect(visualStateToPuzzleJSON(state).win_condition).toEqual({
      ...expected, positions: [{ ...expected.positions[0], col: 2 }],
    })
  })

  it('renders and tries an any_of puzzle after an appearance edit without throwing', () => {
    const initialPuzzle: PuzzleJSON = {
      id: 'any-edit', board: { width: 3, height: 2 },
      blocks: [{ id: 'A', movable: true, cells: [[0, 0]], appearance: { type: 'plain', color: '#ff0000' } }],
      win_condition: { type: 'any_of', conditions: [
        { type: 'position', positions: [{ match: { appearance: { color: '#ff0000' } }, col: 1, row: 0 }] },
        { type: 'description_only' },
      ] },
    }
    const onTryIt = vi.fn()
    PuzzleCreator({ initialPuzzle, onBack: vi.fn(), onTryIt })
    const state = hooks.slots[0] as VisualState
    hooks.slots[0] = { ...state, blocks: state.blocks.map((block) => ({ ...block, color: '#0000ff' })) }
    hooks.cursor = 0
    const tree = PuzzleCreator({ initialPuzzle, onBack: vi.fn(), onTryIt })
    click(tree, 'Try It')
    expect(onTryIt).toHaveBeenCalledOnce()
    expect(onTryIt.mock.calls[0][0].win_condition).toEqual({
      type: 'any_of', conditions: [
        { type: 'position', positions: [{ match: { appearance: { type: 'plain', color: '#0000ff' } }, col: 1, row: 0 }] },
        { type: 'description_only' },
      ],
    })
  })

  it('does not revive imported selectors after erasing/repainting a target, and undo restores them', () => {
    const initialPuzzle: PuzzleJSON = {
      id: 'target-lifetime', board: { width: 3, height: 2 },
      blocks: [{ id: 'A', movable: true, cells: [[0, 0]], appearance: { type: 'plain', color: '#ff0000' } }],
      win_condition: { type: 'position', positions: [{ match: { appearance: { color: '#ff0000' }, shape: [[0, 0]] }, col: 1, row: 0 }] },
    }
    function renderCreator() {
      hooks.cursor = 0
      return PuzzleCreator({ initialPuzzle, onBack: vi.fn(), onTryIt: vi.fn() })
    }
    function editor() {
      const props = elements(renderCreator()).find((props) => 'state' in props && 'onChange' in props)!
      return PuzzleEditorVisual(props as unknown as Parameters<typeof PuzzleEditorVisual>[0])
    }
    function paint(index: number) {
      const cells = elements(editor()).filter((props) => typeof props.onMouseDown === 'function')
      ;(cells[index].onMouseDown as () => void)()
    }
    renderCreator()
    hooks.slots[0] = { ...(hooks.slots[0] as VisualState), activePhase: 'win', activeTool: 'erase' }
    paint(1)
    expect((hooks.slots[0] as VisualState).importedWin).toBeUndefined()
    expect((hooks.slots[0] as VisualState).targetMatches).toEqual({})
    click(editor(), 'Undo')
    expect(visualStateToPuzzleJSON(hooks.slots[0] as VisualState).win_condition).toEqual(initialPuzzle.win_condition)
    paint(1)
    hooks.slots[0] = { ...(hooks.slots[0] as VisualState), activeTool: 'A' }
    paint(1)
    expect(visualStateToPuzzleJSON(hooks.slots[0] as VisualState).win_condition).toEqual({
      type: 'position', positions: [{ match: { appearance: { type: 'plain', color: '#ff0000' } }, col: 1, row: 0 }],
    })
    click(editor(), 'Undo')
    expect((hooks.slots[0] as VisualState).winGrid[0][1]).toBe('?')
    click(editor(), 'Undo')
    expect(visualStateToPuzzleJSON(hooks.slots[0] as VisualState).win_condition).toEqual(initialPuzzle.win_condition)
  })

  it.each(['position', 'any_of'] as const)('detaches erased/recreated start blocks for %s without losing the goal on selection/metadata edits', (type) => {
    const position = { type: 'position' as const, positions: [{ match: { appearance: { color: '#ff0000' }, shape: [[0, 0]] as [number, number][] }, col: 1, row: 0 }] }
    const initialPuzzle: PuzzleJSON = {
      id: 'block-lifetime', board: { width: 3, height: 2 },
      blocks: [{ id: 'A', movable: true, cells: [[0, 0]], appearance: { type: 'plain', color: '#ff0000' } }],
      win_condition: type === 'any_of' ? { type, conditions: [position, { type: 'description_only' }] } : position,
    }
    let state = makeInitialVisualState(initialPuzzle)
    const onChange = (next: VisualState) => { state = next }
    const editor = () => PuzzleEditorVisual({ state, onChange })
    const originalImport = state.importedWin
    // Selection and metadata use the real editor setter and must not discard any_of.
    const blockButton = elements(editor()).find((props) => Array.isArray(props.children) && props.children.includes('A') && typeof props.onClick === 'function')!
    ;(blockButton.onClick as () => void)()
    const title = elements(editor()).find((props) => props.placeholder === 'Puzzle title')!
    ;(title.onChange as (event: { target: { value: string } }) => void)({ target: { value: 'New title' } })
    expect(state.importedWin).toBe(originalImport)
    expect(visualStateToPuzzleJSON(state).win_condition).toEqual(initialPuzzle.win_condition)
    state = { ...state, activeTool: 'erase' }
    const beforeErase = state
    const paint = () => {
      const cell = elements(editor()).find((props) => typeof props.onMouseDown === 'function')!
      ;(cell.onMouseDown as () => void)()
    }
    paint()
    expect(state.importedBlockSnapshots).toEqual({})
    expect(state.targetMatches).toEqual({})
    expect(beforeErase.importedBlockSnapshots?.A).toBeDefined()
    expect(beforeErase.importedWin).toBe(originalImport)
    if (type === 'any_of') {
      expect(state.importedWin?.targetBlockIds).toEqual({})
      expect(visualStateToPuzzleJSON(state).win_condition).toEqual(initialPuzzle.win_condition)
    } else {
      expect(state.importedWin).toBeUndefined()
    }
    state = { ...state, activeTool: 'A' }
    paint()
    // Recreated cells cannot reattach the old, deliberately underspecified match.
    if (type === 'any_of') {
      state = { ...state, blocks: state.blocks.map((block) => ({ ...block, color: '#0000ff' })) }
      expect(visualStateToPuzzleJSON(state).win_condition).toEqual(initialPuzzle.win_condition)
    } else {
      expect(visualStateToPuzzleJSON(state).win_condition).toEqual({
        type: 'position', positions: [{ match: { appearance: { type: 'plain', color: '#ff0000' } }, col: 1, row: 0 }],
      })
    }
  })

  it('does not allow grid interactions to overwrite a preserved any_of goal', () => {
    const state = { ...makeInitialVisualState(), activePhase: 'win' as const, winType: 'any_of' as const, activeTool: 'A' }
    const onChange = vi.fn()
    const tree = PuzzleEditorVisual({ state, onChange })
    const cell = elements(tree).find((props) => typeof props.onMouseDown === 'function')!
    ;(cell.onMouseDown as () => void)()
    expect(onChange).not.toHaveBeenCalled()
  })
})
