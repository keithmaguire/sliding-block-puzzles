import {
  blockMatchesPhysicalMatch,
  canonicalizeAppearance,
  normalizeShapeCells,
  type PlayablePuzzle,
  type PuzzleMetadata,
  type PhysicalMatch,
  type PositionTarget,
  type PuzzleAppearanceType,
  type PuzzleBlock,
  type PuzzleJSON,
  type PuzzleMovement,
  type PuzzleTextColor,
  type SetupOptions,
  type WinCondition,
} from '../puzzleTypes'
import { CUSTOM_GROUP_ID, CUSTOM_GROUP_TITLE, normalizeCustomMetadata } from '../customPuzzles'
import { assertPuzzleResourceLimits, BOARD_MIN_SIZE, BOARD_MAX_SIZE } from '../puzzleLimits'

type CellValue = string
export type WinType = 'position' | 'adjacency' | 'description_only' | 'any_of'

export interface BlockConfig {
  id: string
  appearanceType: PuzzleAppearanceType
  color: string
  movable: boolean
  movement?: PuzzleMovement
  appearanceValue: string
  textColor: PuzzleTextColor
}

export interface VisualState {
  title: string
  puzzleId: string
  source: string
  difficulty: number
  minMoves: string
  width: number
  height: number
  startGrid: CellValue[][]
  winGrid: CellValue[][]
  blocks: BlockConfig[]
  winType: WinType
  // Keep imported selectors verbatim: the grid is only a preview of their meaning.
  importedWin?: {
    condition: WinCondition
    gridSnapshot: string
    // Paths identify selectors even in nested any_of alternatives.
    targetBlockIds: Record<string, string>
  }
  importedBlockSnapshots?: Record<string, string>
  targetMatches?: Record<string, PhysicalMatch>
  activeTool: string | null
  activePhase: 'start' | 'win'
  selectedBlockId: string | null
  winDescription: string
  allowShuffle: boolean
  removableBlocks: string[]
}

export const EDITOR_BOARD_MIN_SIZE = BOARD_MIN_SIZE
export const EDITOR_BOARD_MAX_SIZE = BOARD_MAX_SIZE
export const EDITOR_CELL_SIZE = 40
export const FIXED_BLOCK_FALLBACK_COLOR = '#8a6f62'

const BLOCK_COLORS = [
  '#f2542d',
  '#0e9594',
  '#127475',
  '#f5dfbb',
  '#562c2c',
  '#d96b52',
  '#6faeab',
  '#94584d',
  FIXED_BLOCK_FALLBACK_COLOR,
  '#000000',
  '#ffffff',
  '#ff0000',
  '#0000ff',
  '#008000',
]

const BACKGROUND_COLOR = 'background'

function indexToBlockId(n: number): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  let result = ''
  n += 1
  while (n > 0) {
    n--
    result = letters[n % 26] + result
    n = Math.floor(n / 26)
  }
  return result
}

function makeGrid(h: number, w: number, fill: string): CellValue[][] {
  return Array.from({ length: h }, () => Array(w).fill(fill))
}

export function defaultVisualState(): VisualState {
  return {
    title: 'My Puzzle',
    puzzleId: 'my-puzzle',
    source: '',
    difficulty: 2,
    minMoves: '',
    width: 5,
    height: 4,
    startGrid: makeGrid(4, 5, ''),
    winGrid: makeGrid(4, 5, '?'),
    blocks: [],
    winType: 'position',
    activeTool: null,
    activePhase: 'start',
    selectedBlockId: null,
    winDescription: '',
    allowShuffle: false,
    removableBlocks: [],
  }
}

