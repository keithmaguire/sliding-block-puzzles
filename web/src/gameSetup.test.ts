import { afterEach, describe, it, expect, vi } from 'vitest'
import { removeBlocks, shufflePuzzle } from './gameSetup'
import { getSupportedSetupOptions } from './puzzleTypes'
import type { PuzzleJSON } from './puzzleTypes'

function makePuzzle(overrides: Partial<PuzzleJSON> = {}): PuzzleJSON {
  return {
    id: 'test-puzzle',
    board: { width: 4, height: 4 },
    blocks: [
      { id: 'A', movable: true, cells: [[0, 0], [1, 0]], appearance: { type: 'plain', color: '#f00' } },
      { id: 'B', movable: true, cells: [[0, 2]], appearance: { type: 'plain', color: '#0f0' } },
      { id: 'W', movable: false, cells: [[3, 3]], appearance: { type: 'plain', color: '#888' } },
    ],
    win_condition: { type: 'position', positions: [{ match: { appearance: { color: '#f0a500' }, shape: [[0, 0]] }, col: 2, row: 3 }] },
    ...overrides,
  }
}

afterEach(() => vi.restoreAllMocks())

function seedRandom(seed: number) {
  vi.spyOn(Math, 'random').mockImplementation(() => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 0x100000000
  })
}

// ── Setup options availability ────────────────────────────────────────────────

describe('inline setup availability (via getSupportedSetupOptions)', () => {
  it('returns undefined when puzzle has no setup_options', () => {
    expect(getSupportedSetupOptions(makePuzzle())).toBeUndefined()
  })

  it('returns options when allow_shuffle is set', () => {
    const opts = getSupportedSetupOptions(makePuzzle({ setup_options: { allow_shuffle: true } }))
    expect(opts?.allow_shuffle).toBe(true)
  })

  it('returns options when removable_blocks has valid ids', () => {
    const opts = getSupportedSetupOptions(makePuzzle({ setup_options: { removable_blocks: ['A'] } }))
    expect(opts?.removable_blocks).toEqual(['A'])
  })

  it('returns undefined when all removable_blocks are invalid ids', () => {
    const opts = getSupportedSetupOptions(makePuzzle({ setup_options: { removable_blocks: ['Z'] } }))
    expect(opts).toBeUndefined()
  })
})

// ── removeBlocks ───────────────────────────────────────────────────────────────

describe('removeBlocks', () => {
  it('preserves puzzle id after block removal', () => {
    const puzzle = makePuzzle()
    const result = removeBlocks(puzzle, ['B'])
    expect(result.id).toBe('test-puzzle')
  })

  it('removes the specified block from blocks array', () => {
    const puzzle = makePuzzle()
    const result = removeBlocks(puzzle, ['B'])
    expect(result.blocks.find(b => b.id === 'B')).toBeUndefined()
    expect(result.blocks.find(b => b.id === 'A')).toBeDefined()
    expect(result.blocks.find(b => b.id === 'W')).toBeDefined()
  })

  it('removes multiple blocks', () => {
    const puzzle = makePuzzle()
    const result = removeBlocks(puzzle, ['A', 'B'])
    expect(result.blocks).toHaveLength(1)
    expect(result.blocks[0].id).toBe('W')
  })

  it('returns the same puzzle when blockIds is empty', () => {
    const puzzle = makePuzzle()
    expect(removeBlocks(puzzle, [])).toBe(puzzle)
  })

  it('preserves remaining block data unchanged', () => {
    const puzzle = makePuzzle()
    const result = removeBlocks(puzzle, ['B'])
    const a = result.blocks.find(b => b.id === 'A')!
    expect(a.cells).toEqual([[0, 0], [1, 0]])
    expect(a.appearance.color).toBe('#f00')
  })
})

// ── shufflePuzzle ──────────────────────────────────────────────────────────────

