# Sliding Block Puzzle

A browser-based sliding block puzzle app. Puzzles are described as JSON files;
the move engine runs as a Go WebAssembly module so all logic executes locally
with no backend required.

## Features

- **Puzzle browser** — lists all available puzzles with progress indicators
  (solved, in-progress, unsolved) persisted to `localStorage`.
- **Game screen** — drag or keyboard-control blocks, track moves against par,
  undo any move, reset to start.
- **Win detection** — flexible win conditions: place a physical piece matching
  appearance criteria and optional exact shape at a position, arrange multiple
  such targets for word puzzles, bring two blocks adjacent, or rely on a manual
  completion description.
- **In-app documentation** — How to Play, Puzzle Format Reference, and App
  Architecture pages accessible from the browser and game screen.
- **Go WASM engine** — move validation, undo stack, and win checking run
  entirely in the browser via WebAssembly.

## Puzzle library

| # | Title | Type |
|---|-------|------|
| 001 | Slide Right | position |
| 002 | Park the Cars | position |
| 003 | Spell CAT | word / multi-position |
| 004 | Bring Together | adjacency |
| 005 | Arc Escape | position |
| d44 | WHITE & BLACK | word / multi-position |

## Prerequisites

| Tool | Minimum version | Notes |
|------|----------------|-------|
| Go   | 1.21           | For the WASM engine |
| Node | 22.13          | For the React frontend, jsdom tests, and browser regression runners |
| npm  | 9              | Bundled with Node |

## Getting started

```bash
# 1. Clone the repo
git clone <repo-url>
cd sliding-puzzle-claude

# 2. Install frontend dependencies
cd web && npm install && cd ..

# 3. Build everything (Go WASM + React bundle)
make build

# 4. Serve the production build
make serve
# → http://localhost:8080
```

