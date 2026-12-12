'use strict';

const { spawn, execFile } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { fileURLToPath } = require('node:url');
const { APP_DIR, outputFromArgs } = require('../tools/pack');

const fixture = path.join(__dirname, 'fixtures', 'stress-1MB.md');

async function debuggingPort() {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

async function findPage(child, port, index) {
  for (let attempt = 0; attempt < 80 && child.exitCode === null && child.signalCode === null; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) });
      const targets = await response.json();
      const page = targets.find(target => target.type === 'page' && target.url.startsWith('file:')
        && path.relative(index, fileURLToPath(target.url)) === '' && target.webSocketDebuggerUrl);
      if (page) return page;
    } catch (error) {
      if (attempt === 79) throw new Error(`Packaged page did not appear: ${error.message}`);
    }
    await sleep(500);
  }
  throw new Error('Packaged page did not appear');
}

function stopApp(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise(resolve => {
    execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, error => {
      if (error && child.exitCode === null) child.kill();
      resolve();
    });
  });
}

async function verifyPage(page, document, expected, shot) {
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const requestId = ++id;
    ws.send(JSON.stringify({ id: requestId, method, params }));
    const timer = setTimeout(() => {
      pending.delete(requestId);
      reject(new Error(`DevTools command timed out: ${method}`));
    }, 15000);
    pending.set(requestId, { resolve, reject, timer });
  });
  ws.onmessage = event => {
    const message = JSON.parse(event.data);
    const request = pending.get(message.id);
    if (!request) return;
    clearTimeout(request.timer);
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  };
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('DevTools connection timed out')), 10000);
      ws.onopen = () => { clearTimeout(timer); resolve(); };
      ws.onerror = () => { clearTimeout(timer); reject(new Error('DevTools connection failed')); };
    });
    await runChecks(send, path.basename(document), expected);
    const screenshot = await send('Page.captureScreenshot', { format: 'png' });
    const image = Buffer.from(screenshot.data, 'base64');
    if (!image.length) throw new Error('Clean environment screenshot is empty');
    await fs.writeFile(shot, image);
  } finally {
    ws.close();
  }
}

async function runChecks(send, expectedName, expectedText, attempts = 30) {
  async function evaluate(fn) {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression: `(${fn})()`, returnByValue: true,
    });
    if (exceptionDetails) throw new Error(`Renderer evaluation failed: ${result.description || exceptionDetails.text}`);
    return result.value;
  }

  let metrics;
  for (let attempt = 0; attempt < attempts; attempt++) {
    metrics = await evaluate(() => {
      const app = window.__app;
      return { app: !!app, blocks: app?.blocks?.length || 0, nodes: app?.virt?.nodes?.size || 0,
        name: app?.fileName || '', typora: Object.keys(app?.typoraThemes || {}).length,
        katex: !!window.katex, mermaid: !!window.mermaid, theme: app?.settings?.theme || '' };
    });
    if (metrics.app && metrics.blocks > 0 && metrics.nodes > 0 && metrics.name === expectedName
        && metrics.katex && metrics.mermaid) {
      const { original, serialized } = await evaluate(() => ({
        original: window.__app.originalText, serialized: window.__app.serialize(),
      }));
      const matchesFixture = original === expectedText;
      const roundTrip = serialized === original;
      console.log('CLEAN_METRICS ' + JSON.stringify({ ...metrics, matchesFixture, roundTrip }));
      if (!matchesFixture) throw new Error('Opened document content differs from the fixture');
      if (!roundTrip) throw new Error('Serialized document differs from the fixture');
      return;
    }
    if (attempt + 1 < attempts) await sleep(500);
  }
  throw new Error(`Renderer did not become ready for "${expectedName}": ${JSON.stringify(metrics)}`);
}

async function main() {
  const out = outputFromArgs([]);
  const exe = await fs.realpath(process.env.TIMAEUS_PACK_EXE || path.join(out, APP_DIR, 'Timaeus.exe'));
  const fixtureBytes = await fs.readFile(fixture);
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'timaeus-clean-'));
  let child;
  try {
    const port = await debuggingPort();
    const document = path.join(profile, path.basename(fixture));
    await fs.writeFile(document, fixtureBytes);
    const env = { ...process.env, APPDATA: profile, LOCALAPPDATA: profile };
    delete env.ELECTRON_RUN_AS_NODE;
    child = spawn(exe, [
      '--no-sandbox', '--disable-gpu', '--remote-debugging-port=' + port,
      '--user-data-dir=' + path.join(profile, 'user-data'), document,
    ], { stdio: 'ignore', env });
    await once(child, 'spawn');
    const index = path.join(path.dirname(exe), 'resources', 'app', 'index.html');
    const page = await findPage(child, port, index);
    await verifyPage(page, document, fixtureBytes.toString('utf8'), path.join(profile, '15-clean-env.png'));
  } finally {
    await stopApp(child);
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error('CLEAN_ERROR ' + error.message);
    process.exitCode = 1;
  });
}

module.exports = { runChecks };
