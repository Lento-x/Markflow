'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { version } = require('../package.json');

const ROOT = path.resolve(__dirname, '..');
const APP_DIR = 'Timaeus-win32-x64';
const WORK_PREFIX = '.timaeus-pack-';
const REQUIRED_FILES = [
  'Timaeus.exe', 'chrome_100_percent.pak', 'chrome_200_percent.pak',
  'resources.pak', 'icudtl.dat', 'snapshot_blob.bin', 'v8_context_snapshot.bin',
  'd3dcompiler_47.dll', 'ffmpeg.dll', 'libEGL.dll', 'libGLESv2.dll',
  'vk_swiftshader.dll', 'vk_swiftshader_icd.json', 'vulkan-1.dll', 'version',
  'locales/en-US.pak', 'locales/zh-CN.pak',
  'resources/app/package.json', 'resources/app/index.html',
  // Electron startup and assets loaded by application code.
  'resources/app/electron/main.js', 'resources/app/electron/preload.js', 'resources/app/electron/print-preload.js',
  'resources/app/electron/handlers.js', 'resources/app/electron/document-ipc.js', 'resources/app/electron/managed-images.js', 'resources/app/electron/recovery.js', 'resources/app/electron/document-store.js',
  'resources/app/electron/text-codec.js', 'resources/app/electron/quit-coordinator.js', 'resources/app/electron/desktop-ipc.js',
  'resources/app/assets/icon.ico', 'resources/app/assets/icon.png',
  ...['github.css', 'newsprint.css', 'night.css', 'pixyll.css', 'whitey.css',
    'codeblock.dark.css', 'mermaid.dark.css', 'sourcemode.dark.css']
    .map(file => `resources/app/assets/typora-themes/${file}`),
  // HTML export reads this stylesheet directly as well.
  'resources/app/node_modules/katex/dist/katex.min.css',
];

// Opening with DELETE detects deny-delete handles, and FILE_WRITE_DATA
// detects mapped executable images. OPEN_EXISTING leaves files untouched.
const WINDOWS_GUARD = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using Microsoft.Win32.SafeHandles;

public static class TimaeusPackGuard {
    private const uint DeleteAccess = 0x10000;
    private const uint FileWriteData = 2;
    private const uint ShareAll = 7;
    private const uint OpenExisting = 3;
    private const uint BackupSemantics = 0x02000000;
    private const uint OpenReparsePoint = 0x00200000;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFile(string path, uint access,
        uint share, IntPtr security, uint creation, uint flags, IntPtr template);

    private static void OpenTree(string path, List<SafeFileHandle> handles) {
        FileAttributes attributes = File.GetAttributes(path);
        if ((attributes & FileAttributes.ReparsePoint) != 0)
            throw new IOException("Unexpected reparse point: " + path);
        bool directory = (attributes & FileAttributes.Directory) != 0;
        for (int attempt = 0; ; attempt++) {
            SafeFileHandle handle = CreateFile(path, directory ? DeleteAccess : DeleteAccess | FileWriteData,
                ShareAll, IntPtr.Zero, OpenExisting, BackupSemantics | OpenReparsePoint, IntPtr.Zero);
            if (!handle.IsInvalid) {
                handles.Add(handle);
                break;
            }
            int code = Marshal.GetLastWin32Error();
            handle.Dispose();
            if ((code != 32 && code != 33) || attempt == 3)
                throw new IOException(path + " (Win32 " + code + "): " + new Win32Exception(code).Message);
            Thread.Sleep(75 * (attempt + 1));
        }
        if (directory) {
            foreach (string entry in Directory.EnumerateFileSystemEntries(path))
                OpenTree(entry, handles);
        }
    }

