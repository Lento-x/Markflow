'use strict';
const { spawn, execFile } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { fileURLToPath } = require('node:url');

const ROOT = path.join(__dirname, '..');
const fixture = path.join(ROOT, 'test', 'fixtures', 'stress-5MB.md');

function executableFromArgs(args) {
  if (!args.length) {
    const out = process.env.TIMAEUS_PACK_OUT || path.join(ROOT, 'release');
    return process.env.TIMAEUS_PACK_EXE || path.join(out, 'Timaeus-win32-x64', 'Timaeus.exe');
  }
  if (args.length === 2 && args[0] === '--exe' && args[1]) return args[1];
  if (args.length === 1 && args[0].startsWith('--exe=') && args[0].length > 6) return args[0].slice(6);
  if (args.length === 1 && args[0] && !args[0].startsWith('--')) return args[0];
  throw new Error('Usage: node test/verify-packaged.js [--exe] [PATH_TO_EXE]');
}

async function debuggingPort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

async function findPage(child, port, exe) {
  const index = path.join(path.dirname(exe), 'resources', 'app', 'index.html').toLowerCase();
  let lastError;
  for (let attempt = 0; attempt < 80 && child.exitCode === null && child.signalCode === null; attempt++) {
    await sleep(500);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) });
      const targets = await response.json();
      const page = targets.find(target => target.type === 'page' && target.url.startsWith('file:')
        && fileURLToPath(target.url).toLowerCase() === index);
      if (page) return page;
      lastError = targets.map(target => target.url).join(', ');
    } catch (error) {
      lastError = error.message;
    }
  }
  console.log('NO_PAGE ' + (lastError || ''));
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

async function verifyPage(page, shot) {
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const requestId = ++id;
    const timer = setTimeout(() => {
      pending.delete(requestId);
      reject(new Error(`DevTools command timed out: ${method}`));
    }, 15000);
    pending.set(requestId, { resolve, reject, timer });
    ws.send(JSON.stringify({ id: requestId, method, params }));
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
    return await runChecks(send, shot);
  } finally {
    ws.close();
  }
}

async function runChecks(send, shot) {
  await send('Runtime.enable');
  await send('Page.enable');
  const metricsExpression = 'JSON.stringify({app:!!window.__app,blocks:window.__app?window.__app.blocks.length:0,nodes:window.__app?window.__app.virt.nodes.size:0,name:window.__app?window.__app.fileName:"",roundTrip:window.__app?(window.__app.serialize()===window.__app.originalText):false})';
  let metrics;
  for (let attempt = 0; attempt < 30; attempt++) {
    const evaluation = await send('Runtime.evaluate', { expression: metricsExpression, returnByValue: true });
    metrics = JSON.parse(evaluation.result.value);
    if (metrics.app && metrics.blocks > 0 && metrics.nodes > 0 && metrics.name === path.basename(fixture) && metrics.roundTrip) break;
    await sleep(500);
  }
  console.log('PACKAGED_METRICS ' + JSON.stringify(metrics));
  if (!metrics.app || !metrics.blocks || !metrics.nodes || metrics.name !== path.basename(fixture) || !metrics.roundTrip) return 9;
  const screenshot = await send('Page.captureScreenshot', { format: 'png' });
  const image = Buffer.from(screenshot.data, 'base64');
  if (!image.length) throw new Error('Packaged screenshot is empty');
  fs.mkdirSync(path.dirname(shot), { recursive: true });
  fs.writeFileSync(shot, image);
  console.log('SHOT_BYTES ' + image.length);
  const rich = await send('Runtime.evaluate', { expression: '(async()=>{const a=window.__app;await a.openText("打包 选区"+String.fromCharCode(10),"packaged-edit.md",null);const view=a.dom.content.querySelector(".mf-view");a.editor.selectText(view,"选区");a.action("bold");const editing=view.contentEditable==="true";const raw=a.serialize();return {editing:editing,raw:raw,ok:raw.indexOf("**选区**")>=0};})()', awaitPromise: true, returnByValue: true });
  console.log('PACKAGED_EDIT ' + JSON.stringify(rich.result.value));
  if (!rich.result.value || !rich.result.value.editing || !rich.result.value.ok) return 6;
  const delimiters = await send('Runtime.evaluate', { expression: '(async()=>{const a=window.__app;await a.openText("普通 **粗体**"+String.fromCharCode(10),"packaged-delimiters.md",null);a.editor.enter(0);const strong=a.dom.content.querySelector("strong"),r=document.createRange();r.setStart(strong.firstChild,1);r.collapse(true);const s=getSelection();s.removeAllRanges();s.addRange(r);a.editor.updateContext();const markers=Array.from(a.dom.content.querySelectorAll(".mf-delimiter"));return {count:markers.length,editable:markers.every(m=>m.contentEditable==="true"&&m.getBoundingClientRect().width>0),before:getComputedStyle(strong,"::before").content,after:getComputedStyle(strong,"::after").content};})()', awaitPromise: true, returnByValue: true });
  console.log('PACKAGED_DELIMITERS ' + JSON.stringify(delimiters.result.value));
  const d = delimiters.result.value;
  if (!d || d.count !== 2 || !d.editable || d.before !== 'none' || d.after !== 'none') return 7;
  const emptyTask = await send('Runtime.evaluate', { expression: '(async()=>{const a=window.__app;await a.openText("- [ ] "+String.fromCharCode(10),"packaged-empty-task.md",null);a.dom.content.querySelector(".mf-task").click();await new Promise(r=>setTimeout(r,0));const box=a.dom.content.querySelector(".mf-task");return {raw:a.serialize(),hasTask:!!box,checked:!!(box&&box.checked)};})()', awaitPromise: true, returnByValue: true });
  console.log('PACKAGED_EMPTY_TASK ' + JSON.stringify(emptyTask.result.value));
  const task = emptyTask.result.value;
  if (!task || task.raw !== '- [x] \n' || !task.hasTask || !task.checked) return 8;
  return 0;
}

async function main() {
  const requestedExe = path.resolve(executableFromArgs(process.argv.slice(2)));
  if (!fs.existsSync(requestedExe)) {
    console.log('NO_EXE ' + requestedExe);
    return 3;
  }
  const exe = fs.realpathSync(requestedExe);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'timaeus-verify-'));
  let child;
  try {
    const port = await debuggingPort();
    const env = { ...process.env, APPDATA: profile, LOCALAPPDATA: profile };
    delete env.ELECTRON_RUN_AS_NODE;
    const userData = path.join(profile, 'user-data');
    const document = path.join(profile, path.basename(fixture));
    if (fs.existsSync(fixture)) fs.copyFileSync(fixture, document);
    else fs.writeFileSync(document, '# Packaged verification\n\n' + 'A paragraph loaded from the command line. '.repeat(100).concat('\n\n').repeat(1250));
    child = spawn(exe, [
      '--no-sandbox', '--disable-gpu', '--remote-debugging-port=' + port,
      '--user-data-dir=' + userData, document,
    ], { stdio: 'ignore', env });
    await once(child, 'spawn');
    const page = await findPage(child, port, exe);
    if (!page) return 4;
    const shot = process.env.TIMAEUS_PACK_SHOT || path.join(__dirname, 'shots', '09-packaged-5MB.png');
    return await verifyPage(page, shot);
  } finally {
    await stopApp(child);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
}

main().then(code => { process.exitCode = code; }).catch(error => {
  console.error('VERIFY_ERROR ' + error.message);
  process.exitCode = 5;
});