export function visualStateToPuzzleJSON(state: VisualState): PuzzleJSON {
  const { puzzleId, minMoves, width, height, startGrid, winGrid, blocks, winType, winDescription, allowShuffle, removableBlocks } = state

  const setup_options: SetupOptions | undefined =
    (allowShuffle || removableBlocks.length > 0)
      ? {
          ...(allowShuffle ? { allow_shuffle: true } : {}),
          ...(removableBlocks.length > 0 ? { removable_blocks: removableBlocks } : {}),
        }
      : undefined

  const blockCells: Record<string, [number, number][]> = {}
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const v = startGrid[r][c]
      if (v !== '') {
        ;(blockCells[v] ??= []).push([c, r])
      }
    }
  }

  const puzzleBlocks: PuzzleBlock[] = []
  for (const block of blocks) {
    const cells = blockCells[block.id] ?? []
    if (cells.length === 0) continue
    puzzleBlocks.push({
      id: block.id,
      movable: block.movable,
      ...(block.movement ? { movement: block.movement } : {}),
      appearance: buildAppearance(block),
      cells,
    })
  }

  const blockUnchanged = (id: string) => {
    const block = blocks.find((candidate) => candidate.id === id)
    return !!block && (blockCells[id]?.length ?? 0) > 0 &&
      state.importedBlockSnapshots?.[id] === blockSnapshot(block, blockCells[id])
  }
  const currentMatch = (id: string, original?: PhysicalMatch): PhysicalMatch => {
    if (original && blockUnchanged(id)) return original
    const match = buildWinMatchForBlock(id, blockCells, blocks)
    return original?.shape && blockCells[id]?.length
      ? { ...match, shape: normalizeShapeCells(blockCells[id]) }
      : match
  }
  const refreshImported = (condition: WinCondition, path = ''): WinCondition => {
    if (condition.type === 'any_of') {
      return { ...condition, conditions: condition.conditions.map((child, index) => refreshImported(child, `${path}/${index}`)) }
    }
    if (condition.type === 'description_only') return condition
    return {
      ...condition,
      positions: condition.positions.map((position, index) => {
        const id = state.importedWin?.targetBlockIds[`${path}/${index}`]
        return id ? { ...position, match: currentMatch(id, position.match) } : position
      }),
    }
  }

  let win_condition: WinCondition
  if (state.importedWin && winType === state.importedWin.condition.type &&
      (winType === 'any_of' || JSON.stringify(winGrid) === state.importedWin.gridSnapshot)) {
    win_condition = refreshImported(state.importedWin.condition)
  } else if (winType === 'any_of') {
    throw new Error('Any-of win conditions cannot be authored visually')
  } else if (winType === 'description_only') {
    win_condition = { type: 'description_only' }
  } else {
    const positions: PositionTarget[] = []
    const seen = new Set<string>()
    for (let r = 0; r < height; r++) {
      for (let c = 0; c < width; c++) {
        const v = winGrid[r][c]
        if (v !== '' && v !== '?' && !seen.has(v)) {
          seen.add(v)
          const targetCells: [number, number][] = []
          for (let rr = 0; rr < height; rr++) {
            for (let cc = 0; cc < width; cc++) {
              if (winGrid[rr][cc] === v) targetCells.push([cc, rr])
            }
          }
          positions.push({
            match: currentMatch(v, state.targetMatches?.[v]),
            col: Math.min(...targetCells.map(([cc]) => cc)),
            row: Math.min(...targetCells.map(([, rr]) => rr)),
          })
        }
      }
    }

    if (winType === 'adjacency' && positions.length > 0) {
      const minCol = Math.min(...positions.map((pos) => pos.col))
      const minRow = Math.min(...positions.map((pos) => pos.row))
      win_condition = {
        type: 'adjacency',
        positions: positions.map((pos) => ({ ...pos, col: pos.col - minCol, row: pos.row - minRow })),
      }
    } else if (positions.length === 0) {
      const fallbackBlock = blocks[0]?.id
      win_condition = {
        type: 'position',
        positions: [{
          match: fallbackBlock ? buildWinMatchForBlock(fallbackBlock, blockCells, blocks) : { appearance: { type: 'plain', color: BLOCK_COLORS[0] } },
          col: 0,
          row: 0,
        }],
      }
    } else {
      win_condition = { type: 'position', positions }
    }
  }

  return {
    id: puzzleId || 'my-puzzle',
    ...(minMoves.trim() ? { min_moves: Number(minMoves) } : {}),
    board: { width, height },
    blocks: puzzleBlocks,
    win_condition,
    ...(winDescription.trim() ? { win_description: winDescription.trim() } : {}),
    ...(setup_options ? { setup_options } : {}),
  }
}

