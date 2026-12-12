'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
module.exports = function install(page) {
  page.window.MF = {};
  for (const name of ['document-session', 'desktop-requests']) {
    const filename = require.resolve('../js/' + name);
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), page, { filename });
  }
  return page;
};