    public static void Hold(string root) {
        var handles = new List<SafeFileHandle>();
        try {
            OpenTree(root, handles);
            Console.WriteLine("READY");
            Console.ReadLine();
        } finally {
            foreach (SafeFileHandle handle in handles)
                handle.Dispose();
        }
    }
}
'@
try {
    [TimaeusPackGuard]::Hold($env:TIMAEUS_PACK_GUARD_PATH)
} catch {
    [Console]::Error.WriteLine($_.Exception.GetBaseException().Message)
    exit 1
}
`;

async function holdWindowsTree(target) {
  if (process.platform !== 'win32') return async () => {};

  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows',
    'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const child = spawn(powershell, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(WINDOWS_GUARD, 'utf16le').toString('base64'),
  ], {
    env: { ...process.env, TIMAEUS_PACK_GUARD_PATH: target },
    windowsHide: true,
  });
  let diagnostic = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { diagnostic += chunk; });
  child.stdin.on('error', () => {});
  const closed = new Promise(resolve => child.once('close', resolve));
  const lines = createInterface({ input: child.stdout });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Windows lock check timed out')), 30000);
      const finish = action => value => { clearTimeout(timer); action(value); };
      lines.once('line', finish(line => {
        if (line === 'READY') resolve();
        else reject(new Error(line));
      }));
      child.once('error', finish(reject));
      closed.then(finish(code => reject(new Error(diagnostic.trim() || `lock check exited with code ${code}`))));
    });
  } catch (error) {
    child.kill();
    await closed;
    throw new Error(`Cannot replace "${target}" because the existing package could not be opened safely: ${error.message}`, { cause: error });
  } finally {
    lines.close();
  }
  return async () => {
    child.stdin.end();
    await closed;
  };
}

function pathKey(file) {
  return process.platform === 'win32' ? file.toLowerCase() : file;
}

function contains(parent, file) {
  const relative = path.relative(pathKey(parent), pathKey(file));
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

async function existingDirectory(directory) {
  const entry = await fs.lstat(directory).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!entry) return false;
  if (!entry.isDirectory()) throw new Error(`Expected a directory at "${directory}"`);
  return true;
}

async function requirePackagedFile(candidate, location, source = '') {
  const file = path.relative(candidate, location).split(path.sep).join('/');
  const entry = await fs.lstat(location).catch(error => {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
  });
  if (!entry?.isFile() || entry.size === 0) {
    throw new Error(`Missing or empty packaged file "${file}" in "${candidate}"${source}`);
  }
  return fs.realpath(location);
}

function* entryReferences(html) {
  const tags = /<!--[\s\S]*?-->|<script(?=[\s/>])((?:"[^"]*"|'[^']*'|[^'">])*)>[\s\S]*?<\/script\s*>|<link(?=[\s/>])((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
  const attributes = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  for (const [, script, link] of html.matchAll(tags)) {
    const markup = script ?? link;
    if (markup === undefined) continue;
    const values = new Map();
    for (const [, name, doubleQuoted, singleQuoted, bare] of markup.matchAll(attributes)) {
      const key = name.toLowerCase();
      if (!values.has(key)) values.set(key, doubleQuoted ?? singleQuoted ?? bare ?? '');
    }
    if (script !== undefined && values.has('src')) {
      yield { reference: values.get('src'), stylesheet: false };
    } else if (link !== undefined && values.get('rel')?.toLowerCase().split(/\s+/).includes('stylesheet') && values.has('href')) {
      yield { reference: values.get('href'), stylesheet: true };
    }
  }
}

async function validateEntryDependencies(candidate) {
  const app = path.join(candidate, 'resources', 'app');
  const realApp = await fs.realpath(app);
  const checked = new Set();
  const stylesheets = new Set();
  const entry = path.join(app, 'index.html');
  const queue = [...entryReferences(await fs.readFile(entry, 'utf8'))].map(ref => ({ ...ref, from: entry }));
  for (const { reference, stylesheet, from } of queue) {
    const specifier = reference.trim();
    const source = ` (referenced by "${path.relative(app, from)}")`;
    if (from === entry && (!specifier || specifier.startsWith('#'))) throw new Error(`Invalid packaged dependency "${reference}"${source}`);
    if (!specifier || specifier.startsWith('//') || specifier.startsWith('#')) continue;
    const url = new URL(specifier, pathToFileURL(from));
    if (url.protocol !== 'file:') continue;
    const location = fileURLToPath(url);
    if (!contains(app, location)) throw new Error(`Packaged dependency "${reference}" resolves outside the app${source}`);
    if (!checked.has(location)) {
      const realLocation = await requirePackagedFile(candidate, location, source);
      if (!contains(realApp, realLocation)) {
        throw new Error(`Packaged dependency "${reference}" resolves outside the app${source}`);
      }
      checked.add(location);
    }
    if (stylesheet && !stylesheets.has(location)) {
      stylesheets.add(location);
      const css = (await fs.readFile(location, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
      const urls = /(@import\s+)(?:"([^"]*)"|'([^']*)')|(@import\s+)?url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi;
      for (const [, quotedImport, importDouble, importSingle, urlImport, urlDouble, urlSingle, bare] of css.matchAll(urls)) {
        queue.push({ reference: importDouble ?? importSingle ?? urlDouble ?? urlSingle ?? bare,
          stylesheet: Boolean(quotedImport || urlImport), from: location });
      }
    }
  }
}

async function validateCandidate(candidate) {
  if (!await existingDirectory(candidate)) throw new Error(`Missing package candidate at "${candidate}"`);
  const realCandidate = await fs.realpath(candidate);
  for (const file of REQUIRED_FILES) {
    const location = await requirePackagedFile(realCandidate, path.join(realCandidate, file));
    if (!contains(realCandidate, location)) throw new Error(`Packaged file "${file}" resolves outside "${candidate}"`);
  }
  const manifest = JSON.parse(await fs.readFile(path.join(candidate, 'resources/app/package.json'), 'utf8'));
  if (manifest.main !== 'electron/main.js' || manifest.version !== version) {
    throw new Error(`Unexpected app entry point or version in "${candidate}"`);
  }
  await validateEntryDependencies(realCandidate);
}

async function acquirePublishLock(target) {
  const lock = path.join(path.dirname(target), `${WORK_PREFIX}${pathKey(path.basename(target))}.lock`);
  const deadline = Date.now() + 30000;
  for (;;) {
    try {
      await fs.mkdir(lock);
      return () => fs.rmdir(lock);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for package publication lock "${lock}"`);
      await delay(100);
    }
  }
}

