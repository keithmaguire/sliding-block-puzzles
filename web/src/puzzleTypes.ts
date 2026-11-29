// Puzzle JSON format types (mirrors the Go loader's puzzleJSON struct).
import { sanitizeSvgFragment } from './svgSafety'
import { isSafePuzzleColor } from './colorSafety'
import { assertPuzzleResourceLimits } from './puzzleLimits'

export type PuzzleTextColor = 'white' | 'black'
export type PuzzleAppearanceType = 'plain' | 'text' | 'svg'

export interface PuzzlePlainAppearance {
  type: 'plain'
  color: string
}

export interface PuzzleTextAppearance {
  type: 'text'
  color: string
  value: string
  text_color?: PuzzleTextColor
}

export interface PuzzleSvgAppearance {
  type: 'svg'
  color: string
  value: string
}

export type PuzzleAppearance = PuzzlePlainAppearance | PuzzleTextAppearance | PuzzleSvgAppearance
export type PuzzleDecoratedAppearance = PuzzleTextAppearance | PuzzleSvgAppearance

export type PuzzleMovement = 'vertical' | 'horizontal'

export interface PuzzleBlock {
  id: string
  movable: boolean
  movement?: PuzzleMovement
  cells: [number, number][]
  appearance: PuzzleAppearance
}

export interface PuzzleAppearanceCriteria {
  type?: PuzzleAppearanceType
  color?: string
  value?: string
  text_color?: PuzzleTextColor
}

export interface PhysicalMatch {
  appearance?: PuzzleAppearanceCriteria
  shape?: [number, number][]
}

export interface PositionTarget {
  match: PhysicalMatch
  col: number
  row: number
}

export type WinCondition =
  | { type: 'position'; positions: PositionTarget[] }
  | { type: 'adjacency'; positions: PositionTarget[] }
  | { type: 'any_of'; conditions: WinCondition[] }
  | { type: 'description_only' }

// ── Puzzle index types ────────────────────────────────────────────────────────

export interface IndexEntry {
  id: string
  file: string
  title: string
  source: string
  difficulty: number
  group_id: string
  min_moves?: number
}

export interface IndexGroupDefinition {
  id: string
  title: string
}

export interface IndexRegistries {
  difficulties: number[]
  groups: IndexGroupDefinition[]
}

export interface PuzzleIndex {
  version: 3
  registries: IndexRegistries
  puzzles: IndexEntry[]
}

export interface PuzzleGroup {
  id: string
  title: string
  items: IndexEntry[]
}

export function groupIndexPuzzles(index: PuzzleIndex): PuzzleGroup[] {
  const groups = new Map<string, PuzzleGroup>(
    index.registries.groups.map((group) => [group.id, { ...group, items: [] }]),
  )

  for (const puzzle of index.puzzles) {
    const group = groups.get(puzzle.group_id)
    if (!group) {
      throw new Error(`index.json references unknown group_id "${puzzle.group_id}" for puzzle "${puzzle.id}"`)
    }
    group.items.push(puzzle)
  }

  return [...groups.values()]
    .filter((group) => group.items.length > 0)
    .map((group) => ({
      ...group,
      items: [...group.items].sort((a, b) => (
        a.title === b.title
          ? a.id.localeCompare(b.id)
          : a.title.localeCompare(b.title)
      )),
    }))
    .sort((a, b) => (
      a.title === b.title
        ? a.id.localeCompare(b.id)
        : a.title.localeCompare(b.title)
    ))
}

export interface SetupOptions {
  allow_shuffle?: boolean
  removable_blocks?: string[]
  [key: string]: unknown
}

export interface PuzzleMetadata {
  title: string
  source: string
  difficulty: number
  group_id: string
  group_title?: string
}

export interface PuzzleCatalogMetadata {
  title: string
  source: string
  difficulty: number
}

export interface CustomPuzzleRecord {
  puzzle: PuzzleJSON
  metadata: PuzzleMetadata
}

/** Serialized PuzzleJSON structure. */
export interface PuzzleJSON {
  id: string
  min_moves?: number
  board: { width: number; height: number }
  blocks: PuzzleBlock[]
  win_condition: WinCondition
  win_description?: string
  setup_options?: SetupOptions
}

export type PlayablePuzzle = PuzzleJSON & Partial<PuzzleCatalogMetadata>

// Derived meta for the Board component — keyed by block ID.
export interface BlockMeta {
  color: string
  movable: boolean
  appearance?: PuzzleDecoratedAppearance | null
}

