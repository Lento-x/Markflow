'use strict';
const { spawn, exec } = require('child_process');
const path = require('path'); const fs = require('fs'); const os = require('os');
const ROOT = path.join(__dirname, '..');
const exe = path.join(ROOT, 'release', 'Timaeus-win32-x64', 'Timaeus.exe');
const PORT = 9224;
const sleep = ms => new Promise(r => setTimeout(r, ms));
function killTree(pid) { try { exec('taskkill /PID ' + pid + ' /T /F', () => {}); } catch (_) {} }
(async () => {
  // Simulate a foreign Win10/11 machine: empty APPDATA (no Typora, no prior profile),
  // and a document that lives OUTSIDE the development workspace.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'markflow-clean-'));
  fs.copyFileSync(path.join(ROOT, 'test', 'fixtures', 'stress-1MB.md'), path.join(tmp, 'doc.md'));
  const env = Object.assign({}, process.env, { APPDATA: tmp });
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(exe, ['--no-sandbox', '--disable-gpu', '--remote-debugging-port=' + PORT, path.join(tmp, 'doc.md')], { stdio: 'ignore', env });
  let targets = [];
  for (let i = 0; i < 80; i++) { await sleep(500); try { const r = await fetch('http://127.0.0.1:' + PORT + '/json/list'); targets = await r.json(); if (targets.some(t => t.type === 'page' && /index\.html/.test(t.url))) break; } catch (e) {} }
  const page = targets.find(t => t.type === 'page' && /index\.html/.test(t.url));
  if (!page) { console.log('CLEAN_NO_PAGE'); killTree(child.pid); process.exit(4); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0; const pending = new Map();
  const send = (m, p) => new Promise((res, rej) => { const mid = ++id; pending.set(mid, { res, rej }); ws.send(JSON.stringify({ id: mid, method: m, params: p || {} })); });
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); } };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  await send('Runtime.enable'); await send('Page.enable');
  await sleep(4000);
  const ev = await send('Runtime.evaluate', { expression: 'JSON.stringify({app:!!window.__app,blocks:window.__app?window.__app.blocks.length:0,nodes:window.__app?window.__app.virt.nodes.size:0,name:window.__app?window.__app.fileName:"",roundTrip:window.__app?(window.__app.serialize()===window.__app.originalText):false,typora:Object.keys(window.__app.typoraThemes||{}).length,katex:!!window.katex,mermaid:!!window.mermaid,theme:window.__app?window.__app.settings.theme:""})', returnByValue: true });
  console.log('CLEAN_METRICS ' + ev.result.value);
  const cap = await send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(path.join(__dirname, 'shots'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'shots', '15-clean-env.png'), Buffer.from(cap.data, 'base64'));
  try { ws.close(); } catch (_) {}
  killTree(child.pid); await sleep(600);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
  process.exit(0);
})().catch(e => { console.log('CLEAN_ERROR ' + e.message); process.exit(5); });