describe('shufflePuzzle', () => {
  it('preserves puzzle id after shuffle', () => {
    const result = shufflePuzzle(makePuzzle())
    expect(result.id).toBe('test-puzzle')
  })

  it('preserves block count', () => {
    const puzzle = makePuzzle()
    const result = shufflePuzzle(puzzle)
    expect(result.blocks).toHaveLength(puzzle.blocks.length)
  })

  it('preserves block shapes and other block data by translation only', () => {
    const puzzle = makePuzzle()
    const result = shufflePuzzle(puzzle)
    for (const orig of puzzle.blocks) {
      const moved = result.blocks.find(b => b.id === orig.id)!
      const dc = moved.cells[0][0] - orig.cells[0][0]
      const dr = moved.cells[0][1] - orig.cells[0][1]
      expect(moved).toEqual({
        ...orig,
        cells: orig.cells.map(([c, r]) => [c + dc, r + dr]),
      })
    }
  })

  it('all cells are within board bounds after shuffle', () => {
    const puzzle = makePuzzle()
    const { width, height } = puzzle.board
    for (let i = 0; i < 20; i++) {
      const result = shufflePuzzle(puzzle)
      for (const block of result.blocks) {
        for (const [c, r] of block.cells) {
          expect(c).toBeGreaterThanOrEqual(0)
          expect(c).toBeLessThan(width)
          expect(r).toBeGreaterThanOrEqual(0)
          expect(r).toBeLessThan(height)
        }
      }
    }
  })

  it('no two blocks overlap after shuffle', () => {
    const puzzle = makePuzzle()
    for (let i = 0; i < 20; i++) {
      const result = shufflePuzzle(puzzle)
      const seen = new Set<string>()
      for (const block of result.blocks) {
        for (const [c, r] of block.cells) {
          const key = `${c},${r}`
          expect(seen.has(key)).toBe(false)
          seen.add(key)
        }
      }
    }
  })

  it('can shuffle a single movable block', () => {
    seedRandom(42)
    const puzzle = makePuzzle({
      board: { width: 2, height: 1 },
      blocks: [makePuzzle().blocks[1]],
    })
    puzzle.blocks[0] = { ...puzzle.blocks[0], cells: [[0, 0]] }
    const outputs = new Set(Array.from({ length: 20 }, () =>
      JSON.stringify(shufflePuzzle(puzzle).blocks[0].cells)))
    expect(outputs).toEqual(new Set(['[[0,0]]', '[[1,0]]']))
  })

  it('returns the original puzzle when no legal move exists, rather than swapping tiles', () => {
    const puzzle = makePuzzle({
      board: { width: 2, height: 1 },
      blocks: makePuzzle().blocks.slice(0, 2).map((block, index) => ({
        ...block, cells: [[index, 0]],
      })),
    })
    expect(shufflePuzzle(puzzle)).toBe(puzzle)
    const fixed = makePuzzle({ blocks: puzzle.blocks.map(block => ({ ...block, movable: false })) })
    expect(shufflePuzzle(fixed)).toBe(fixed)
    const empty = makePuzzle({ blocks: [] })
    expect(shufflePuzzle(empty)).toBe(empty)
  })

  it('only produces the 12 reachable states of a 2x2 sliding puzzle', () => {
    seedRandom(2026)
    const puzzle = makePuzzle({
      board: { width: 2, height: 2 },
      blocks: ['A', 'B', 'C'].map((id, index) => ({
        id, movable: true, cells: [[index % 2, Math.floor(index / 2)]],
        appearance: { type: 'plain', color: '#f00' },
      })),
    })
    // Independent oracle: move the blank around a row-major tile string.
    const reachable = new Set(['ABC_'])
    const pending = ['ABC_']
    for (const state of pending) {
      const blank = state.indexOf('_')
      for (let tile = 0; tile < 4; tile++) {
        if (Math.abs(tile % 2 - blank % 2)
          + Math.abs(Math.floor(tile / 2) - Math.floor(blank / 2)) !== 1) continue
        const next = state.split('')
        ;[next[blank], next[tile]] = [next[tile], next[blank]]
        const key = next.join('')
        if (!reachable.has(key)) {
          reachable.add(key)
          pending.push(key)
        }
      }
    }
    expect(reachable.size).toBe(12)
    expect(reachable.has('BAC_')).toBe(false)

    const snapshot = structuredClone(puzzle)
    const observed = new Set<string>()
    for (let i = 0; i < 100; i++) {
      const result = shufflePuzzle(puzzle)
      const tiles = Array<string>(4).fill('_')
      for (const block of result.blocks) {
        const [c, r] = block.cells[0]
        tiles[r * 2 + c] = block.id
      }
      const key = tiles.join('')
      expect(reachable.has(key)).toBe(true)
      observed.add(key)
    }
    // Also reject a no-op implementation and a fixed-parity walk.
    expect(observed.size).toBe(12)
    expect(puzzle).toEqual(snapshot)
  })

  it('respects horizontal and vertical movement restrictions', () => {
    seedRandom(19)
    const puzzle = makePuzzle({
      blocks: [
        { ...makePuzzle().blocks[0], movement: 'horizontal' },
        { ...makePuzzle().blocks[1], movement: 'vertical' },
        makePuzzle().blocks[2],
      ],
    })
    const horizontalPositions = new Set<number>()
    const verticalPositions = new Set<number>()
    for (let i = 0; i < 30; i++) {
      const result = shufflePuzzle(puzzle)
      const horizontal = result.blocks[0]
      const vertical = result.blocks[1]
      expect(horizontal.cells.map(([, row]) => row)).toEqual([0, 0])
      expect(vertical.cells[0][0]).toBe(0)
      expect(horizontal.movement).toBe('horizontal')
      expect(vertical.movement).toBe('vertical')
      horizontalPositions.add(horizontal.cells[0][0])
      verticalPositions.add(vertical.cells[0][1])
    }
    expect(horizontalPositions.size).toBeGreaterThan(1)
    expect(verticalPositions.size).toBeGreaterThan(1)
  })

  it('cannot teleport a movable shape across an immovable wall', () => {
    seedRandom(7)
    const puzzle = makePuzzle({
      board: { width: 5, height: 3 },
      blocks: [
        { ...makePuzzle().blocks[0], cells: [[0, 0], [0, 1], [1, 1]] },
        { ...makePuzzle().blocks[2], cells: [[2, 0], [2, 1], [2, 2]] },
      ],
    })
    for (let i = 0; i < 20; i++) {
      const result = shufflePuzzle(puzzle)
      expect(result.blocks[1]).toEqual(puzzle.blocks[1])
      const cells = result.blocks[0].cells
      expect(cells.every(([c]) => c < 2)).toBe(true)
      const [c, r] = cells[0]
      expect(cells).toEqual([[c, r], [c, r + 1], [c + 1, r + 1]])
    }
  })

  it('does not move non-movable blocks', () => {
    const puzzle = makePuzzle()
    const result = shufflePuzzle(puzzle)
    const w = result.blocks.find(b => b.id === 'W')!
    expect(w.cells).toEqual([[3, 3]])
  })
})