export function resolveBlockColor(color: string): string {
  return color === 'background' ? 'var(--frame-bg)' : isSafePuzzleColor(color) ? color : '#808080'
}

export function buildBlockMeta(puzzle: PuzzleJSON): Record<string, BlockMeta> {
  const meta: Record<string, BlockMeta> = {}
  for (const block of puzzle.blocks) {
    meta[block.id] = {
      color: block.appearance.color,
      movable: block.movable,
      appearance: block.appearance.type === 'plain' ? null : block.appearance,
    }
  }
  return meta
}

export function normalizeShapeCells(cells: [number, number][]): [number, number][] {
  if (cells.length === 0) return []
  let minCol = cells[0][0]
  let minRow = cells[0][1]
  for (const [col, row] of cells) {
    if (col < minCol) minCol = col
    if (row < minRow) minRow = row
  }
  return cells
    .map(([col, row]) => [col - minCol, row - minRow] as [number, number])
    .sort((a, b) => (a[1] === b[1] ? a[0] - b[0] : a[1] - b[1]))
}

function sameShape(a: [number, number][], b: [number, number][]): boolean {
  return a.length === b.length && a.every((cell, index) => cell[0] === b[index]?.[0] && cell[1] === b[index]?.[1])
}

export function canonicalizeAppearance(appearance: PuzzleAppearance): PuzzleAppearance {
  if (appearance.type !== 'text') return appearance
  return { ...appearance, text_color: appearance.text_color ?? 'white' }
}

export function canonicalizeAppearanceCriteria(criteria: PuzzleAppearanceCriteria): PuzzleAppearanceCriteria {
  if (criteria.type !== 'text') return criteria
  return { ...criteria, text_color: criteria.text_color ?? 'white' }
}

export function blockMatchesPhysicalMatch(block: PuzzleBlock, match: PhysicalMatch): boolean {
  if (match.appearance) {
    const criteria = canonicalizeAppearanceCriteria(match.appearance)
    const appearance = canonicalizeAppearance(block.appearance)
    if (criteria.type != null && appearance.type !== criteria.type) return false
    if (criteria.color != null && appearance.color !== criteria.color) return false
    if (criteria.value != null) {
      if (!('value' in appearance) || appearance.value !== criteria.value) return false
    }
    if (criteria.text_color != null) {
      if (appearance.type !== 'text' || appearance.text_color !== criteria.text_color) return false
    }
  }

  if (match.shape) {
    if (!sameShape(normalizeShapeCells(block.cells), normalizeShapeCells(match.shape))) return false
  }

  return true
}

export function puzzleHasShapeVariation(blocks: PuzzleBlock[]): boolean {
  const shapes = new Set(
    blocks
      .filter((block) => block.cells.length > 0)
      .map((block) => JSON.stringify(normalizeShapeCells(block.cells))),
  )
  return shapes.size > 1
}

export function getSupportedSetupOptions(puzzle: PuzzleJSON): SetupOptions | undefined {
  const opts = puzzle.setup_options
  if (!opts) return undefined

  const blockIds = new Set(puzzle.blocks.map((block) => block.id))
  const removable = [...new Set(opts.removable_blocks ?? [])].filter((id) => blockIds.has(id))

  const supported: SetupOptions = {}
  if (opts.allow_shuffle) supported.allow_shuffle = true
  if (removable.length > 0) supported.removable_blocks = removable

  return Object.keys(supported).length > 0 ? supported : undefined
}

export function normalizePuzzleJSONInput(input: unknown): PuzzleJSON {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Imported JSON must be a puzzle object')
  }

  const raw = input as PuzzleJSON & Record<string, unknown>
  assertAllowedKeys(
    raw,
    ['id', 'min_moves', 'board', 'blocks', 'win_condition', 'win_description', 'setup_options'],
    'root object',
  )

  if (typeof raw.id !== 'string' || raw.id.trim() === '') {
    throw new Error('Puzzle JSON is missing a valid id')
  }
  if (!raw.board || typeof raw.board !== 'object' || Array.isArray(raw.board)) {
    throw new Error('Puzzle JSON is missing a valid board')
  }
  assertPuzzleResourceLimits(input)
  const { width, height } = raw.board
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2) {
    throw new Error('Puzzle JSON board width and height must be integers >= 2')
  }
  if (!Array.isArray(raw.blocks)) {
    throw new Error('Puzzle JSON is missing a valid blocks array')
  }
  if (!raw.win_condition || typeof raw.win_condition !== 'object' || Array.isArray(raw.win_condition)) {
    throw new Error('Puzzle JSON is missing win_condition')
  }

  const blockIds = new Set<string>()
  const occupied = new Set<string>()
  for (const block of raw.blocks as unknown[]) {
    validateBlock(block, width, height, blockIds, occupied)
  }
  validateWinCondition(raw.win_condition as Record<string, unknown>, true)

  return {
    id: raw.id,
    ...(typeof raw.min_moves === 'number' ? { min_moves: raw.min_moves } : {}),
    board: raw.board as PuzzleJSON['board'],
    blocks: raw.blocks as PuzzleJSON['blocks'],
    win_condition: raw.win_condition as PuzzleJSON['win_condition'],
    ...(typeof raw.win_description === 'string' ? { win_description: raw.win_description } : {}),
    ...(raw.setup_options && typeof raw.setup_options === 'object' && !Array.isArray(raw.setup_options)
      ? { setup_options: raw.setup_options as SetupOptions }
      : {}),
  }
}

