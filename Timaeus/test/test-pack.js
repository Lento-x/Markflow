'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { APP_DIR, REQUIRED_FILES, outputFromArgs, publishCandidate } = require('../tools/pack');
const { version } = require('../package.json');

const PACK_MODULE = require.resolve('../tools/pack');
const LOCKED_FILE = 'resources/app/nested/deep/状态.dat';

async function makePackage(directory, label) {
  const files = [...REQUIRED_FILES, LOCKED_FILE, 'locales/extra.pak', 'resources/app/settings.json'];
  for (const file of files) {
    const target = path.join(directory, file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    const contents = file === 'resources/app/package.json'
      ? JSON.stringify({ version, main: 'electron/main.js', label })
      : `${label} ${file}\n`;
    await fs.writeFile(target, contents);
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
