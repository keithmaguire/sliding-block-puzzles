#!/usr/bin/env node
'use strict';

// Real generated-worker regression; run after a production build:
//   node scripts/test_pwa_cache.cjs
// Node builtin WebSocket and CHROMIUM (default chromium-browser) are required.
// --self-test validates fixture transformation and navigation guards without a browser.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const revision = bytes => createHash('md5').update(bytes).digest('hex');
const retired = ['sliding-puzzle-resource-cache-v2', 'puzzle-index-cache-v2', 'wasm-cache', 'puzzle-cache-v2'];
const unrelated = ['unrelated-origin-cache', 'wasm-cache-other'];

// Fail closed on generated-format changes, missing entries, duplicates, or stale
// fixture input. Never accept a deployment that only changes response bytes.
function reviseWorker(source, url, before, after) {
  const escaped = url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`\\{url:"${escaped}",revision:"([a-f0-9]+)"\\}`, 'g');
  let count = 0;
  const result = source.replace(pattern, (entry, old) => {
    count++;
    assert.equal(old, revision(before), `original revision for ${url}`);
    return `{url:${JSON.stringify(url)},revision:${JSON.stringify(revision(after))}}`;
  });
  assert.equal(count, 1, `exactly one revisioned precache entry for ${url}`);
  assert.notEqual(result, source, `revision changed for ${url}`);
  return result;
}
// Both identities must change: a new loader alone can race with evaluation in
// the old execution context. A document-local token rules that old context out.
function isNewAppDocument(before, after, origin) {
  return !!after.loaderId && after.frameId === before.frameId &&
    after.loaderId !== before.loaderId && !!after.token && after.token !== before.token &&
    after.frameUrl === origin + '/' && after.url === origin + '/' &&
    after.origin === origin && after.complete && after.controlled && after.play;
}
async function documentState(cdp) {
  const { frameTree: { frame } } = await cdp.call('Page.getFrameTree');
  const state = await cdp.evaluate(`(() => {
    document.__pwaCacheRegressionToken ??= crypto.randomUUID();
    return { token: document.__pwaCacheRegressionToken, url: location.href, origin: location.origin,
      complete: document.readyState === 'complete', controlled: !!navigator.serviceWorker.controller,
      play: Array.from(document.querySelectorAll('button')).some(b => b.textContent.trim() === 'Play' && !b.disabled) };
  })()`);
  return { ...state, frameId: frame.id, loaderId: frame.loaderId, frameUrl: frame.url };
}
async function waitForNewAppDocument(cdp, before, origin, waitFor, label, timeoutMs) {
  await waitFor(label, async () => {
    try { return isNewAppDocument(before, await documentState(cdp), origin); }
    catch (error) {
      // Only an actual navigation's transient execution-context loss is pollable.
      // Transport closure and all other failures must remain fatal, not retried.
      if (/Execution context was destroyed|Cannot find context with specified id/.test(String(error))) return false;
      throw error;
    }
  }, timeoutMs);
}
function selfTest() {
  const a = Buffer.from('a'), b = Buffer.from('b');
  const entry = `{url:"puzzles/index.json",revision:"${revision(a)}"}`;
  assert.equal(reviseWorker(entry, 'puzzles/index.json', a, b), `{url:"puzzles/index.json",revision:"${revision(b)}"}`);
  assert.throws(() => reviseWorker('', 'puzzles/index.json', a, b), /exactly one/);
  assert.throws(() => reviseWorker(entry + entry, 'puzzles/index.json', a, b), /exactly one/);
  assert.throws(() => reviseWorker(entry, 'puzzles/index.json', b, a), /original revision/);
  assert.throws(() => reviseWorker(entry, 'puzzles/index.json', a, a), /revision changed/);
  assert.throws(() => reviseWorker(entry.replace('index.json', 'indexXjson'), 'puzzles/index.json', a, b), /exactly one/);
  assert.throws(() => reviseWorker('{url:"puzzles/index.json",revision:null}', 'puzzles/index.json', a, b), /exactly one/);
  const origin = 'http://127.0.0.1:1234';
  const before = { frameId: 'main', loaderId: 'old-loader', token: 'old-document' };
  const after = { frameId: 'main', loaderId: 'new-loader', token: 'new-document',
    frameUrl: origin + '/', url: origin + '/', origin, complete: true, controlled: true, play: true };
  assert.ok(isNewAppDocument(before, after, origin));
  for (const invalid of [
    { loaderId: before.loaderId }, { loaderId: '' }, { token: before.token }, { token: '' },
    { frameId: 'child' }, { frameUrl: 'chrome-error://chromewebdata/' },
    { url: 'chrome-error://chromewebdata/' }, { origin: 'null' },
    { complete: false }, { controlled: false }, { play: false },
  ]) assert.equal(isNewAppDocument(before, { ...after, ...invalid }, origin), false, JSON.stringify(invalid));
}
selfTest();
if (process.argv.includes('--self-test')) {
  console.log('PASS: deployment transformer and new-document guard positive and negative cases');
} else {
  void main();
}