function validateBlock(block: unknown, width: number, height: number, blockIds: Set<string>, occupied: Set<string>) {
  if (!block || typeof block !== 'object' || Array.isArray(block)) {
    throw new Error('Puzzle JSON blocks must be objects')
  }
  const blockObj = block as Record<string, unknown>
  assertAllowedKeys(blockObj, ['id', 'movable', 'movement', 'cells', 'appearance'], 'block')
  if (typeof blockObj.id !== 'string' || blockObj.id.trim() === '') {
    throw new Error('Puzzle JSON block id must be a non-empty string')
  }
  if (blockIds.has(blockObj.id)) {
    throw new Error(`Puzzle JSON duplicate block id "${blockObj.id}"`)
  }
  blockIds.add(blockObj.id)
  if ('movement' in blockObj && blockObj.movement !== 'vertical' && blockObj.movement !== 'horizontal') {
    throw new Error('Puzzle JSON block movement must be vertical or horizontal')
  }
  if (!Array.isArray(blockObj.cells) || blockObj.cells.length === 0) {
    throw new Error('Puzzle JSON block cells must be a non-empty array')
  }
  for (const cell of blockObj.cells) {
    if (!Array.isArray(cell) || cell.length !== 2 || !Number.isInteger(cell[0]) || !Number.isInteger(cell[1])) {
      throw new Error('Puzzle JSON block cells must contain exactly two integers')
    }
    const [col, row] = cell as [number, number]
    if (col < 0 || col >= width || row < 0 || row >= height) {
      throw new Error(`Puzzle JSON block "${blockObj.id}" cell is outside board bounds`)
    }
    const key = `${col},${row}`
    if (occupied.has(key)) {
      throw new Error(`Puzzle JSON duplicate or overlapping block cell (${col},${row})`)
    }
    occupied.add(key)
  }
  const appearance = blockObj.appearance
  if (!appearance || typeof appearance !== 'object' || Array.isArray(appearance)) {
    throw new Error('Puzzle JSON block appearance must be an object')
  }
  const appearanceObj = appearance as Record<string, unknown>
  assertAllowedKeys(appearanceObj, ['type', 'color', 'value', 'text_color'], 'block appearance')
  if (!isSafePuzzleColor(appearanceObj.color)) {
    throw new Error('Puzzle JSON appearance.color must be a safe CSS color or background')
  }
  switch (appearanceObj.type) {
    case 'plain':
      if ('value' in appearanceObj) {
        throw new Error('Puzzle JSON plain appearance must not include value')
      }
      if ('text_color' in appearanceObj) {
        throw new Error('Puzzle JSON plain appearance must not include text_color')
      }
      break
    case 'text': {
      if (typeof appearanceObj.value !== 'string' || appearanceObj.value === '') {
        throw new Error('Puzzle JSON text appearance must include value')
      }
      const textColor = appearanceObj.text_color
      if (textColor != null && textColor !== 'white' && textColor !== 'black') {
        throw new Error('Puzzle JSON text appearance must use text_color "white" or "black"')
      }
      break
    }
    case 'svg':
      if (typeof appearanceObj.value !== 'string' || appearanceObj.value === '') {
        throw new Error('Puzzle JSON svg appearance must include value')
      }
      if (sanitizeSvgFragment(appearanceObj.value) == null) {
        throw new Error('Puzzle JSON svg appearance value must be a safe SVG shape fragment')
      }
      if ('text_color' in appearanceObj) {
        throw new Error('Puzzle JSON svg appearance must not include text_color')
      }
      break
    default:
      throw new Error('Puzzle JSON appearance.type must be plain, text, or svg')
  }
}

