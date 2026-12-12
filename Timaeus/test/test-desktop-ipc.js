'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createDesktopIPC } = require('../electron/desktop-ipc');

function setup(timeout = 2000) {
  const main = new EventEmitter();
  const sent = [];
  const frame = { send(channel, packet) {
    assert.equal(channel, 'desktop:request');
    sent.push(packet);
  } };
  const sender = { mainFrame: frame, isDestroyed: () => false, isCrashed: () => false };
  const w = { webContents: sender, isDestroyed: () => false, generation: 1 };
  const ipc = createDesktopIPC(main, win => win.generation, timeout);
  const reply = (packet, value, overrides) => main.emit('desktop:reply',
    { sender, senderFrame: frame, ...overrides }, { id: packet.id, ok: true, value });
  return { w, ipc, sent, reply };
}

test('desktop responses require matching request, window, frame and epoch', async () => {
  const { w, ipc, sent, reply } = setup();
  const a = ipc.request(w, 'pending'), b = ipc.request(w, 'pending');
  reply(sent[0], false, { sender: {} });
  reply(sent[0], false, { senderFrame: {} });
  reply(sent[1], false);
  reply(sent[1], true);
  reply(sent[0], true);
  assert.deepEqual(await Promise.all([a, b]), [true, false]);
  const stale = ipc.request(w, 'save');
  w.generation++;
  reply(sent[2], true);
  await assert.rejects(stale, { code: 'expired' });
});

test('malformed or cancelled quit replies cannot authorize shutdown', async () => {
  const { w, ipc, sent, reply } = setup();
  await assert.rejects(ipc.request(w, 'constructor'));
  await assert.rejects(ipc.request(w, 'quit', ['anything', 1]));
  const bad = ipc.request(w, 'quit', ['validate', 1]);
  reply(sent[0], 'true');
  await assert.rejects(bad, { code: 'invalid-reply' });
  const abort = new AbortController();
  const waiting = ipc.request(w, 'quit', ['prepare', 2], abort.signal);
  abort.abort();
  reply(sent[1], 'clean');
  await assert.rejects(waiting, { code: 'cancelled' });
  const open = ipc.request(w, 'open', ['a.md']);
  ipc.invalidate(w);
  await assert.rejects(open, { code: 'expired' });
});

test('a timeout releases its request and late replies cannot settle another call', async () => {
  const { w, ipc, sent, reply } = setup(15);
  await assert.rejects(ipc.request(w, 'pending'), { code: 'timeout' });
  const next = ipc.request(w, 'pending');
  reply(sent[0], false);
  reply(sent[1], true);
  assert.equal(await next, true);
});
