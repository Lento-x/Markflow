'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { runInNewContext } = require('node:vm');
const { APP_DIR, REQUIRED_FILES, outputFromArgs, publishCandidate } = require('../tools/pack');
const { runChecks } = require('./verify-clean');
const { version } = require('../package.json');

const PACK_MODULE = require.resolve('../tools/pack');
const LOCKED_FILE = 'resources/app/nested/deep/状态.dat';
// Keep the entry fixture independent from the packager's required-file list.
const ENTRY_SCRIPTS = [
  'node_modules/katex/dist/katex.min.js',
  'js/lexer.js', 'js/inline.js', 'js/highlighter.js', 'js/render.js',
  'js/height-map.js', 'js/virtualizer.js', 'js/document-model.js', 'js/serializer.js',
  'js/editor.js', 'js/editor-widgets.js', 'js/editor-history.js', 'js/editor-selection.js',
  'js/platform.js', 'js/typora-themes.js', 'node_modules/mermaid/dist/mermaid.min.js',
  'js/find-replace.js', 'js/document-session.js', 'js/desktop-requests.js', 'js/app.js', 'js/document-view.js', 'js/app-document.js', 'js/app-recovery.js', 'js/app-chrome.js',
  'js/extra entry.js',
];
const ENTRY_FILES = [...ENTRY_SCRIPTS, 'node_modules/katex/dist/katex.min.css',
  'css/app.css', 'css/imported.css', 'css/fonts/example.woff2'];
const RUNTIME_FILES = [...ENTRY_FILES, 'electron/preload.js', 'electron/print-preload.js', 'electron/handlers.js',
  'electron/document-ipc.js', 'electron/managed-images.js', 'electron/recovery.js', 'electron/document-store.js', 'electron/text-codec.js', 'electron/quit-coordinator.js', 'electron/desktop-ipc.js',
  'assets/icon.png', 'assets/typora-themes/night.css'];
const ENTRY_HTML = `<!doctype html>
<!-- <script src="ignored-comment.js"></script> -->
<link rel=stylesheet href=node_modules/katex/dist/katex.min.css>
<LINK HREF='css/app.css?version=1' rel="alternate stylesheet">
<link rel="preconnect" href="ignored-link">
<link rel="stylesheet" href="//example.test/remote.css">
<script>const example = '<link rel="stylesheet" href="ignored-script.css">';</script>
<script src="https://example.test/remote.js"></script>
${ENTRY_SCRIPTS.map(file => `<script defer src="${encodeURI(file)}"></script>`).join('\n')}`;

async function makePackage(directory, label) {
  const app = 'resources/app/';
  const fixtures = new Map([
    [app + 'package.json', JSON.stringify({ version, main: 'electron/main.js', label })],
    [app + 'index.html', ENTRY_HTML],
    [app + 'css/app.css', '@import "imported.css"; /* url(ignored-comment.woff2) */'],
    [app + 'css/imported.css', '@font-face { src: url(fonts/example.woff2?v=1#font) }'],
  ]);
  const files = new Set([...REQUIRED_FILES, ...RUNTIME_FILES.map(file => app + file),
    LOCKED_FILE, 'locales/extra.pak', app + 'settings.json']);
  for (const file of files) {
    const target = path.join(directory, file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, fixtures.get(file) ?? `${label} ${file}\n`);
  }
  await fs.mkdir(path.join(directory, 'resources', 'empty'), { recursive: true });
  return directory;
}

async function manifest(directory, root = directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const name = path.join(directory, entry.name);
    const relative = path.relative(root, name);
    if (entry.isDirectory()) {
      files.push([relative, 'directory'], ...await manifest(name, root));
    } else {
      assert.ok(entry.isFile(), relative);
      const hash = createHash('sha256').update(await fs.readFile(name)).digest('hex');
      files.push([relative, hash]);
    }
  }
  return files;
}

async function publishPaths(candidate, target) {
  return {
    candidate: path.resolve(candidate),
    target: path.join(await fs.realpath(path.dirname(target)), path.basename(target)),
  };
}

