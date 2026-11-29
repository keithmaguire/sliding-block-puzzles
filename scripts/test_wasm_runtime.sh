#!/usr/bin/env bash
# Real Go/JS boundary regression; all build outputs are private and temporary.
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/sliding-puzzle-wasm-test.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
(
  cd "$root/core"
  GOOS=js GOARCH=wasm go build -o "$tmp/sliding-puzzle.wasm" ./cmd/wasm/
)
# Use exactly the runtime shipped with the Go compiler used for the build,
# matching the project's Makefile wasm target without changing web/public.
# A JS timer cannot interrupt a blocked synchronous WASM export. Bound the
# runtime from a separate OS process so complexity regressions fail, not hang.
timeout --signal=TERM --kill-after=5s 30s node "$root/scripts/test_wasm_runtime.cjs" \
  "$tmp/sliding-puzzle.wasm" "$(go env GOROOT)/lib/wasm/wasm_exec.js"