export function visualStateToPuzzleMetadata(state: VisualState): PuzzleMetadata {
  return normalizeCustomMetadata({
    title: state.title,
    source: state.source,
    difficulty: state.difficulty,
    group_id: CUSTOM_GROUP_ID,
    group_title: CUSTOM_GROUP_TITLE,
  }, 'My Puzzle')
}

export function puzzleJSONToVisualState(puzzle: PlayablePuzzle): Partial<VisualState> {
  assertPuzzleResourceLimits(puzzle)
  const { width, height } = puzzle.board
  const startGrid = makeGrid(height, width, '')
  const winGrid = makeGrid(height, width, '?')
  const blocks: BlockConfig[] = []

  for (const blk of puzzle.blocks) {
    let vid = blk.id
    if (!vid) {
      for (let i = 0; ; i++) {
        vid = indexToBlockId(i)
        break
      }
    }

    for (const [col, row] of blk.cells) {
      if (row < height && col < width) startGrid[row][col] = vid
    }

    blocks.push({
      id: vid,
      appearanceType: blk.appearance.type,
      color: blk.appearance.color || BLOCK_COLORS[blocks.length % BLOCK_COLORS.length],
      movable: blk.movable,
      ...(blk.movement ? { movement: blk.movement } : {}),
      appearanceValue: 'value' in blk.appearance ? blk.appearance.value : '',
      textColor: blk.appearance.type === 'text' ? (blk.appearance.text_color ?? 'white') : 'white',
    })
  }

  const wc = puzzle.win_condition
  let winType: WinType = 'position'
  const usedSlotIds = new Set<string>()
  const targetMatches: Record<string, PhysicalMatch> = {}

  if (wc.type === 'any_of') {
    winType = 'any_of'
  } else if (wc.type === 'adjacency') {
    winType = 'adjacency'
    for (const pos of wc.positions) {
      const slotId = pickTargetSlotId(puzzle, blocks, pos.match, usedSlotIds)
      const origBlk = puzzle.blocks.find((b) => b.id === slotId) ?? puzzle.blocks[0]
      if (!origBlk) continue
      const vid2 = mapOriginalBlockIdToVisualId(puzzle, startGrid, blocks, slotId)
      usedSlotIds.add(slotId)
      targetMatches[vid2] = pos.match
      const minCol = Math.min(...origBlk.cells.map(([c]) => c))
      const minRow = Math.min(...origBlk.cells.map(([, r]) => r))
      for (const [col, row] of origBlk.cells) {
        const wc2 = pos.col + (col - minCol)
        const wr = pos.row + (row - minRow)
        if (wr >= 0 && wr < height && wc2 >= 0 && wc2 < width) winGrid[wr][wc2] = vid2
      }
    }
  } else if (wc.type === 'description_only') {
    winType = 'description_only'
  } else if (wc.type === 'position') {
    for (const pos of wc.positions) {
      const slotId = pickTargetSlotId(puzzle, blocks, pos.match, usedSlotIds)
      const origBlk = puzzle.blocks.find((b) => b.id === slotId) ?? puzzle.blocks[0]
      if (!origBlk) continue
      const vid2 = mapOriginalBlockIdToVisualId(puzzle, startGrid, blocks, slotId)
      usedSlotIds.add(slotId)
      targetMatches[vid2] = pos.match

      const minCol = Math.min(...origBlk.cells.map(([c]) => c))
      const minRow = Math.min(...origBlk.cells.map(([, r]) => r))
      for (const [col, row] of origBlk.cells) {
        const wc2 = pos.col + (col - minCol)
        const wr = pos.row + (row - minRow)
        if (wr >= 0 && wr < height && wc2 >= 0 && wc2 < width) {
          winGrid[wr][wc2] = vid2
        }
      }
    }
  }

  const firstBlock = blocks[0]?.id ?? ''
  return {
    title: puzzle.title ?? puzzle.id,
    puzzleId: puzzle.id,
    source: puzzle.source ?? '',
    difficulty: puzzle.difficulty ?? 2,
    minMoves: puzzle.min_moves != null ? String(puzzle.min_moves) : '',
    width,
    height,
    startGrid,
    winGrid,
    blocks,
    winType,
    importedWin: { condition: wc, gridSnapshot: JSON.stringify(winGrid), targetBlockIds: importedTargetBlockIds(puzzle, blocks) },
    importedBlockSnapshots: Object.fromEntries(blocks.map((block) => [
      block.id,
      blockSnapshot(block, cellsForBlockInGrid(startGrid, block.id).map(({ col, row }) => [col, row])),
    ])),
    targetMatches,
    activeTool: firstBlock || 'erase',
    activePhase: 'start',
    selectedBlockId: null,
    winDescription: puzzle.win_description ?? '',
    allowShuffle: puzzle.setup_options?.allow_shuffle ?? false,
    removableBlocks: puzzle.setup_options?.removable_blocks ?? [],
  }
}

