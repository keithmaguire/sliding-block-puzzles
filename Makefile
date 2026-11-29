.PHONY: all build wasm solve test test-wasm test-https test-browser-security test-pwa-cache clean serve https-serve serve-https cert-https

# Build everything: Go WASM + React app
all: build

# npm owns the build pipeline, including a single WASM build.
build:
	cd web && npm run build

# Delegate to the same WASM operation used by the production build.
wasm:
	cd web && npm run build:wasm

# Compute min_moves for any puzzle that doesn't have it yet.
# Run this after adding new puzzle JSON files.
# Override the per-puzzle search limit with: make solve TIMEOUT=2m
TIMEOUT ?= 30s
solve:
	cd core && go run ./cmd/solve/ -timeout $(TIMEOUT) -skip-solved ../puzzles/*.json

# Run Go tests
test:
	cd core && go test ./...

# Run real Go WASM/JavaScript boundary regressions (requires Node).
test-wasm:
	bash scripts/test_wasm_runtime.sh

# Loopback-only HTTPS tests with temporary certificates (requires OpenSSL).
test-https:
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts -p 'test_serve_https.py' -v

# Actual production-App import tests (requires Chromium and Node 22.12+).
test-browser-security: build
	node scripts/test_browser_security.cjs

# Verify first install, offline use, cache cleanup, and deployment updates.
test-pwa-cache: build
	node scripts/test_pwa_cache.cjs

# Serve the production build locally (requires a static file server)
serve:
	cd web/dist && python3 -m http.server 8080

# Generate a self-signed local HTTPS certificate for phone/PWA testing.
# Usage: make cert-https IP=192.168.1.161
cert-https:
	./scripts/generate_local_https_cert.sh $(IP)

# Serve the production build over HTTPS for local phone/PWA testing.
https-serve:
	python3 ./scripts/serve_https.py --dir web/dist --host 0.0.0.0 --port 8443

# Backward-compatible alias for the old target name.
serve-https: https-serve

clean:
	rm -f web/public/sliding-puzzle.wasm web/public/wasm_exec.js
	rm -rf web/dist
