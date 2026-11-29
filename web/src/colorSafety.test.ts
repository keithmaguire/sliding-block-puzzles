import { describe, expect, it } from 'vitest'
import { isSafePuzzleColor } from './colorSafety'
import { normalizePuzzleJSONInput, resolveBlockColor } from './puzzleTypes'

const safe = ['red', 'RebeccaPurple', 'lightgoldenrodyellow', 'transparent', 'background', '#f00', '#abcd', '#123456', '#12345678', 'rgb(255, 0, 12)', 'rgba(10%, 20%, 30%, .5)', 'rgb(10 20 30 / 50%)', 'hsl(120, 50%, 30%)', 'hsla(1turn 50% 30% / .2)', 'hsl(-.5rad 0% 100%)']
const unsafe = ['', 'notacolor', '#12', '#fffff', 'url(https://invalid.example/probe)', 'red url(https://invalid.example/probe)', 'var(--evil)', 'expression(alert(1))', 'inherit', 'currentColor', 'initial', 'red; background:url(x)', 'r\\65 d', 'rgb(1,2)', 'rgb(1,2,3,)', 'rgb(1%,2,3)', 'rgb(1 2 3 /)', 'rgb(NaN 0 0)', 'hsl(20% 30% 40%)', 'hsl(20 30 40)', 'hsl(20foo 30% 40%)', 'color-mix(in srgb, red, blue)']

describe('deterministic puzzle color policy', () => {
  it.each(safe)('accepts %s', (color) => expect(isSafePuzzleColor(color)).toBe(true))
  it.each(unsafe)('rejects %s at validation and rendering boundaries', (color) => {
    expect(isSafePuzzleColor(color)).toBe(false)
    expect(resolveBlockColor(color)).toBe('#808080')
  })
  it('maps only the documented background token to a trusted CSS variable', () => {
    expect(resolveBlockColor('background')).toBe('var(--frame-bg)')
    expect(resolveBlockColor('#f00')).toBe('#f00')
  })
  it.each([...safe, ...unsafe])('checks both block and selector colors: %s', (color) => {
    const input = {
      id: 'colors', board: { width: 2, height: 2 }, blocks: [],
      win_condition: { type: 'position', positions: [{ match: { appearance: { color } }, col: 0, row: 0 }] },
    }
    const blockInput = { ...input, blocks: [{ id: 'A', movable: true, cells: [[0, 0]], appearance: { type: 'plain', color } }], win_condition: { type: 'description_only' } }
    for (const value of [input, blockInput]) {
      if (isSafePuzzleColor(color)) expect(() => normalizePuzzleJSONInput(value)).not.toThrow()
      else expect(() => normalizePuzzleJSONInput(value)).toThrow(/safe CSS color/)
    }
  })
})
