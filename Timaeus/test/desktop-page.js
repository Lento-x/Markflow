'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { bindDesktop } = require('../electron/desktop-ipc');
module.exports = function install(page, sender, reply) {
  const renderer = new EventEmitter();
  const frame = sender.mainFrame = { send: (channel, packet) => renderer.emit(channel, {}, structuredClone(packet)) };
  renderer.send = (channel, data) => reply(channel, { sender, senderFrame: frame }, structuredClone(data));
  page.window.PF = { registerDesktop(dispatch) {
    bindDesktop(renderer, async (method, args) => {
      const result = await dispatch(method, args);
      if (page.beforeReply) await page.beforeReply(method, args);
      return result;
    });
  } };
  page.window.MF = {};
  for (const name of ['document-session', 'desktop-requests']) {
    const filename = require.resolve('../js/' + name);
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), page, { filename });
  }
  return page;
};
