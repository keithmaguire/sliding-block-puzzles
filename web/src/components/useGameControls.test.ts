import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PuzzleApi, WasmBlock } from '../wasm'
import { useGameControls } from './useGameControls'

// No DOM renderer is installed. Exercise the real hook and window listeners
// with persistent hook slots, dependency-aware effect cleanup, and StrictMode-
// style updater/effect replay. This is not mounted React/DOM coverage.
const driver = vi.hoisted(() => ({
  slots: [] as { value?: unknown; deps?: unknown[]; cleanup?: () => void }[],
  cursor: 0,
  pending: [] as (() => void)[],
  replayEffects: true,
}))
vi.mock('react', async (importOriginal) => {
  const same = (a: unknown[] | undefined, b: unknown[]) => a?.length === b.length && a.every((v, i) => Object.is(v, b[i]))
  return {
    ...await importOriginal<typeof import('react')>(),
    useState: <T,>(initial: T) => {
      const i = driver.cursor++
      const slot = driver.slots[i] ??= { value: initial }
      return [slot.value, (next: T | ((old: T) => T)) => {
        if (typeof next === 'function') {
          const update = next as (old: T) => T
          update(slot.value as T) // React may discard an updater evaluation.
          slot.value = update(slot.value as T)
        } else slot.value = next
      }]
    },
    useRef: <T,>(initial: T) => {
      const slot = driver.slots[driver.cursor++] ??= { value: { current: initial } }
      return slot.value
    },
    useCallback: <T,>(callback: T, deps: unknown[]) => {
      const i = driver.cursor++
      if (!same(driver.slots[i]?.deps, deps)) driver.slots[i] = { value: callback, deps }
      return driver.slots[i].value
    },
    useEffect: (effect: () => (() => void) | void, deps: unknown[]) => {
      const i = driver.cursor++
      const old = driver.slots[i]
      if (same(old?.deps, deps)) return
      const slot: (typeof driver.slots)[number] = { deps }
      driver.slots[i] = slot
      driver.pending.push(() => {
        old?.cleanup?.()
        slot.cleanup = effect() || undefined
        if (!old && driver.replayEffects) {
          slot.cleanup?.()
          slot.cleanup = effect() || undefined
        }
      })
    },
  }
})

const blocks: Record<string, WasmBlock> = {
  wall: { cells: [{ col: 0, row: 0 }] },
  left: { cells: [{ col: 0, row: 2 }] },
  right: { cells: [{ col: 4, row: 2 }] },
  top: { cells: [{ col: 2, row: 0 }] },
  bottom: { cells: [{ col: 2, row: 4 }] },
}
let target: EventTarget
function key(name: string, shiftKey = false, repeat = false) {
  const event = new Event('keydown', { cancelable: true })
  Object.assign(event, { key: name, shiftKey, repeat })
  target.dispatchEvent(event)
  return event
}
function setup(initialActive = true, initialBlocks = blocks, board = { width: 5, height: 5 }) {
  const tryMove = vi.fn(() => ({ ok: true, blocks: initialBlocks, moveCount: 1, won: false }))
  const onChange = vi.fn()
  const api = { tryMove } as unknown as PuzzleApi
  let active = initialActive
  let currentBlocks = initialBlocks
  let controls: ReturnType<typeof useGameControls>
  function render() {
    driver.cursor = 0
    // Intentional direct invocation by the minimal hook driver above.
    // eslint-disable-next-line react-hooks/rules-of-hooks
    controls = useGameControls(api, onChange, currentBlocks, new Set(Object.keys(currentBlocks).filter(id => id !== 'wall')), board, active)
    driver.pending.splice(0).forEach(effect => effect())
    return controls
  }
  render()
  return {
    render, tryMove, onChange,
    activate(value: boolean) { active = value; return render() },
    replaceBlocks(value: Record<string, WasmBlock>) { currentBlocks = value; return render() },
  }
}