function validateWinCondition(raw: Record<string, unknown>, allowAnyOf: boolean) {
  switch (raw.type) {
    case 'position': {
      assertAllowedKeys(raw, ['type', 'positions'], 'position win_condition')
      const positions = raw.positions
      if (!Array.isArray(positions) || positions.length === 0) {
        throw new Error('Puzzle JSON position must include non-empty positions')
      }
      for (const position of positions) validateTarget(position)
      break
    }
    case 'adjacency':
      assertAllowedKeys(raw, ['type', 'positions'], 'adjacency win_condition')
      if (!Array.isArray(raw.positions) || raw.positions.length < 2) {
        throw new Error('Puzzle JSON adjacency must include at least two positions')
      }
      for (const position of raw.positions) validateTarget(position)
      break
    case 'description_only':
      assertAllowedKeys(raw, ['type'], 'description_only win_condition')
      break
    case 'any_of': {
      assertAllowedKeys(raw, ['type', 'conditions'], 'any_of win_condition')
      if (!allowAnyOf) {
        throw new Error('Puzzle JSON nested any_of win conditions are not supported')
      }
      const conditions = raw.conditions
      if (!Array.isArray(conditions) || conditions.length === 0) {
        throw new Error('Puzzle JSON any_of must include non-empty conditions')
      }
      for (const condition of conditions) {
        if (!condition || typeof condition !== 'object' || Array.isArray(condition)) {
          throw new Error('Puzzle JSON any_of conditions must be objects')
        }
        validateWinCondition(condition as Record<string, unknown>, false)
      }
      break
    }
    default:
      throw new Error('Puzzle JSON win_condition type is invalid')
  }
}

function validateTarget(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Puzzle JSON target must be an object')
  }
  const target = raw as Record<string, unknown>
  assertAllowedKeys(target, ['match', 'col', 'row'], 'position target')
  if (!('match' in target) || !target.match || typeof target.match !== 'object' || Array.isArray(target.match)) {
    throw new Error('Puzzle JSON position targets must include match')
  }
  validatePhysicalMatch(target.match as Record<string, unknown>)
  if (typeof target.col !== 'number' || typeof target.row !== 'number') {
    throw new Error('Puzzle JSON position targets must include numeric col and row')
  }
}

function validatePhysicalMatch(raw: Record<string, unknown>) {
  assertAllowedKeys(raw, ['appearance', 'shape'], 'match')

  const appearance = raw.appearance
  const shape = raw.shape
  if (appearance == null && shape == null) {
    throw new Error('Puzzle JSON match must include appearance and/or shape')
  }

  if (appearance != null) validateAppearanceCriteria(appearance)
  if (shape != null) {
    if (!Array.isArray(shape) || shape.length === 0) {
      throw new Error('Puzzle JSON match.shape must be a non-empty array')
    }
  }
}

function validateAppearanceCriteria(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Puzzle JSON match.appearance must be an object')
  }

  const appearance = raw as Record<string, unknown>
  assertAllowedKeys(appearance, ['type', 'color', 'value', 'text_color'], 'match.appearance')
  if (Object.keys(appearance).length === 0) {
    throw new Error('Puzzle JSON match.appearance must include at least one field')
  }

  if (appearance.type != null && appearance.type !== 'plain' && appearance.type !== 'text' && appearance.type !== 'svg') {
    throw new Error('Puzzle JSON match.appearance.type must be plain, text, or svg')
  }
  if (appearance.color != null && !isSafePuzzleColor(appearance.color)) {
    throw new Error('Puzzle JSON match.appearance.color must be a safe CSS color or background')
  }
  if (appearance.value != null && (typeof appearance.value !== 'string' || appearance.value === '')) {
    throw new Error('Puzzle JSON match.appearance.value must be a non-empty string')
  }
  if (appearance.text_color != null && appearance.text_color !== 'white' && appearance.text_color !== 'black') {
    throw new Error('Puzzle JSON match.appearance.text_color must be white or black')
  }
  if (appearance.type === 'plain' && ('value' in appearance || 'text_color' in appearance)) {
    throw new Error('Puzzle JSON plain match.appearance must not include value or text_color')
  }
  if (appearance.type === 'svg' && 'text_color' in appearance) {
    throw new Error('Puzzle JSON svg match.appearance must not include text_color')
  }
}

function assertAllowedKeys(raw: Record<string, unknown>, allowed: string[], context: string) {
  const allowedSet = new Set(allowed)
  for (const key of Object.keys(raw)) {
    if (!allowedSet.has(key)) {
      throw new Error(`Puzzle JSON ${context} contains unknown field "${key}"`)
    }
  }
}