// Minimal CDP transport; no browser-automation package is required.
class CDP {
  constructor(ws) {
    this.ws = ws; this.next = 0; this.pending = new Map();
    ws.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id); clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(JSON.stringify(message.error)));
      else pending.resolve(message.result);
    });
    ws.addEventListener('close', () => {
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('CDP closed')); }
      this.pending.clear();
    });
  }
  call(method, params = {}) {
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 10000);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
}

async function main() {
  let temp, server, browser, cdp, deadline, closing = false, deployment = 1, offline = false;
  let browserLog = '', browserError;
  const served = [], checks = [];
  async function cleanup() {
    if (closing) return;
    closing = true; clearTimeout(deadline);
    if (browser && browser.exitCode === null && browser.signalCode === null) {
      const exited = once(browser, 'exit'); browser.kill('SIGTERM');
      if (!await Promise.race([exited.then(() => true), sleep(2000).then(() => false)])) {
        browser.kill('SIGKILL'); await exited;
      }
    }
    cdp?.ws.close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    if (temp && process.exitCode !== 1) await fs.rm(temp, { recursive: true, force: true });
  }
  async function waitFor(label, check, timeoutMs = 20000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (browserError) throw browserError;
      assert.equal(browser?.exitCode ?? null, null, browserLog);
      if (await check()) return;
      await sleep(50);
    }
    throw new Error(`Timed out: ${label}`);
  }
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => { void cleanup().finally(() => process.exit(signal === 'SIGINT' ? 130 : 143)); });
  }
  try {
    const dist = path.resolve(__dirname, '../web/dist');
    await fs.access(path.join(dist, 'retired-cache-cleanup.js'));
    temp = await fs.mkdtemp(path.join(os.tmpdir(), 'puzzle-pwa-cache-'));
    // Do not mutate real build outputs or any user profile/library.
    const roots = [null, path.join(temp, 'v1'), path.join(temp, 'v2')];
    await fs.cp(dist, roots[1], { recursive: true });
    await fs.cp(dist, roots[2], { recursive: true });
    let worker = await fs.readFile(path.join(roots[2], 'sw.js'), 'utf8');
    for (const url of ['sliding-puzzle.wasm', 'puzzles/index.json']) {
      const before = await fs.readFile(path.join(roots[2], url));
      // A valid empty custom WASM section changes revision without breaking Go.
      const after = url.endsWith('.wasm') ? Buffer.concat([before, Buffer.from([0, 2, 1, 120])])
        : Buffer.from(JSON.stringify({ ...JSON.parse(before), __cacheDeploymentFixture: 2 }));
      worker = reviseWorker(worker, url, before, after);
      await fs.writeFile(path.join(roots[2], url), after);
    }
    await fs.writeFile(path.join(roots[2], 'sw.js'), worker);
    const puzzleFiles = (await fs.readdir(path.join(roots[1], 'puzzles'))).filter(f => f.endsWith('.json') && f !== 'index.json');
    assert.ok(puzzleFiles.length, 'bundled puzzle fixture exists');
    const assets = (await fs.readdir(path.join(roots[1], 'assets'))).filter(f => /\.(js|css|woff2?)$/.test(f));
    assert.ok(assets.some(f => f.endsWith('.css')) && assets.some(f => f.endsWith('.js')), 'built app assets');
    const resources = ['index.html', 'sliding-puzzle.wasm', 'wasm_exec.js', 'puzzles/index.json', ...puzzleFiles.map(f => `puzzles/${f}`), ...assets.map(f => `assets/${f}`)];
    const expected = {}, revisions = {};
    for (const version of [1, 2]) {
      expected[version] = Object.fromEntries(await Promise.all(resources.map(async url => [url, hash(await fs.readFile(path.join(roots[version], url)))])));
      revisions[version] = Object.fromEntries(await Promise.all(['sliding-puzzle.wasm', 'puzzles/index.json'].map(async url => [url, revision(await fs.readFile(path.join(roots[version], url)))])));
    }
    const mime = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
    server = http.createServer(async (req, res) => {
      served.push({ deployment, url: req.url, offline });
      if (offline) { req.socket.destroy(); return; }
      try {
        const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
        if (pathname === '/__probe') { res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>PWA probe</title>'); return; }
        const filename = path.resolve(roots[deployment], '.' + (pathname === '/' ? '/index.html' : pathname));
        if (!filename.startsWith(roots[deployment] + path.sep)) { res.writeHead(403).end(); return; }
        const contents = await fs.readFile(filename);
        res.writeHead(200, { 'Content-Type': mime[path.extname(filename)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(contents);
      } catch { if (!res.headersSent) res.writeHead(404); res.end(); }
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    deadline = setTimeout(() => {
      process.exitCode = 1;
      console.error(`FAIL: PWA regression exceeded 120 second deadline; artifacts: ${temp}`);
      void cleanup().finally(() => process.exit(1));
    }, 120000);
    browser = spawn(process.env.CHROMIUM || 'chromium-browser', [
      '--headless', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
      `--user-data-dir=${path.join(temp, 'profile')}`, '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--disable-component-update', '--disable-sync',
      '--disable-domain-reliability', '--disable-default-apps', '--disable-extensions',
      '--disable-features=MediaRouter,OptimizationHints', '--metrics-recording-only',
      '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    browser.on('error', error => { browserError = error; });
    browser.stderr.on('data', chunk => { browserLog = (browserLog + chunk).slice(-16000); });
    let port;
    await waitFor('Chromium debugging port', async () => {
      try { port = (await fs.readFile(path.join(temp, 'profile/DevToolsActivePort'), 'utf8')).split('\n')[0]; return port; }
      catch { return false; }
    });
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const target = targets.find(t => t.type === 'page'); assert.ok(target);
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
    cdp = new CDP(ws);
    await cdp.call('Page.enable'); await cdp.call('Network.enable');
    await cdp.call('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.call('Page.navigate', { url: origin + '/__probe' });
    await waitFor('probe origin', () => cdp.evaluate(`location.origin === ${JSON.stringify(origin)} && document.readyState === 'complete'`));
    await cdp.evaluate(`Promise.all(${JSON.stringify([...retired, ...unrelated])}.map(async name => {
      const cache = await caches.open(name); await cache.put('/sentinel', new Response(name));
    }))`);
    await cdp.call('Page.navigate', { url: origin + '/' });
    await waitFor('first online worker control', () => cdp.evaluate('!!navigator.serviceWorker.controller'));
    await waitFor('first online app shell', () => cdp.evaluate(`document.body.innerText.includes('Play')`));
    async function verify(version) {
      const actual = await cdp.evaluate(`(async () => {
        const result = {};
        for (const url of ${JSON.stringify(resources)}) {
          const response = await fetch('./' + url);
          if (!response.ok) throw new Error(url + ': ' + response.status);
          const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await response.arrayBuffer()));
          result[url] = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
        }
        return result;
      })()`);
      assert.deepEqual(actual, expected[version], `deployment ${version} resource bytes`);
      const names = await cdp.evaluate('caches.keys()');
      assert.ok(retired.every(name => !names.includes(name)), 'retired caches deleted');
      const owned = names.filter(name => !unrelated.includes(name));
      assert.equal(owned.length, 1, 'one caching owner, no runtime/application caches');
      assert.ok(owned[0].startsWith('workbox-precache-'), 'Workbox owns the sole application cache');
      const keys = await cdp.evaluate(`(async () => (await (await caches.open(${JSON.stringify(owned[0])})).keys()).map(r => r.url))()`);
      for (const [url, value] of Object.entries(revisions[version])) {
        const entries = keys.map(key => new URL(key)).filter(key => key.pathname === '/' + url);
        assert.equal(entries.length, 1, `only the current precache entry exists for ${url}`);
        assert.equal(entries[0].searchParams.get('__WB_REVISION__'), value, `activated revision for ${url}`);
      }
      for (const name of unrelated) {
        assert.equal(await cdp.evaluate(`(async () => (await (await caches.open(${JSON.stringify(name)})).match('/sentinel')).text())()`), name, 'unrelated cache preserved');
      }
    }
    await verify(1); checks.push('first online fetch and exact retired-cache cleanup');
    offline = true;
    const firstDocument = await documentState(cdp);
    // Negative control on the real ready, controlled page: omitting navigation
    // must time out even though the old document still has an enabled Play.
    assert.ok(firstDocument.complete && firstDocument.controlled && firstDocument.play);
    await assert.rejects(
      waitForNewAppDocument(cdp, firstDocument, origin, waitFor, 'unchanged document negative control', 300),
      { message: 'Timed out: unchanged document negative control' },
    );
    checks.push('unchanged ready document cannot satisfy offline reload');
    // HTTP cache is already disabled. Shift/ignoreCache reload can bypass SW.
    await cdp.call('Page.reload');
    await waitForNewAppDocument(cdp, firstDocument, origin, waitFor, 'offline new controlled engine-ready document');
    await verify(1); await verify(1); checks.push('repeat offline resources and app reload');
    offline = false; deployment = 2;
    // Trigger update without awaiting across a possible autoUpdate page reload.
    await cdp.evaluate(`window.__cacheUpdateError = null;
      navigator.serviceWorker.getRegistration().then(r => r.update()).catch(e => { window.__cacheUpdateError = String(e); }); true`);
    await waitFor('updated WASM revision activated', async () => {
      try {
        return await cdp.evaluate(`(async () => {
          if (window.__cacheUpdateError) throw new Error(window.__cacheUpdateError);
          const names = await caches.keys();
          for (const name of names.filter(n => n.startsWith('workbox-precache-'))) {
            const keys = await (await caches.open(name)).keys();
            const entries = keys.map(r => new URL(r.url)).filter(u => u.pathname === '/sliding-puzzle.wasm');
            if (entries.length === 1 && entries[0].searchParams.get('__WB_REVISION__') === ${JSON.stringify(revisions[2]['sliding-puzzle.wasm'])}) return true;
          }
          return false;
        })()`);
      } catch (error) {
        // A real autoUpdate navigation invalidates an in-flight CDP evaluation.
        // Only that specific lifecycle condition is pollable; other errors fail.
        if (/Execution context was destroyed|Cannot find context with specified id/.test(String(error))) return false;
        throw error;
      }
    });
    await verify(2); checks.push('deployment changed WASM and index revisions');
    offline = true;
    const updatedDocument = await documentState(cdp);
    await cdp.call('Page.reload');
    await waitForNewAppDocument(cdp, updatedDocument, origin, waitFor, 'updated offline new controlled engine-ready document');
    await verify(2); checks.push('updated deployment remains available offline');
    // Real network failure outside SW: bypass both worker and HTTP cache.
    await cdp.call('Network.setBypassServiceWorker', { bypass: true });
    assert.equal(await cdp.evaluate(`fetch('./puzzles/index.json').then(() => 'unexpected success', () => 'network failure')`), 'network failure');
    checks.push('network failure outside service-worker control');
    console.log(JSON.stringify({ result: 'PASS', checks, resources: resources.length, served }, null, 2));
  } catch (error) {
    console.error(JSON.stringify({ result: 'FAIL', error: error.stack, checks, served, browserLog, artifacts: temp }, null, 2));
    process.exitCode = 1;
  } finally { await cleanup(); }
}