async function publishCandidate(candidate, target, { rename = fs.rename } = {}) {
  target = path.join(await fs.realpath(path.dirname(target)), path.basename(target));
  candidate = path.resolve(candidate);
  if (contains(target, candidate) || contains(candidate, target)) {
    throw new Error('The candidate and installed package must be separate directories');
  }
  await validateCandidate(candidate);
  const unlock = await acquirePublishLock(target);
  try {
    if (!await existingDirectory(target)) {
      await rename(candidate, target);
      return;
    }

    const backupRoot = await fs.mkdtemp(path.join(path.dirname(target), `${WORK_PREFIX}backup-`));
    const backup = path.join(backupRoot, 'previous');
    let promoted = false;
    try {
      const releaseOld = await holdWindowsTree(target);
      // NTFS may reject a directory rename while descendants have open handles.
      await releaseOld();
      await rename(target, backup);
      try {
        // Catch a handle opened between the first check and the old tree's move.
        // Keep delete-share enforcement active until the candidate is promoted.
        const releaseBackup = await holdWindowsTree(backup);
        try {
          await rename(candidate, target);
          promoted = true;
        } finally {
          await releaseBackup();
        }
      } catch (promotionError) {
        try {
          await rename(backup, target);
        } catch (rollbackError) {
          throw new AggregateError([promotionError, rollbackError],
            `Package promotion failed (${promotionError.message}) and rollback failed (${rollbackError.message}). Previous package is at "${backup}"`);
        }
        throw promotionError;
      }
    } finally {
      if (promoted) {
        await removeWorkTree(backupRoot);
      } else {
        // Only remove the empty container. A failed move or rollback may leave
        // the original tree here, so recursive cleanup would be destructive.
        await fs.rmdir(backupRoot).catch(error => {
          if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') {
            console.warn(`Could not remove empty backup directory "${backupRoot}": ${error.message}`);
          }
        });
      }
    }
  } finally {
    await unlock();
  }
}

