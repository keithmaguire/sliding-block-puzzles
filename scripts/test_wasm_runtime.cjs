'use strict'

// Invoked by test_wasm_runtime.sh with a freshly built module and matching Go runtime.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { webcrypto } = require('node:crypto')
globalThis.crypto ??= webcrypto
require(process.argv[3])

const puzzle = {
  id: 'wasm-runtime-private-fixture',
  board: { width: 3, height: 3 },
  blocks: [{
    id: 'A', cells: [[0, 0]], movable: true,
    appearance: { type: 'plain', color: '#f00' },
  }],
  win_condition: {
    type: 'position',
    positions: [{ match: { appearance: { color: '#f00' } }, col: 2, row: 0 }],
  },
}

function ok(raw) {
  const result = JSON.parse(raw)
  assert.equal(result.ok, true, raw)
  for (const key of ['blocks', 'moveCount', 'won']) {
    assert.ok(Object.hasOwn(result, key), `successful response missing ${key}: ${raw}`)
  }
  assert.equal(typeof result.moveCount, 'number')
  assert.equal(typeof result.won, 'boolean')
  assert.equal(typeof result.blocks, 'object')
  return result
}

async function main() {
  const go = new Go()
  const { instance } = await WebAssembly.instantiate(fs.readFileSync(process.argv[2]), go.importObject)
  // main registers synchronous exports and then waits forever. Do not await it.
  go.run(instance).catch((error) => { console.error(error); process.exit(1) })
  assert.equal(typeof globalThis.restoreState, 'function')

  const initial = ok(loadPuzzle(JSON.stringify(puzzle)))
  assert.equal(initial.moveCount, 0)
  assert.equal(initial.won, false)
  assert.deepEqual(ok(getState()), initial)

  // Match the persisted session's tuple-cell JSON format, including the setup
  // session case where shuffle is consumed but the move count is still zero.
  const session = JSON.parse(JSON.stringify({
    puzzle,
    blocks: Object.fromEntries(Object.entries(initial.blocks).map(([id, block]) =>
      [id, block.cells.map(({ col, row }) => [col, row])])),
    moveCount: initial.moveCount,
    shuffleAvailable: false,
  }))
  assert.ok(Object.hasOwn(session, 'moveCount'))
  assert.equal(session.moveCount, 0)
  const restoreBlocks = Object.fromEntries(Object.entries(session.blocks).map(([id, cells]) =>
    [id, cells.map(([col, row]) => ({ col, row }))]))
  const blocksJSON = JSON.stringify(restoreBlocks)
  assert.deepEqual(ok(restoreState(blocksJSON, session.moveCount)), initial)

  assert.equal(ok(tryMove('A', 'right')).moveCount, 1)
  assert.deepEqual(ok(undo()), initial)
  assert.equal(ok(tryMove('A', 'right')).won, false)
  assert.equal(ok(tryMove('A', 'right')).won, true)
  assert.deepEqual(ok(reset()), initial)
  // Positive nonzero count must also survive restore; restoration clears undo.
  assert.equal(ok(restoreState(blocksJSON, 7)).moveCount, 7)
  assert.equal(ok(restoreState(blocksJSON, 2 ** 31)).moveCount, 2 ** 31)
  assert.equal(ok(restoreState(blocksJSON, Number.MAX_SAFE_INTEGER)).moveCount, Number.MAX_SAFE_INTEGER)
  const before = ok(getState())

  const malformed = [
    ['no arguments', []],
    ['missing count', [blocksJSON]],
    ...[undefined, null, false, true, '0', {}, [], 1n, Symbol('count'),
      NaN, Infinity, -Infinity, -1, 0.5, 2 ** 53, 2 ** 63]
      .map((count) => [`invalid count ${String(count)}`, [blocksJSON, count]]),
    ...[undefined, null, {}, [], 42, Symbol('blocks'), '{', 'null', '[]',
      '{"A":42}', '{"A":[{"col":"0","row":0}]}',
      '{"A":[{"col":0.5,"row":0}]}', '{}',
      '{"A":[{"col":3,"row":0}]}']
      .map((blocks) => [`invalid blocks ${String(blocks)}`, [blocks, 0]]),
  ]
  for (const [label, args] of malformed) {
    const error = JSON.parse(restoreState(...args))
    assert.equal(error.ok, false, label)
    assert.equal(typeof error.error, 'string', label)
    assert.ok(error.error.length > 0, label)
    // Prove malformed input neither mutates state nor kills the Go runtime.
    assert.deepEqual(ok(getState()), before, label)
  }
  assert.deepEqual(ok(reset()), initial)
  assert.deepEqual(ok(restoreState(blocksJSON, 0)), initial)
  assert.equal(getMoveCount(), 0)
  assert.equal(checkWin(), false)
  console.log(`PASS: real Go WASM zero-session round trip, success fields, ${malformed.length} malformed restores`)
  process.exit(0) // The Go game's main intentionally never exits.
}

main().catch((error) => { console.error(error); process.exit(1) })
