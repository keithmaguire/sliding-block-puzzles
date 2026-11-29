// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement as h, StrictMode, useEffect, useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PuzzleCreator } from './PuzzleCreator'
import { PuzzleEditorVisual } from './PuzzleEditorVisual'
import { makeInitialVisualState } from './puzzleCreatorState'
import { visualStateToPuzzleJSON, type VisualState } from './puzzleEditorState'
import type { PuzzleJSON } from '../puzzleTypes'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
const base: PuzzleJSON = {
  id: 'draft', board: { width: 3, height: 2 },
  blocks: [{ id: 'A', movable: true, cells: [[0, 0]], appearance: { type: 'plain', color: '#ff0000' } }],
  win_condition: { type: 'position', positions: [{ match: { appearance: { color: '#ff0000' }, shape: [[0, 0]] }, col: 1, row: 0 }] },
}
function creator(initialPuzzle?: PuzzleJSON) {
  const onTryIt = vi.fn()
  const view = render(h(StrictMode, null, h(PuzzleCreator, { initialPuzzle, onBack: vi.fn(), onTryIt })))
  return { ...view, onTryIt }
}
function click(name: string) { fireEvent.click(screen.getByRole('button', { name: name === 'A' ? '■ A' : name === 'Win Grid' ? /Win Grid/ : name })) }
function title(value: string) { fireEvent.change(screen.getByPlaceholderText('Puzzle title'), { target: { value } }) }
// The visual grid has no roles/labels; use its public DOM cursor styling.
function gridCells(container: HTMLElement) {
  return Array.from(container.querySelectorAll<HTMLElement>('div')).filter(el => el.style.cursor === 'crosshair')
}
function editor(initial: VisualState) {
  let current = initial
  function Harness() {
    const [state, setState] = useState(initial)
    useEffect(() => { current = state }, [state])
    return h(PuzzleEditorVisual, { state, onChange: setState })
  }
  const view = render(h(StrictMode, null, h(Harness)))
  return { ...view, state: () => current }
}
function blue(container: HTMLElement) {
  const button = Array.from(container.querySelectorAll('button')).find(el => el.style.backgroundColor === 'rgb(0, 0, 255)')!
  expect(button).toBeDefined()
  fireEvent.click(button)
}
async function importText(container: HTMLElement, text: string, size = text.length) {
  const read = vi.fn(async () => text)
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [{ size, text: read }] } })
  return read
}