function buildAppearance(block: BlockConfig): PuzzleBlock['appearance'] {
  switch (block.appearanceType) {
    case 'text':
      return {
        type: 'text',
        color: block.color,
        value: block.appearanceValue,
        ...(block.textColor === 'black' ? { text_color: 'black' as const } : {}),
      }
    case 'svg':
      return {
        type: 'svg',
        color: block.color,
        value: block.appearanceValue,
      }
    default:
      return {
        type: 'plain',
        color: block.color,
      }
  }
}

function blockSnapshot(block: BlockConfig, cells: [number, number][]): string {
  return JSON.stringify({
    appearance: canonicalizeAppearance(buildAppearance(block)),
    shape: normalizeShapeCells(cells),
  })
}

function importedTargetBlockIds(puzzle: PuzzleJSON, blocks: BlockConfig[]): Record<string, string> {
  const ids: Record<string, string> = {}
  function visit(condition: WinCondition, path = '') {
    if (condition.type === 'any_of') {
      condition.conditions.forEach((child, index) => visit(child, `${path}/${index}`))
    } else if (condition.type !== 'description_only') {
      const used = new Set<string>()
      condition.positions.forEach((position, index) => {
        const id = pickTargetSlotId(puzzle, blocks, position.match, used)
        used.add(id)
        ids[`${path}/${index}`] = id
      })
    }
  }
  visit(puzzle.win_condition)
  return ids
}

function findBlockConfig(blocks: BlockConfig[], id: string): BlockConfig | undefined {
  return blocks.find((block) => block.id === id)
}

function buildWinMatchForBlock(
  slotId: string,
  blockCells: Record<string, [number, number][]>,
  blocks: BlockConfig[],
): PhysicalMatch {
  const slotBlock = findBlockConfig(blocks, slotId)
  if (!slotBlock) return { appearance: { type: 'plain', color: BLOCK_COLORS[0] } }

  const slotAppearance = canonicalizeAppearance(buildAppearance(slotBlock))
  const slotShape = normalizeShapeCells(blockCells[slotId] ?? [])
  const shapeNeeded = blocks.some((block) => {
    if (block.id === slotId) return false
    if (JSON.stringify(canonicalizeAppearance(buildAppearance(block))) !== JSON.stringify(slotAppearance)) return false
    return JSON.stringify(normalizeShapeCells(blockCells[block.id] ?? [])) !== JSON.stringify(slotShape)
  })

  return {
    appearance: slotAppearance,
    ...(shapeNeeded && slotShape.length > 0 ? { shape: slotShape } : {}),
  }
}