beforeEach(() => {
  driver.slots = []
  driver.cursor = 0
  driver.pending = []
  target = new EventTarget()
  vi.stubGlobal('window', target)
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { callback(); return 1 })
})
afterEach(() => {
  driver.slots.forEach(slot => slot.cleanup?.())
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('useGameControls keyboard behavior', () => {
  it.each([
    ['ArrowRight', 'left'], ['ArrowLeft', 'right'],
    ['ArrowDown', 'top'], ['ArrowUp', 'bottom'],
  ])('initial %s selects the opposite-edge movable block', (arrow, expected) => {
    const game = setup()
    key(arrow, true)
    expect(game.render().selectedBlock).toBe(expected)
    expect(game.tryMove).not.toHaveBeenCalled()
  })

  it.each([{ width: 1, height: 100 }, { width: 100, height: 1 }])('can select a lone corner block on a %j board', board => {
    const game = setup(true, { corner: { cells: [{ col: 0, row: 0 }] } }, board)
    for (const arrow of ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp']) {
      key('Escape')
      key(arrow, true)
      expect(game.render().selectedBlock).toBe('corner')
    }
  })

  it('moves exactly once per nonrepeat key despite updater/effect replay', () => {
    const game = setup()
    game.render().selectBlock('left')
    key('ArrowRight') // also works before a rerender after selecting
    expect(game.tryMove).toHaveBeenCalledExactlyOnceWith('left', 'right')
    expect(game.onChange).toHaveBeenCalledTimes(1)
    expect(key('ArrowRight', false, true).defaultPrevented).toBe(true)
    expect(game.tryMove).toHaveBeenCalledTimes(1)
    key('Escape')
    key('ArrowRight')
    expect(game.render().selectedBlock).toBeNull()
    expect(game.tryMove).toHaveBeenCalledTimes(1)
  })

  it('navigates from selection, keeps it at an edge, and uses updated blocks', () => {
    const game = setup(true, { left: blocks.left, right: blocks.right })
    game.render().selectBlock('left')
    key('ArrowRight', true)
    expect(game.render().selectedBlock).toBe('right')
    key('ArrowRight', true)
    expect(game.render().selectedBlock).toBe('right')
    game.replaceBlocks({ right: blocks.right, newer: { cells: [{ col: 3, row: 2 }] } })
    key('ArrowLeft', true)
    expect(game.render().selectedBlock).toBe('newer')
    expect(game.tryMove).not.toHaveBeenCalled()
  })

  it('shakes on a failed move without refreshing state or replaying the API call', () => {
    const game = setup()
    game.tryMove.mockReturnValueOnce({ ok: false, error: 'blocked' } as never)
    game.render().selectBlock('left')
    key('ArrowLeft')
    expect(game.tryMove).toHaveBeenCalledTimes(1)
    expect(game.onChange).not.toHaveBeenCalled()
    expect(game.render().shakenBlock).toBe('left')
    vi.advanceTimersByTime(260)
    expect(game.render().shakenBlock).toBeNull()
  })

  it('does not select or consume arrows when initially inactive', () => {
    const game = setup(false)
    expect(key('ArrowRight', true).defaultPrevented).toBe(false)
    expect(game.render().selectedBlock).toBeNull()
    expect(game.tryMove).not.toHaveBeenCalled()
  })

  it('removes keyboard handling while docs are active and restores one listener on return', () => {
    const game = setup()
    game.render().selectBlock('left')
    game.activate(false)
    for (const arrow of ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp']) {
      expect(key(arrow).defaultPrevented).toBe(false)
      expect(key(arrow, true).defaultPrevented).toBe(false)
    }
    key('Escape')
    expect(game.render().selectedBlock).toBe('left')
    expect(game.tryMove).not.toHaveBeenCalled()
    game.activate(true)
    key('ArrowRight')
    expect(game.tryMove).toHaveBeenCalledExactlyOnceWith('left', 'right')
    driver.slots.forEach(slot => slot.cleanup?.())
    expect(key('ArrowRight').defaultPrevented).toBe(false)
    expect(game.tryMove).toHaveBeenCalledTimes(1)
  })

  it('leaves selection empty when no movable candidates exist', () => {
    const game = setup(true, { wall: blocks.wall })
    key('ArrowRight', true)
    expect(game.render().selectedBlock).toBeNull()
    key('ArrowRight')
    expect(game.tryMove).not.toHaveBeenCalled()
  })
})