`make serve` uses Python's built-in HTTP server. Any static file server
pointed at `web/dist/` will work equally well (see [Deployment](#deployment)).

## Development

```bash
# Compile the WASM binary and copy wasm_exec.js into web/public/
make wasm

# Start the Vite dev server with hot-module reload
cd web && npm run dev
# → http://localhost:5173
```

Rerun `make wasm` whenever the Go core changes. The dev server picks up the
new binary automatically. The npm scripts in `web/package.json` own the build:
`make wasm` delegates to `npm run build:wasm`, and `make build` delegates to
`npm run build` (which builds WASM once, then TypeScript and Vite).

## Running tests

```bash
make test       # Go unit and integration tests (core/)
make test-wasm  # Real Go WASM runtime/session boundary regressions (requires Node)
cd web && npm test && npm run lint
```

Interaction tests mount real React components/hooks in jsdom under StrictMode;
pure model tests run in Node. Both run with `npm test`.

Additional security and offline-cache checks, from the repository root:

```bash
make test-https             # Python + OpenSSL, temporary loopback test server
make test-browser-security  # Builds app, then tests real imports in headless Chromium
make test-pwa-cache         # Builds app, then tests actual service-worker cache lifecycle
cd web && npm audit && npm audit --omit=dev
```

Set `CHROMIUM=/path/to/chromium` if `chromium-browser` is not on PATH.
The browser test uses a temporary profile and loopback server, blocks external
page requests, and verifies malicious imports leave the current draft intact.

## Offline resources and updates

Workbox's revisioned precache is the sole caching owner for bundled app assets,
fonts, `wasm_exec.js`, WASM, the puzzle index, and puzzle JSON. A completed
service-worker installation makes that deployment available offline. On first
visit (or development without a controlling worker), ordinary fetches require
the network and propagate failures; there is no second application cache.

Deploy the whole `web/dist/` together. Changed resources receive new revisions;
the updated worker installs its complete precache before activation. Activation
removes obsolete revisions and the four retired application/runtime caches,
without deleting unrelated caches on the same origin. `make test-pwa-cache`
verifies initial install, repeat/offline use, changed WASM/index deployments,
and network failures outside worker control.

## Puzzle input safety

Puzzle imports and the Go engine enforce a 1 MiB JSON limit, board axes of 2–12
cells (at most 144 cells), at most 144 blocks/cells per block/selector cells,
144 total win targets, and 32 non-nested `any_of` alternatives. Oversized files
are rejected before reading and oversized boards before editor allocation.
Colors accept named colors, hex, RGB/HSL functions, and the `background` token;
resource URLs, variables, and other CSS expressions are rejected. Legacy invalid
colors render using a safe fallback.

Development dependencies are audited as well as production dependencies.
`package.json` overrides Workbox's `glob` to patched 14.x because its upstream
11.x range includes vulnerable glob/minimatch versions. The production PWA build
and browser tests cover its `globSync` use; remove the override when Workbox
adopts a patched range. Never expose development/test servers to untrusted networks.
The HTTPS utility is for LAN testing, not production hosting; TLS handshakes run
in worker threads with a five-second deadline.

## Make targets

| Target | Description |
|--------|-------------|
| `make build` | Build the WASM binary, then bundle the React app → `web/dist/` |
| `make wasm`  | Compile Go WASM binary and copy `wasm_exec.js` into `web/public/` |
| `make test`  | Run Go tests |
| `make test-wasm` | Run real Go WASM/JavaScript boundary regressions |
| `make test-https` | Test HTTPS concurrency and handshake timeouts |
| `make test-browser-security` | Build and run real-browser malicious-import checks |
| `make test-pwa-cache` | Build and test service-worker offline/update behavior |
| `make serve` | Serve `web/dist/` on `http://localhost:8080` via Python |
| `make clean` | Remove compiled WASM binary and `web/dist/` |

## Deployment

The output of `make build` is a fully static site in `web/dist/`. Deploy it
to any static hosting service:

**Any HTTP server (nginx, Apache, Caddy):**

Point the document root at `web/dist/`. No server-side logic is required.
The app is a single-page application but uses no client-side routing, so a
basic static file serve is sufficient — no URL rewrite rules needed.

```nginx
server {
    listen 80;
    root /path/to/web/dist;
    index index.html;
}
```

**Python (quick local preview):**

```bash
cd web/dist && python3 -m http.server 8080
```

**Node (serve package):**

```bash
npx serve web/dist
```

**Docker:**

```dockerfile
FROM nginx:alpine
COPY web/dist /usr/share/nginx/html
```

```bash
make build
docker build -t sliding-puzzle .
docker run -p 8080:80 sliding-puzzle
# → http://localhost:8080
```

> **Note on WASM MIME type:** some servers need to be configured to serve
> `.wasm` files as `application/wasm`. nginx ≥ 1.15.6, Caddy, and most CDNs
> handle this automatically. If you see a WASM instantiation error in the
> browser console, check your server's MIME type configuration.

## Project structure

```
core/                   Go WASM engine
  model.go              Data types: Board, Block, Cell, WinCondition, GameState
  loader.go             JSON deserialisation and validation (LoadPuzzle)
  engine.go             Move logic: CanMove, TryMove, Undo, Reset, CheckWin
  cmd/wasm/             WASM entry point — exports functions to globalThis
  *_test.go             Go tests

web/                    React frontend (TypeScript + Vite)
  src/
    App.tsx             Top-level view router
    components/         UI components (PuzzleBrowser, GameScreen, DocPage, …)
    wasm/               useWasm hook and PuzzleApi typed wrappers
    progress.ts         localStorage read/write for puzzle progress
  public/               Static assets + compiled WASM binary (gitignored)
  dist/                 Production build output (gitignored)

puzzles/                Puzzle JSON files
  index.json            Library metadata catalog exported from the app
  README.md             Puzzle JSON format reference

Makefile                Build, test, and serve targets
```

## Adding puzzles

1. Create a puzzle JSON file in `puzzles/` following the schema in
   [`puzzles/README.md`](puzzles/README.md).
2. Open **Settings & Documentation** in the app and choose
   **Edit library metadata**.
3. Import the puzzle JSON there to create or refresh the built-in catalog row.
4. Edit the title, source, difficulty, and group metadata in the table.
5. Export the updated `index.json` and replace `puzzles/index.json`.

The in-app **Puzzle Format Reference** page documents every field and win
condition type with examples.