describe('StrictMode authoring interactions', () => {
  it('confirms only dirty metadata/gameplay and resets cleanliness on clear', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    creator()
    click('Import JSON'); click('Clear Puzzle')
    expect(confirm).not.toHaveBeenCalled()
    title('Dirty metadata'); click('Clear Puzzle')
    expect(confirm).toHaveBeenCalledTimes(1)
    expect((screen.getByPlaceholderText('Puzzle title') as HTMLInputElement).value).toBe('Dirty metadata')
    confirm.mockReturnValue(true)
    click('Clear Puzzle'); click('Clear Puzzle')
    expect(confirm).toHaveBeenCalledTimes(2)
    fireEvent.change(screen.getByPlaceholderText('Optional'), { target: { value: '5' } })
    click('Import JSON')
    expect(confirm).toHaveBeenCalledTimes(3)
  })

  it('records each edit once and supports exactly three undo steps', () => {
    creator()
    for (const value of ['one', 'two', 'three', 'four']) title(value)
    for (const value of ['three', 'two', 'one']) {
      click('Undo')
      expect((screen.getByPlaceholderText('Puzzle title') as HTMLInputElement).value).toBe(value)
    }
    expect((screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it.each(['invalid-json', 'bounds', 'file-size', 'board', 'text-size', 'conversion'] as const)('preserves dirty draft and undo on failed %s import', async kind => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const { container } = creator(base)
    title('Unsaved draft')
    const text = kind === 'invalid-json' ? '{' : kind === 'text-size' ? ' '.repeat(1024 * 1024 + 1) : JSON.stringify({
      ...base,
      ...(kind === 'board' ? { board: { width: 1000000, height: 1000000 } } : {}),
      ...(kind === 'bounds' ? { blocks: [{ ...base.blocks[0], cells: [[3, 0]] }] } : {}),
      ...(kind === 'conversion' ? { win_condition: { type: 'position', positions: [{ match: { shape: [null] }, col: 1, row: 0 }] } } : {}),
    })
    const read = await importText(container, text, kind === 'file-size' ? 1024 * 1024 + 1 : 200)
    await waitFor(() => expect(screen.getByText(kind === 'bounds' ? /bounds/i : kind === 'board' ? /2 to 12/ : kind.includes('size') ? /1 MiB/ : kind === 'conversion' ? /Cannot read properties of null/ : /JSON|property name/i, { selector: 'div' })).toBeDefined())
    expect(read).toHaveBeenCalledTimes(kind === 'file-size' ? 0 : 1)
    expect((screen.getByPlaceholderText('Puzzle title') as HTMLInputElement).value).toBe('Unsaved draft')
    click('Clear Puzzle'); expect(confirm).toHaveBeenCalledOnce()
    click('Undo')
    expect((screen.getByPlaceholderText('Puzzle title') as HTMLInputElement).value).toBe('draft')
    click('Clear Puzzle'); expect(confirm).toHaveBeenCalledOnce()
  })

  it('imports atomically, resets history and dirty state, and tries the imported puzzle', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const { container, onTryIt } = creator()
    title('old draft')
    await importText(container, JSON.stringify(base))
    await screen.findByText('Imported "draft" from JSON')
    expect((screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement).disabled).toBe(true)
    click('Import JSON'); expect(confirm).not.toHaveBeenCalled()
    click('Try It'); expect(onTryIt).toHaveBeenCalledOnce()
    expect(onTryIt.mock.calls[0][0]).toMatchObject(base)
  })

  it('keeps an edited draft when the initialPuzzle prop changes', () => {
    const view = creator(base)
    title('Keep my edit')
    view.rerender(h(StrictMode, null, h(PuzzleCreator, { initialPuzzle: { ...base, id: 'other' }, onBack: vi.fn(), onTryIt: view.onTryIt })))
    click('Try It')
    expect(view.onTryIt.mock.lastCall![0]).toMatchObject({ id: 'draft', title: 'Keep my edit' })
  })

  it('returns to the clean snapshot after undoing a metadata edit', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    creator(base)
    title('Dirty'); click('Undo'); click('Clear Puzzle')
    expect(confirm).not.toHaveBeenCalled()
  })

  it('rejects Try It for an empty draft', () => {
    const { onTryIt } = creator()
    click('Try It')
    expect(screen.getByText(/Add at least one block/)).toBeDefined()
    expect(onTryIt).not.toHaveBeenCalled()
  })

  it('defends color sinks for directly supplied unsafe state', () => {
    const state = makeInitialVisualState(base)
    state.selectedBlockId = 'A'
    state.blocks[0].color = 'url(https://invalid.example/probe)'
    const { container } = editor(state)
    expect(container.innerHTML).not.toContain('invalid.example')
    expect(container.innerHTML).toContain('rgb(128, 128, 128)')
  })

  it('erases occupied win cells with mouse down and drag without selecting', () => {
    const state = makeInitialVisualState(base)
    state.activePhase = 'win'; state.activeTool = 'erase'; state.selectedBlockId = null
    state.winGrid[0][0] = 'A'
    const view = editor(state)
    const targets = gridCells(view.container)
    expect(targets).toHaveLength(6)
    fireEvent.mouseDown(targets[0]); fireEvent.mouseEnter(targets[1], { buttons: 1 })
    expect(view.state().activeTool).toBe('erase')
    expect(view.state().selectedBlockId).toBeNull()
    expect(view.state().winGrid[0].slice(0, 2)).toEqual(['?', '?'])
  })

  it.each(['position', 'any_of'] as const)('exports blue selectors and tries %s after real appearance edits', type => {
    const puzzle: PuzzleJSON = { ...base, win_condition: type === 'any_of' ? { type, conditions: [base.win_condition, { type: 'description_only' }] } : base.win_condition }
    const { container, onTryIt } = creator(puzzle)
    click('A'); blue(container); click('Try It')
    const position = { type: 'position', positions: [{ match: { appearance: { type: 'plain', color: '#0000ff' }, shape: [[0, 0]] }, col: 1, row: 0 }] }
    expect(onTryIt.mock.calls[0][0].win_condition).toEqual(type === 'any_of' ? { type, conditions: [position, { type: 'description_only' }] } : position)
  })

  it('moves an edited blue target through real mouse handlers', () => {
    const state = makeInitialVisualState(base)
    state.selectedBlockId = 'A'; state.activePhase = 'win'; state.activeTool = 'A'
    const view = editor(state)
    blue(view.container)
    fireEvent.mouseDown(gridCells(view.container)[2])
    expect(visualStateToPuzzleJSON(view.state()).win_condition).toEqual({ type: 'position', positions: [{ match: { appearance: { type: 'plain', color: '#0000ff' }, shape: [[0, 0]] }, col: 2, row: 0 }] })
  })

  it('does not revive erased target selectors and undo restores the original association', () => {
    const { container, onTryIt } = creator(base)
    click('Win Grid'); click('Erase')
    fireEvent.mouseDown(gridCells(container)[1]); fireEvent.mouseUp(container.firstChild!)
    click('Undo'); click('Try It')
    expect(onTryIt.mock.lastCall![0].win_condition).toEqual(base.win_condition)
    fireEvent.mouseDown(gridCells(container)[1]); fireEvent.mouseUp(container.firstChild!)
    click('Erase'); click('A'); fireEvent.mouseDown(gridCells(container)[1])
    click('Try It')
    expect(onTryIt.mock.lastCall![0].win_condition).toEqual({ type: 'position', positions: [{ match: { appearance: { type: 'plain', color: '#ff0000' } }, col: 1, row: 0 }] })
    click('Undo'); click('Try It')
    expect(onTryIt.mock.lastCall![0].win_condition).toEqual({ type: 'position', positions: [{ match: { appearance: { type: 'plain', color: '#ff0000' } }, col: 0, row: 0 }] })
  })

  it.each(['position', 'any_of'] as const)('detaches erased/recreated start blocks for %s but retains metadata goals', type => {
    const puzzle: PuzzleJSON = { ...base, win_condition: type === 'any_of' ? { type, conditions: [base.win_condition, { type: 'description_only' }] } : base.win_condition }
    const state = makeInitialVisualState(puzzle)
    const view = editor(state)
    click('A'); title('New title')
    expect(visualStateToPuzzleJSON(view.state()).win_condition).toEqual(puzzle.win_condition)
    click('Erase'); fireEvent.mouseDown(gridCells(view.container)[0]); fireEvent.mouseUp(view.container.firstChild!)
    expect(view.state().importedBlockSnapshots).toEqual({})
    expect(view.state().targetMatches).toEqual({})
    expect(state.importedBlockSnapshots?.A).toBeDefined()
    if (type === 'any_of') expect(view.state().importedWin?.targetBlockIds).toEqual({})
    else expect(view.state().importedWin).toBeUndefined()
    click('Erase'); click('A'); fireEvent.mouseDown(gridCells(view.container)[0])
    if (type === 'any_of') {
      blue(view.container)
      expect(visualStateToPuzzleJSON(view.state()).win_condition).toEqual(puzzle.win_condition)
    } else expect(visualStateToPuzzleJSON(view.state()).win_condition).toEqual({ type: 'position', positions: [{ match: { appearance: { type: 'plain', color: '#ff0000' } }, col: 1, row: 0 }] })
  })

  it('does not overwrite a preserved any_of goal with grid interactions', () => {
    const state = { ...makeInitialVisualState(), activePhase: 'win' as const, winType: 'any_of' as const, activeTool: 'A' }
    const view = editor(state)
    fireEvent.mouseDown(gridCells(view.container)[0])
    expect(view.state()).toBe(state)
  })
})
