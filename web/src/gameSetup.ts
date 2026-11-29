import type { PuzzleJSON } from './puzzleTypes'
import { cellKey } from './components/blockGeometry'

/** Remove the specified blocks from the puzzle. */
export function removeBlocks(puzzle: PuzzleJSON, blockIds: string[]): PuzzleJSON {
  if (blockIds.length === 0) return puzzle
  const idSet = new Set(blockIds)
  return { ...puzzle, blocks: puzzle.blocks.filter((b) => !idSet.has(b.id)) }
}

/**
 * Shuffle by a bounded random walk of legal one-cell translations.
 * Every move is reversible, so a solvable input remains solvable. This is not
 * a uniform sampler and may return the starting layout (including when stuck).
 */
export function shufflePuzzle(puzzle: PuzzleJSON): PuzzleJSON {
  const { width, height } = puzzle.board
  const blocks = [...puzzle.blocks]
  const occupied = new Map<string, number>()
  blocks.forEach((block, index) => {
    for (const [c, r] of block.cells) occupied.set(cellKey(c, r), index)
  })

  const directions: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]]
  // Vary the walk length to avoid restricting sliding-tile boards to one parity.
  const steps = Math.max(100, blocks.length * 20) + Math.floor(Math.random() * 100)
  let changed = false
  for (let step = 0; step < steps; step++) {
    const moves: { index: number; dc: number; dr: number }[] = []
    blocks.forEach((block, index) => {
      if (!block.movable || block.cells.length === 0) return
      for (const [dc, dr] of directions) {
        if (block.movement === 'horizontal' && dr !== 0) continue
        if (block.movement === 'vertical' && dc !== 0) continue
        if (block.cells.every(([c, r]) => {
          const col = c + dc
          const row = r + dr
          const owner = occupied.get(cellKey(col, row))
          return col >= 0 && col < width && row >= 0 && row < height
            && (owner === undefined || owner === index)
        })) {
          moves.push({ index, dc, dr })
        }
      }
    })
    if (moves.length === 0) break

    const { index, dc, dr } = moves[Math.floor(Math.random() * moves.length)]
    const block = blocks[index]
    for (const [c, r] of block.cells) occupied.delete(cellKey(c, r))
    const cells: [number, number][] = block.cells.map(([c, r]) => [c + dc, r + dr])
    for (const [c, r] of cells) occupied.set(cellKey(c, r), index)
    blocks[index] = { ...block, cells }
    changed = true
  }

  return changed ? { ...puzzle, blocks } : puzzle
}