async function childReady(executable, args, options = {}) {
  const child = spawn(executable, args, { windowsHide: true, ...options });
  const finished = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  child.stdin.on('error', () => {});
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Child did not become ready: ${stdout} ${stderr}`)), 20000);
      child.stdout.on('data', () => {
        if (/\bREADY\b/.test(stdout)) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.once('error', error => { clearTimeout(timer); reject(error); });
      finished.then(({ code }) => {
        clearTimeout(timer);
        reject(new Error(`Child exited before ready (code ${code}): ${stderr}`));
      });
    });
  } catch (error) {
    child.kill();
    await finished;
    throw error;
  }
  return { child, finished, stderr: () => stderr };
}

async function testSwap(root) {
  const target = path.join(root, APP_DIR);
  const candidate = await makePackage(path.join(root, 'candidate'), 'first');
  const expected = await manifest(candidate);
  await publishCandidate(candidate, target);
  assert.deepEqual(await manifest(target), expected);

  const replacement = await makePackage(path.join(root, 'replacement'), 'second');
  const expectedReplacement = await manifest(replacement);
  const alias = path.join(root, 'alias');
  await fs.symlink(await fs.realpath(root), alias, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    const noncanonicalTarget = path.join(alias, APP_DIR);
    const normalized = await publishPaths(replacement, target);
    assert.notEqual(noncanonicalTarget, normalized.target);
    await publishCandidate(replacement, noncanonicalTarget, {
      rename: async (from, to) => {
        if (from === normalized.candidate) assert.equal(to, normalized.target);
        await fs.rename(from, to);
      },
    });
  } finally {
    await fs.unlink(alias);
  }
  assert.deepEqual(await manifest(target), expectedReplacement);
  assert.deepEqual(await fs.readdir(root), [APP_DIR]);
}

async function testFailures(root) {
  const target = await makePackage(path.join(root, APP_DIR), 'old');
  const before = await manifest(target);
  const candidate = await makePackage(path.join(root, 'candidate'), 'new');
  await fs.truncate(path.join(candidate, 'resources/app/electron/main.js'), 0);
  await assert.rejects(publishCandidate(candidate, target), /Missing or empty packaged file "resources\/app\/electron\/main.js"/);
  assert.deepEqual(await manifest(target), before);
  await makePackage(candidate, 'new');

  const beforeCandidate = await manifest(candidate);
  const normalized = await publishPaths(candidate, target);
  await assert.rejects(publishCandidate(candidate, target, {
    rename: async () => { throw new Error('injected move failure'); },
  }), /injected move failure/);
  assert.deepEqual(await manifest(target), before);
  assert.deepEqual(await manifest(candidate), beforeCandidate);

  await assert.rejects(publishCandidate(candidate, target, {
    rename: async (from, to) => {
      if (from === normalized.candidate) throw new Error('injected promotion failure');
      await fs.rename(from, to);
    },
  }), /injected promotion failure/);
  assert.deepEqual(await manifest(target), before);
  assert.deepEqual(await manifest(candidate), beforeCandidate);
  assert.deepEqual((await fs.readdir(root)).sort(), [APP_DIR, 'candidate'].sort());

  await assert.rejects(publishCandidate(candidate, target, {
    rename: async (from, to) => {
      if (to === normalized.target) throw new Error(from === normalized.candidate ? 'promotion failure' : 'rollback failure');
      await fs.rename(from, to);
    },
  }), /promotion failure.*rollback failure/);
  await assert.rejects(fs.lstat(target), { code: 'ENOENT' });
  const backups = (await fs.readdir(root)).filter(name => name.startsWith('.timaeus-pack-backup-'));
  assert.equal(backups.length, 1);
  assert.deepEqual(await manifest(path.join(root, backups[0], 'previous')), before);
  assert.deepEqual(await manifest(candidate), beforeCandidate);
}

async function testMissingDependencies(root) {
  const target = await makePackage(path.join(root, APP_DIR), 'old');
  const candidate = await makePackage(path.join(root, 'candidate'), 'new');
  const before = await manifest(target);
  for (const dependency of RUNTIME_FILES) {
    const file = `resources/app/${dependency}`;
    const location = path.join(candidate, file);
    const original = await fs.readFile(location);
    await fs.unlink(location);
    await assert.rejects(publishCandidate(candidate, target),
      error => error.message.includes(`Missing or empty packaged file "${file}"`));
    assert.deepEqual(await manifest(target), before, file);
    await fs.writeFile(location, original);
  }
  const entry = path.join(candidate, 'resources/app/index.html');
  await fs.appendFile(entry, '<script src="../outside-app.js"></script>');
  await assert.rejects(publishCandidate(candidate, target), /outside-app\.js.*outside the app/);
  assert.deepEqual(await manifest(target), before);
  assert.deepEqual((await fs.readdir(root)).sort(), [APP_DIR, 'candidate'].sort());
}

async function testCleanChecks() {
  const expected = '# 样本\n\n正文\n';
  const app = {
    fileName: 'stress-1MB.md', originalText: expected, serialize: () => expected,
    blocks: [{}], virt: { nodes: new Map([[0, {}]]) },
  };
  const window = { __app: app, katex: {}, mermaid: {} };
  const send = async (method, { expression }) => {
    assert.equal(method, 'Runtime.evaluate');
    return { result: { value: runInNewContext(expression, { window }) } };
  };
  const check = () => runChecks(send, 'stress-1MB.md', expected, 1);
  await check();

  app.originalText = '# 同名的错误样本\n';
  app.serialize = () => app.originalText;
  await assert.rejects(check, /Opened document content differs from the fixture/);

  app.originalText = expected;
  app.serialize = () => expected.trimEnd();
  await assert.rejects(check, /Serialized document differs from the fixture/);

  app.serialize = () => expected;
  app.fileName = 'demo.md';
  await assert.rejects(check, /Renderer did not become ready/);
  app.fileName = 'stress-1MB.md';
  delete window.katex;
  await assert.rejects(check, /Renderer did not become ready/);
  window.katex = {};
  app.virt.nodes.clear();
  await assert.rejects(check, /Renderer did not become ready/);
  delete window.__app;
  await assert.rejects(check, /Renderer did not become ready/);
}

async function testWindowsLocks(root) {
  const target = await makePackage(path.join(root, APP_DIR), 'old');
  const candidate = await makePackage(path.join(root, 'candidate'), 'new');
  const executable = path.join(target, 'Timaeus.exe');
  await fs.copyFile(path.join(process.env.SystemRoot, 'System32', 'cmd.exe'), executable);
  const before = await manifest(target);
  const beforeCandidate = await manifest(candidate);

  const lockScript = String.raw`
$ErrorActionPreference = 'Stop'
$stream = [IO.File]::Open($env:TIMAEUS_TEST_LOCK_FILE, [IO.FileMode]::Open,
                         [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
try {
    [Console]::WriteLine("READY")
    [Console]::ReadLine() > $null
} finally {
    $stream.Dispose()
}
`;
  const locked = await childReady(path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
    '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(lockScript, 'utf16le').toString('base64'),
  ], { env: { ...process.env, TIMAEUS_TEST_LOCK_FILE: path.join(target, LOCKED_FILE) } });
  try {
    await assert.rejects(publishCandidate(candidate, target), /状态\.dat \(Win32 32\)/);
    assert.deepEqual(await manifest(target), before);
    assert.deepEqual(await manifest(candidate), beforeCandidate);
    assert.deepEqual((await fs.readdir(root)).sort(), [APP_DIR, 'candidate'].sort());
  } finally {
    locked.child.stdin.end();
    await locked.finished;
  }

  const running = await childReady(executable, ['/d', '/q', '/k', 'echo', 'READY']);
  try {
    await assert.rejects(publishCandidate(candidate, target), /Timaeus\.exe \(Win32 (5|32)\)/i);
    assert.deepEqual(await manifest(target), before);
    assert.deepEqual(await manifest(candidate), beforeCandidate);
    assert.deepEqual((await fs.readdir(root)).sort(), [APP_DIR, 'candidate'].sort());
  } finally {
    running.child.kill();
    await running.finished;
  }

  await publishCandidate(candidate, target);
  assert.deepEqual(await manifest(target), beforeCandidate);
  assert.deepEqual(await fs.readdir(root), [APP_DIR]);
}

async function testConcurrentPublish(root) {
  const target = await makePackage(path.join(root, APP_DIR), 'old');
  const first = await makePackage(path.join(root, 'first'), 'first');
  const second = await makePackage(path.join(root, 'second'), 'second');
  const expected = await manifest(second);
  const normalized = await publishPaths(first, target);
  let enterRename;
  let allowRename;
  const entered = new Promise(resolve => { enterRename = resolve; });
  const waitForRelease = new Promise(resolve => { allowRename = resolve; });
  const firstPublish = publishCandidate(first, target, {
    rename: async (from, to) => {
      if (from === normalized.target) {
        enterRename();
        await waitForRelease;
      }
      await fs.rename(from, to);
    },
  });
  let secondProcess;
  try {
    await Promise.race([entered, firstPublish]);
    secondProcess = await childReady(process.execPath, ['-e', `
      const { publishCandidate } = require(process.argv[1]);
      console.log('READY');
      publishCandidate(process.argv[2], process.argv[3]).catch(error => {
        console.error(error);
        process.exitCode = 1;
      });
    `, PACK_MODULE, second, target]);
    assert.equal(await Promise.race([secondProcess.finished, delay(350, 'waiting')]), 'waiting');
    assert.ok(await fs.lstat(second));
  } finally {
    allowRename();
    await firstPublish;
    if (secondProcess) {
      const exit = await secondProcess.finished;
      assert.equal(exit.code, 0, secondProcess.stderr());
    }
  }
  assert.deepEqual(await manifest(target), expected);
  assert.deepEqual(await fs.readdir(root), [APP_DIR]);
}

async function main() {
  assert.match(outputFromArgs([], {}), /[\\/]release$/);
  assert.equal(outputFromArgs([], { TIMAEUS_PACK_OUT: 'env output' }), 'env output');
  assert.equal(outputFromArgs(['--out', 'cli output'], { TIMAEUS_PACK_OUT: 'env' }), 'cli output');
  assert.equal(outputFromArgs(['--out=cli output']), 'cli output');
  assert.throws(() => outputFromArgs(['--out']), /Usage/);

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'timaeus-test-pack-'));
  try {
    await testSwap(path.join(root, 'swap'));
    await testFailures(path.join(root, 'failures'));
    await testMissingDependencies(path.join(root, 'entry'));
    await testCleanChecks();
    if (process.platform === 'win32') await testWindowsLocks(path.join(root, 'windows-locks'));
    await testConcurrentPublish(path.join(root, 'concurrency'));
    console.log('Package tests passed');
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
