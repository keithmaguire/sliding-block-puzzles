import { describe, expect, it } from 'vitest'
import { assertPuzzleJSONSize, assertPuzzleJSONTextSize, PUZZLE_JSON_MAX_BYTES } from './puzzleLimits'
import { normalizePuzzleJSONInput, type PuzzleJSON } from './puzzleTypes'
import { puzzleJSONToVisualState } from './components/puzzleEditorState'

function puzzle(): PuzzleJSON {
  return { id: 'limits', board: { width: 12, height: 12 }, blocks: [], win_condition: { type: 'description_only' } }
}
const target = () => ({ match: { shape: [[0, 0]] as [number, number][] }, col: 0, row: 0 })
const cells = () => Array.from({ length: 144 }, (_, i) => [i % 12, Math.floor(i / 12)] as [number, number])

describe('puzzle resource bounds', () => {
  it('checks UTF-8 bytes and accepts the exact JSON size ceiling', () => {
    expect(() => assertPuzzleJSONTextSize(' '.repeat(PUZZLE_JSON_MAX_BYTES))).not.toThrow()
    expect(() => assertPuzzleJSONTextSize('é'.repeat(PUZZLE_JSON_MAX_BYTES / 2))).not.toThrow()
    expect(() => assertPuzzleJSONTextSize('é'.repeat(PUZZLE_JSON_MAX_BYTES / 2 + 1))).toThrow(/1 MiB/)
    for (const size of [PUZZLE_JSON_MAX_BYTES + 1, Infinity, NaN, -1]) expect(() => assertPuzzleJSONSize(size)).toThrow()
  })

  it.each([0, 1, 13, 1000000000, 2.5, NaN, Infinity])('rejects axis %s in normalization and direct editor conversion before allocation', (axis) => {
    for (const board of [{ width: axis, height: 2 }, { width: 2, height: axis }]) {
      const input = { ...puzzle(), board }
      expect(() => normalizePuzzleJSONInput(input)).toThrow(/2 to 12/)
      expect(() => puzzleJSONToVisualState(input)).toThrow(/2 to 12/)
    }
  })

  it('accepts the maximum board, blocks, cells, targets and selector shape', () => {
    const input = puzzle()
    input.blocks = cells().map((cell, i) => ({ id: String(i), movable: true, cells: [cell], appearance: { type: 'plain', color: 'red' } }))
    input.win_condition = { type: 'position', positions: Array.from({ length: 144 }, target) }
    input.win_condition.positions[0].match.shape = cells()
    expect(normalizePuzzleJSONInput(input)).toEqual(input)
    expect(puzzleJSONToVisualState(input).startGrid).toHaveLength(12)
    input.blocks = [{ id: 'A', movable: true, cells: cells(), appearance: { type: 'plain', color: 'red' } }]
    expect(normalizePuzzleJSONInput(input)).toEqual(input)
  })

  it.each(['blocks', 'cells', 'shape', 'targets', 'alternatives', 'aggregate', 'nested'] as const)('rejects excessive %s via both entry points', (kind) => {
    const input = puzzle()
    const block = { id: 'A', movable: true, cells: [[0, 0]] as [number, number][], appearance: { type: 'plain' as const, color: 'red' } }
    if (kind === 'blocks') input.blocks = Array.from({ length: 145 }, () => block)
    if (kind === 'cells') input.blocks = [{ ...block, cells: Array.from({ length: 145 }, () => [0, 0]) }]
    if (kind === 'shape') input.win_condition = { type: 'position', positions: [{ ...target(), match: { shape: Array.from({ length: 145 }, () => [0, 0]) } }] }
    if (kind === 'targets') input.win_condition = { type: 'position', positions: Array.from({ length: 145 }, target) }
    if (kind === 'alternatives') input.win_condition = { type: 'any_of', conditions: Array.from({ length: 33 }, () => ({ type: 'description_only' })) }
    if (kind === 'aggregate') input.win_condition = { type: 'any_of', conditions: Array.from({ length: 2 }, () => ({ type: 'position', positions: Array.from({ length: 73 }, target) })) }
    if (kind === 'nested') input.win_condition = { type: 'any_of', conditions: [{ type: 'any_of', conditions: [] }] }
    expect(() => normalizePuzzleJSONInput(input)).toThrow(/limit|nested/)
    expect(() => puzzleJSONToVisualState(input)).toThrow(/limit|nested/)
  })

  it('accepts 32 alternatives with 144 aggregate targets', () => {
    const input = puzzle()
    input.win_condition = { type: 'any_of', conditions: [
      { type: 'position', positions: Array.from({ length: 144 }, target) },
      ...Array.from({ length: 31 }, () => ({ type: 'description_only' as const })),
    ] }
    expect(normalizePuzzleJSONInput(input)).toEqual(input)
    expect(puzzleJSONToVisualState(input).winType).toBe('any_of')
  })
})