async function removeWorkTree(directory) {
  try {
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch (error) {
    console.warn(`Could not clean up "${directory}": ${error.message}`);
  }
}

function ignoreTree(relative) {
  const escaped = relative.split(path.sep).join('/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^/${escaped}(?:/|$)`, process.platform === 'win32' ? 'i' : '');
}

async function pack(requestedOut) {
  const root = await fs.realpath(ROOT);
  const lexicalOut = path.resolve(requestedOut);
  const lexicalTarget = path.join(lexicalOut, APP_DIR);
  if (contains(lexicalTarget, ROOT)) throw new Error('The package output would replace the app sources');
  await fs.mkdir(lexicalOut, { recursive: true });
  const out = await fs.realpath(lexicalOut);
  const target = path.join(out, APP_DIR);
  if (contains(target, root)) throw new Error('The package output would replace the app sources');

  const release = path.join(root, 'release');
  let workParent = out;
  if (contains(root, out) && !contains(release, out)) {
    workParent = path.join(out, 'release');
    await fs.mkdir(workParent, { recursive: true });
    if (!await existingDirectory(workParent)) throw new Error(`Missing staging directory "${workParent}"`);
  }

  const ignore = [
    /release\//, /test\//, /samples\//, /\.git\//, /assets\/make_icon.py/,
    /^\/release(?:\/|$)/i, /^\/tools\/pack\.js$/i,
    /(?:^|\/)Timaeus-win32-x64(?:\/|$)/i, /(?:^|\/)\.timaeus-pack-/i,
  ];
  for (const [source, output] of [[ROOT, lexicalOut], [root, out]]) {
    const relative = path.relative(source, output);
    if (relative && contains(source, output)) ignore.push(ignoreTree(relative));
  }

  const electronPackager = require('electron-packager');
  for (let attempt = 1; attempt <= 3; attempt++) {
    const work = await fs.mkdtemp(path.join(workParent, `${WORK_PREFIX}build-`));
    const packTmp = contains(root, work)
      ? await fs.mkdtemp(path.join(os.tmpdir(), `${WORK_PREFIX}tmp-`))
      : path.join(work, 'tmp');
    try {
      const stagedOut = path.join(work, 'out');
      const expected = path.join(stagedOut, APP_DIR);
      let result;
      try {
        result = await electronPackager({
          dir: root, name: 'Timaeus', platform: 'win32', arch: 'x64',
          out: stagedOut, tmpdir: packTmp, overwrite: true,
          icon: path.join(root, 'assets', 'icon.ico'), appVersion: version,
          derefSymlinks: true, prune: true, ignore,
        });
      } catch (error) {
        if (attempt === 3 || !isTransientRceditError(error)) throw error;
        console.warn(`rcedit could not update the staged executable. Retrying with fresh staging (${attempt}/2).`);
        await delay(attempt * 350);
        continue;
      }
      if (result.length !== 1 || result[0] !== expected) throw new Error('Unexpected electron-packager output');
      await publishCandidate(expected, target);
      return target;
    } finally {
      await removeWorkTree(work);
      if (packTmp !== path.join(work, 'tmp')) await removeWorkTree(packTmp);
    }
  }
}

function isTransientRceditError(error) {
  if (process.platform !== 'win32' || !/rcedit(?:-x64)?\.exe$/i.test(error.cmd || '')) return false;
  const diagnostic = [error.stdout, error.stderr, error.originalError?.message].join('\n');
  return /(?:access is denied|permission denied|sharing violation|used by another process|unable to commit changes|could not open|failed to open|(?:EPERM|EACCES|EBUSY))/i.test(diagnostic);
}

function outputFromArgs(args, env = process.env) {
  if (args.length === 0) return env.TIMAEUS_PACK_OUT || path.join(ROOT, 'release');
  if (args.length === 2 && args[0] === '--out' && args[1] && !args[1].startsWith('--')) return args[1];
  if (args.length === 1 && args[0].startsWith('--out=') && args[0].length > 6) return args[0].slice(6);
  throw new Error('Usage: node tools/pack.js [--out DIRECTORY]');
}

if (require.main === module) {
  Promise.resolve().then(() => pack(outputFromArgs(process.argv.slice(2))))
    .then(target => console.log(`Packaged ${target}`))
    .catch(error => {
      console.error(error.message);
      process.exitCode = 1;
    });
}

module.exports = { APP_DIR, REQUIRED_FILES, outputFromArgs, publishCandidate };
