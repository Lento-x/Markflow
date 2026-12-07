'use strict';
const { spawn, exec } = require('child_process');
const path = require('path'); const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const exe = path.join(ROOT, 'release', 'Timaeus-win32-x64', 'Timaeus.exe');
const fixture = path.join(ROOT, 'test', 'fixtures', 'stress-5MB.md');
const PORT = 9223;
const shot = path.join(__dirname, 'shots', '09-packaged-5MB.png');
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function getTargets() { const r = await fetch('http://127.0.0.1:' + PORT + '/json/list'); return r.json(); }
function killTree(pid) { try { exec('taskkill /PID ' + pid + ' /T /F', () => {}); } catch (_) {} }
(async () => {
  if (!fs.existsSync(exe)) { console.log('NO_EXE ' + exe); process.exit(3); }
  const env = Object.assign({}, process.env); delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(exe, ['--no-sandbox', '--disable-gpu', '--remote-debugging-port=' + PORT, fixture], { stdio: 'ignore', env });
  child.on('exit', c => console.log('CHILD_EXIT ' + c));
  child.on('error', e => console.log('CHILD_ERR ' + e.message));
  let targets = []; let lastErr = '';
  for (let i = 0; i < 80; i++) { await sleep(500); try { targets = await getTargets(); if (targets.some(t => t.type === 'page' && /index\.html/.test(t.url))) break; } catch (e) { lastErr = e.message; } }
  console.log('TARGETS ' + targets.length + ' lastErr=' + lastErr + ' urls=' + JSON.stringify(targets.map(t => t.type + ':' + t.url).slice(0, 4)));
  const page = targets.find(t => t.type === 'page' && /index\.html/.test(t.url));
  if (!page) { console.log('NO_PAGE'); killTree(child.pid); process.exit(4); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0; const pending = new Map();
  const send = (method, params) => new Promise((res, rej) => { const mid = ++id; pending.set(mid, { res, rej }); ws.send(JSON.stringify({ id: mid, method, params: params || {} })); });
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); if (m.error) p.rej(new Error(m.error.message)); else p.res(m.result); } };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  await send('Runtime.enable'); await send('Page.enable');
  await sleep(4500);
  const ev = await send('Runtime.evaluate', { expression: 'JSON.stringify({app:!!window.__app,blocks:window.__app?window.__app.blocks.length:0,nodes:window.__app?window.__app.virt.nodes.size:0,name:window.__app?window.__app.fileName:"",roundTrip:window.__app?(window.__app.serialize()===window.__app.originalText):false})', returnByValue: true });
  console.log('PACKAGED_METRICS ' + ev.result.value);
  const cap = await send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(path.dirname(shot), { recursive: true });
  fs.writeFileSync(shot, Buffer.from(cap.data, 'base64'));
  console.log('SHOT_BYTES ' + fs.statSync(shot).size);
  const rich = await send('Runtime.evaluate', { expression: '(async()=>{const a=window.__app;await a.openText("打包 选区"+String.fromCharCode(10),"packaged-edit.md",null);const view=a.dom.content.querySelector(".mf-view");a.editor.selectText(view,"选区");a.action("bold");const editing=view.contentEditable==="true";const raw=a.serialize();return {editing:editing,raw:raw,ok:raw.indexOf("**选区**")>=0};})()', awaitPromise: true, returnByValue: true });
  console.log('PACKAGED_EDIT ' + JSON.stringify(rich.result.value));
  if (!rich.result.value || !rich.result.value.editing || !rich.result.value.ok) { try { ws.close(); } catch (_) {} killTree(child.pid); process.exit(6); }
  const delimiters = await send('Runtime.evaluate', { expression: '(async()=>{const a=window.__app;await a.openText("普通 **粗体**"+String.fromCharCode(10),"packaged-delimiters.md",null);a.editor.enter(0);const strong=a.dom.content.querySelector("strong"),r=document.createRange();r.setStart(strong.firstChild,1);r.collapse(true);const s=getSelection();s.removeAllRanges();s.addRange(r);a.editor.updateContext();const markers=Array.from(a.dom.content.querySelectorAll(".mf-delimiter"));return {count:markers.length,editable:markers.every(m=>m.contentEditable==="true"&&m.getBoundingClientRect().width>0),before:getComputedStyle(strong,"::before").content,after:getComputedStyle(strong,"::after").content};})()', awaitPromise: true, returnByValue: true });
  console.log('PACKAGED_DELIMITERS ' + JSON.stringify(delimiters.result.value));
  const d = delimiters.result.value;
  if (!d || d.count !== 2 || !d.editable || d.before !== 'none' || d.after !== 'none') { try { ws.close(); } catch (_) {} killTree(child.pid); process.exit(7); }
  const emptyTask = await send('Runtime.evaluate', { expression: '(async()=>{const a=window.__app;await a.openText("- [ ]"+String.fromCharCode(10),"packaged-empty-task.md",null);a.dom.content.querySelector(".mf-task").click();await new Promise(r=>setTimeout(r,0));const box=a.dom.content.querySelector(".mf-task");return {raw:a.serialize(),hasTask:!!box,checked:!!(box&&box.checked)};})()', awaitPromise: true, returnByValue: true });
  console.log('PACKAGED_EMPTY_TASK ' + JSON.stringify(emptyTask.result.value));
  const task = emptyTask.result.value;
  if (!task || task.raw !== '- [x]\n' || !task.hasTask || !task.checked) { try { ws.close(); } catch (_) {} killTree(child.pid); process.exit(8); }
  try { ws.close(); } catch (_) {}
  killTree(child.pid); await sleep(600); process.exit(0);
})().catch(e => { console.log('VERIFY_ERROR ' + e.message); process.exit(5); });
