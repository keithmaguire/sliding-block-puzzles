// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PuzzleApi, WasmBlock } from '../wasm'
import { useGameControls } from './useGameControls'

import { StrictMode, createElement } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'

const blocks: Record<string, WasmBlock> = {
  wall: { cells: [{ col: 0, row: 0 }] },
  left: { cells: [{ col: 0, row: 2 }] },
  right: { cells: [{ col: 4, row: 2 }] },
  top: { cells: [{ col: 2, row: 0 }] },
  bottom: { cells: [{ col: 2, row: 4 }] },
}
function key(name: string, shiftKey = false, repeat = false) {
  const event = new KeyboardEvent('keydown', { key: name, shiftKey, repeat, cancelable: true })
  act(() => { window.dispatchEvent(event) })
  return event
}
function setup(initialActive = true, initialBlocks = blocks, board = { width: 5, height: 5 }) {
  const tryMove = vi.fn(() => ({ ok: true, blocks: initialBlocks, moveCount: 1, won: false }))
  const onChange = vi.fn()
  const api = { tryMove } as unknown as PuzzleApi
  const hook = renderHook(({ active, currentBlocks }) =>
    useGameControls(api, onChange, currentBlocks, new Set(Object.keys(currentBlocks).filter(id => id !== 'wall')), board, active), {
    initialProps: { active: initialActive, currentBlocks: initialBlocks },
    wrapper: ({ children }) => createElement(StrictMode, null, children),
  })
  let active = initialActive
  let currentBlocks = initialBlocks
  return {
    render: () => hook.result.current, tryMove, onChange, unmount: hook.unmount,
    activate(value: boolean) { active = value; hook.rerender({ active, currentBlocks }); return hook.result.current },
    replaceBlocks(value: Record<string, WasmBlock>) { currentBlocks = value; hook.rerender({ active, currentBlocks }); return hook.result.current },
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { callback(); return 1 })
})
afterEach(() => {
  cleanup()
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
    act(() => {
      game.render().selectBlock('left')
      key('ArrowRight') // also works before a rerender after selecting
    })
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
    act(() => { game.render().selectBlock('left') })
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
    act(() => { game.render().selectBlock('left') })
    key('ArrowLeft')
    expect(game.tryMove).toHaveBeenCalledTimes(1)
    expect(game.onChange).not.toHaveBeenCalled()
    expect(game.render().shakenBlock).toBe('left')
    act(() => { vi.advanceTimersByTime(260) })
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
    act(() => { game.render().selectBlock('left') })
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
    game.unmount()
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