function pickTargetSlotId(
  puzzle: PuzzleJSON,
  blocks: BlockConfig[],
  match: PhysicalMatch,
  usedSlotIds: Set<string>,
): string {
  const candidate = puzzle.blocks.find((block) => {
    if (usedSlotIds.has(block.id)) return false
    return blockMatchesPhysicalMatch(block, match)
  })
  return candidate?.id ?? blocks.find((block) => !usedSlotIds.has(block.id))?.id ?? blocks[0]?.id ?? 'A'
}

export function usedTargetIds(state: VisualState): string[] {
  if (state.winType !== 'position') return []
  const ids = new Set<string>()
  for (const row of state.winGrid) {
    for (const cell of row) {
      if (cell !== '' && cell !== '?') ids.add(cell)
    }
  }
  return [...ids]
}

function mapOriginalBlockIdToVisualId(puzzle: PuzzleJSON, startGrid: CellValue[][], blocks: BlockConfig[], originalId: string): string {
  const origBlk = puzzle.blocks.find((b) => b.id === originalId)
  if (!origBlk) return originalId
  const visIdx = blocks.findIndex((b) =>
    origBlk.cells.length > 0 && startGrid[origBlk.cells[0][1]]?.[origBlk.cells[0][0]] === b.id,
  )
  return visIdx >= 0 ? blocks[visIdx].id : originalId
}

export function nextBlockId(blocks: BlockConfig[]): string {
  const used = new Set(blocks.map((b) => b.id))
  for (let i = 0; ; i++) {
    const id = indexToBlockId(i)
    if (!used.has(id)) return id
  }
}

export function cellsForBlockInGrid(grid: CellValue[][], blockId: string): { col: number; row: number }[] {
  const cells: { col: number; row: number }[] = []
  for (let row = 0; row < grid.length; row++) {
    for (let col = 0; col < (grid[row]?.length ?? 0); col++) {
      if (grid[row][col] === blockId) cells.push({ col, row })
    }
  }
  return cells
}

export function removeBlockFromVisualState(state: VisualState, id: string): VisualState {
  const newBlocks = state.blocks.filter((block) => block.id !== id)
  const newStartGrid = state.startGrid.map((row) => row.map((cell) => (cell === id ? '' : cell)))
  const newWinGrid = state.winGrid.map((row) => row.map((cell) => (cell === id ? '?' : cell)))
  const nextTool = newBlocks[0]?.id ?? 'erase'
  return {
    ...state,
    blocks: newBlocks,
    startGrid: newStartGrid,
    winGrid: newWinGrid,
    activeTool: nextTool,
    selectedBlockId: null,
    removableBlocks: state.removableBlocks.filter((rid) => rid !== id),
    targetMatches: Object.fromEntries(Object.entries(state.targetMatches ?? {}).filter(([blockId]) => blockId !== id)),
    importedBlockSnapshots: Object.fromEntries(Object.entries(state.importedBlockSnapshots ?? {}).filter(([blockId]) => blockId !== id)),
    // The visual grid now owns ordinary goals. Keep any_of alternatives, but
    // detach deleted IDs so a newly created block cannot inherit their selectors.
    importedWin: state.importedWin?.condition.type === 'any_of'
      ? { ...state.importedWin, targetBlockIds: Object.fromEntries(Object.entries(state.importedWin.targetBlockIds).filter(([, blockId]) => blockId !== id)) }
      : state.importedWin && Object.values(state.importedWin.targetBlockIds).includes(id)
        ? undefined
        : state.importedWin,
  }
}

export function blockDisplayValue(block: BlockConfig): string {
  if (block.appearanceType === 'text' && block.appearanceValue.trim()) return block.appearanceValue
  if (block.appearanceType === 'svg') return 'SVG'
  return block.id
}

export function toggleEraseTool(activeTool: VisualState['activeTool']): VisualState['activeTool'] {
  return activeTool === 'erase' ? null : 'erase'
}

export function clearedWinGrid(state: VisualState): VisualState['winGrid'] {
  return Array.from({ length: state.height }, () => Array.from({ length: state.width }, () => '?'))
}

export { BACKGROUND_COLOR, BLOCK_COLORS }
