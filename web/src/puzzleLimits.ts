// Keep these resource ceilings aligned with the Go puzzle loader.
export const PUZZLE_JSON_MAX_BYTES = 1024 * 1024
export const BOARD_MIN_SIZE = 2
export const BOARD_MAX_SIZE = 12
export const BOARD_MAX_AREA = 144
export const MAX_BLOCKS = 144
export const MAX_CELLS = 144
export const MAX_TARGETS = 144
export const MAX_ALTERNATIVES = 32

export function assertPuzzleJSONSize(bytes: number): void {
  if (!Number.isFinite(bytes) || bytes < 0 || bytes > PUZZLE_JSON_MAX_BYTES) {
    throw new Error('Puzzle JSON must be at most 1 MiB')
  }
}

/** Check UTF-8 size before JSON.parse; avoid encoding already oversized strings. */
export function assertPuzzleJSONTextSize(text: string): void {
  assertPuzzleJSONSize(text.length)
  assertPuzzleJSONSize(new TextEncoder().encode(text).byteLength)
}

export function assertBoardLimits(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) ||
      width < BOARD_MIN_SIZE || height < BOARD_MIN_SIZE ||
      width > BOARD_MAX_SIZE || height > BOARD_MAX_SIZE || width * height > BOARD_MAX_AREA) {
    throw new Error('Puzzle JSON board width and height must be integers from 2 to 12 (area <= 144)')
  }
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {}
}
function cap(value: unknown, max: number, label: string): void {
  if (Array.isArray(value) && value.length > max) throw new Error(`Puzzle JSON ${label} exceeds limit ${max}`)
}

/** Also used on direct/legacy editor input, before allocating any grids. */
export function assertPuzzleResourceLimits(input: unknown): void {
  const puzzle = object(input)
  const board = object(puzzle.board)
  assertBoardLimits(board.width as number, board.height as number)
  cap(puzzle.blocks, MAX_BLOCKS, 'blocks')
  if (Array.isArray(puzzle.blocks)) {
    for (const block of puzzle.blocks) cap(object(block).cells, MAX_CELLS, 'block cells')
  }
  let targets = 0
  function visit(value: unknown, allowAnyOf: boolean): void {
    const condition = object(value)
    if (condition.type === 'any_of') {
      if (!allowAnyOf) throw new Error('Puzzle JSON nested any_of win conditions are not supported')
      cap(condition.conditions, MAX_ALTERNATIVES, 'any_of alternatives')
      if (Array.isArray(condition.conditions)) for (const child of condition.conditions) visit(child, false)
    }
    if (Array.isArray(condition.positions)) {
      targets += condition.positions.length
      if (targets > MAX_TARGETS) throw new Error('Puzzle JSON total targets exceeds limit 144')
      for (const target of condition.positions) cap(object(object(target).match).shape, MAX_CELLS, 'selector shape')
    }
  }
  visit(puzzle.win_condition, true)
}
