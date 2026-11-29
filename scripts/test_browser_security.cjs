#!/usr/bin/env node
'use strict';

// Real production-App regression. No npm dependencies. Run after building web/dist:
//   node scripts/test_browser_security.cjs
// Requires Node with builtin WebSocket and chromium-browser on PATH (or CHROMIUM).
// Run only when the owner's resource policy permits a browser workload.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const dist = path.resolve(__dirname, '../web/dist');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const requests = [];
const served = [];
const external = [];
const asyncErrors = [];
let browser, cdp, server, temp, deadline, origin;
let browserLog = '';
let closing = false;

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.next = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(JSON.stringify(message.error)));
        else pending.resolve(message.result);
      } else {
        for (const handler of this.listeners.get(message.method) || []) {
          Promise.resolve().then(() => handler(message.params)).catch(error => asyncErrors.push(String(error)));
        }
      }
    });
    ws.addEventListener('close', () => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error('CDP closed'));
      }
      this.pending.clear();
    });
  }
  on(event, handler) {
    this.listeners.set(event, [...(this.listeners.get(event) || []), handler]);
  }
  call(method, params = {}) {
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 10000);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
}

async function waitFor(label, check, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    assert.equal(asyncErrors.length, 0, asyncErrors.join('\n'));
    const result = await check();
    if (result) return result;
    await sleep(50);
  }
  throw new Error(`Timed out: ${label}`);
}
const visibleButtons = `Array.from(document.querySelectorAll('button')).filter(b => b.getClientRects().length)`;
async function click(label, exact = true) {
  const predicate = exact ? `b.textContent.trim() === ${JSON.stringify(label)}` : `b.textContent.includes(${JSON.stringify(label)})`;
  await waitFor(`button ${label}`, () => cdp.evaluate(`(() => {
    const button = ${visibleButtons}.find(b => ${predicate});
    if (!button || button.disabled) return false;
    button.click(); return true;
  })()`));
}
async function textIncludes(text) {
  return cdp.evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`);
}
async function snapshot() {
  return cdp.evaluate(`(() => {
    const editor = document.querySelector('[placeholder="Puzzle title"]').parentElement.parentElement.parentElement;
    return JSON.stringify({html: editor.outerHTML,
      values: Array.from(editor.querySelectorAll('input,select,textarea')).map(e => [e.type,e.value,e.checked]),
      undo: Array.from(editor.querySelectorAll('button')).find(b => b.textContent === 'Undo').disabled});
  })()`);
}
let chooserCount = 0;
async function importFile(filename) {
  const before = chooserCount;
  await click('Import JSON');
  await waitFor('real file chooser', () => chooserCount > before);
  const { root } = await cdp.call('DOM.getDocument');
  const { nodeId } = await cdp.call('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' });
  assert.ok(nodeId, 'authoring file input exists');
  await cdp.call('DOM.setFileInputFiles', { nodeId, files: [filename] });
}
async function rejectedImport(filename, message, before) {
  await importFile(filename);
  await waitFor(message, () => textIncludes(message));
  // Include a rendering/network turn, not just the synchronous handler result.
  await cdp.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  await sleep(200);
  assert.equal(await snapshot(), before, 'rejected import preserves complete editor DOM, values and undo');
  const probes = await cdp.evaluate('window.__securityProbes');
  assert.equal(probes.largeAllocations, 0, 'board rejected before large Array.from allocation');
  assert.equal(probes.oversizeReads, 0, 'oversize file rejected before File.text');
  assertNoNetworkViolations();
}
function assertNoNetworkViolations() {
  assert.deepEqual(external, [], 'no external page requests (trap blocks them before contact)');
  assert.ok(!requests.some(url => new URL(url).pathname.startsWith('/tracker')), 'no tracker request initiated');
  assert.ok(!served.some(url => url.startsWith('/tracker')), 'no tracker request reached server');
  assert.deepEqual(asyncErrors, [], 'no asynchronous CDP errors');
}

async function cleanup() {
  if (closing) return;
  closing = true;
  clearTimeout(deadline);
  if (browser && browser.exitCode === null && browser.signalCode === null) {
    const exited = once(browser, 'exit');
    browser.kill('SIGTERM');
    const exitedCleanly = await Promise.race([exited.then(() => true), sleep(2000).then(() => false)]);
    if (!exitedCleanly) {
      browser.kill('SIGKILL');
      await exited;
    }
  }
  cdp?.ws.close();
  if (server) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  if (temp) await fs.rm(temp, { recursive: true, force: true });
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => { void cleanup().finally(() => process.exit(signal === 'SIGINT' ? 130 : 143)); });
}

async function main() {
  await fs.access(path.join(dist, 'index.html'));
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'puzzle-browser-security-'));
  deadline = setTimeout(() => {
    console.error('FAIL: browser regression exceeded 90 second deadline');
    void cleanup().finally(() => process.exit(1));
  }, 90000);
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  server = http.createServer(async (req, res) => {
    served.push(req.url);
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const filename = path.resolve(dist, '.' + (pathname === '/' ? '/index.html' : pathname));
      if (!filename.startsWith(dist + path.sep)) { res.writeHead(403).end(); return; }
      const contents = await fs.readFile(filename);
      res.writeHead(200, { 'Content-Type': mime[path.extname(filename)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(contents);
    } catch { res.writeHead(404).end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = spawn(process.env.CHROMIUM || 'chromium-browser', [
    '--headless', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${path.join(temp, 'profile')}`, '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--disable-domain-reliability', '--disable-default-apps', '--disable-extensions',
    '--disable-features=MediaRouter,OptimizationHints', '--metrics-recording-only',
    '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  browser.stderr.on('data', chunk => { browserLog = (browserLog + chunk).slice(-16000); });
  browser.on('error', error => asyncErrors.push(String(error)));
  const activePort = path.join(temp, 'profile/DevToolsActivePort');
  const port = await waitFor('Chromium debugging port', async () => {
    assert.equal(browser.exitCode, null, `Chromium exited: ${browserLog}`);
    try { return (await fs.readFile(activePort, 'utf8')).split('\n')[0]; } catch { return false; }
  });
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const target = targets.find(t => t.type === 'page');
  assert.ok(target, 'Chromium page target');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  cdp = new CDP(ws);
  cdp.on('Network.requestWillBeSent', ({ request }) => { requests.push(request.url); });
  cdp.on('Fetch.requestPaused', async ({ requestId, request }) => {
    const url = new URL(request.url);
    if (url.origin === origin || ['data:', 'blob:'].includes(url.protocol)) {
      await cdp.call('Fetch.continueRequest', { requestId });
    } else {
      external.push(request.url);
      await cdp.call('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
    }
  });
  cdp.on('Page.fileChooserOpened', () => { chooserCount++; });
  cdp.on('Page.javascriptDialogOpening', () => cdp.call('Page.handleJavaScriptDialog', { accept: true }));
  await cdp.call('Network.enable');
  await cdp.call('Network.setBypassServiceWorker', { bypass: true });
  await cdp.call('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  await cdp.call('Page.enable');
  await cdp.call('Page.setInterceptFileChooserDialog', { enabled: true });
  // Fail closed rather than OOM if a regression tries allocating the huge fixture.
  // A guard firing is itself a failure, never evidence of successful validation.
  await cdp.call('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__securityProbes = {largeAllocations: 0, oversizeReads: 0};
    const originalFrom = Array.from;
    Array.from = function(value, ...args) {
      if (value && value.length > 100000) {
        window.__securityProbes.largeAllocations++;
        throw new Error('Regression attempted oversized allocation');
      }
      return originalFrom.call(this, value, ...args);
    };
    const originalText = File.prototype.text;
    File.prototype.text = function(...args) {
      if (this.size > 1048576) window.__securityProbes.oversizeReads++;
      return originalText.apply(this, args);
    };
  ` });
  await cdp.call('Page.navigate', { url: origin + '/' });
  await click('Play');
  await waitFor('Settings and documentation', () => cdp.evaluate(`(() => {
    const b = document.querySelector('[aria-label="Settings and documentation"]');
    if (!b) return false; b.click(); return true;
  })()`));
  await click('Admin', false);
  await click('Create new puzzle', false);
  await waitFor('Puzzle Authoring', () => textIncludes('Puzzle Authoring'));

  const good = { id: 'browser-security-valid', board: { width: 3, height: 2 },
    blocks: [{ id: 'A', movable: true, cells: [[0, 0]], appearance: { type: 'plain', color: '#12ab34' } }],
    win_condition: { type: 'description_only' }, win_description: 'Browser security regression' };
  async function fixture(name, contents) {
    const filename = path.join(temp, name);
    await fs.writeFile(filename, typeof contents === 'string' ? contents : JSON.stringify(contents));
    return filename;
  }
  await importFile(await fixture('valid.json', good));
  await waitFor('valid imported', () => textIncludes('Imported "browser-security-valid" from JSON'));
  const renderedColor = `Array.from(document.querySelectorAll('*')).some(e => e.getClientRects().length && getComputedStyle(e).backgroundColor === 'rgb(18, 171, 52)')`;
  await waitFor('valid color rendered in real editor', () => cdp.evaluate(renderedColor));
  // Dirty the existing draft through React's real input event path, preserving undo too.
  await cdp.evaluate(`(() => {
    const input = document.querySelector('[placeholder="Puzzle title"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Keep unsaved draft');
    input.dispatchEvent(new Event('input', {bubbles: true}));
  })()`);
  await waitFor('dirty draft and undo', () => cdp.evaluate(`document.querySelector('[placeholder="Puzzle title"]').value === 'Keep unsaved draft' && ${visibleButtons}.some(b => b.textContent === 'Undo' && !b.disabled)`));
  const before = await snapshot();
  const malicious = structuredClone(good);
  malicious.id = 'malicious-color';
  malicious.blocks[0].appearance.color = `url(${origin}/tracker/color-import)`;
  await rejectedImport(await fixture('malicious.json', malicious), 'appearance.color must be a safe CSS color', before);
  await rejectedImport(await fixture('huge-board.json', { ...good, board: { width: 1000000, height: 1000000 } }), 'integers from 2 to 12', before);
  await rejectedImport(await fixture('huge-file.json', JSON.stringify(good) + ' '.repeat(1048577)), 'Puzzle JSON must be at most 1 MiB', before);
  await click('Try It');
  await waitFor('real WASM gameplay HUD', () => cdp.evaluate(`${visibleButtons}.some(b => b.textContent === 'Reset') && document.body.innerText.includes('Moves')`));
  await waitFor('valid color rendered in real WASM board', () => cdp.evaluate(`
    Array.from(document.querySelectorAll('svg [data-block="A"] path')).some(e =>
      e.getClientRects().length && getComputedStyle(e).fill === 'rgb(18, 171, 52)')
  `));
  assert.ok(!await textIncludes('Failed to load'), 'no engine failure');
  await click('← Back');
  await waitFor('return to authoring', () => textIncludes('Puzzle Authoring'));
  assert.equal(await snapshot(), before, 'Try It round trip preserves rejected-import draft');
  assertNoNetworkViolations();
  console.log(JSON.stringify({ result: 'PASS', checks: ['real App authoring route', 'valid color render', 'malicious color rejected without request', 'oversized board rejected before allocation', 'oversize file rejected before read', 'draft and undo preserved', 'WASM Try It and return'], requests, served, externalBlocked: external }, null, 2));
}

main().catch(async error => {
  const page = cdp ? await cdp.evaluate(`({ text: document.body.innerText.slice(-2000), paths: Array.from(document.querySelectorAll('svg path')).map(e => ({block:e.parentElement.getAttribute('data-block'), fill:getComputedStyle(e).fill,visible:!!e.getClientRects().length})) })`).catch(() => null) : null;
  console.error(JSON.stringify({ result: 'FAIL', error: error.stack, page, requests, served, externalBlocked: external, asyncErrors, browserLog }, null, 2));
  process.exitCode = 1;
}).finally(cleanup);
