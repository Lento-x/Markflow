// Sandboxed print pages get no document or filesystem bridge.
'use strict';
const { ipcRenderer } = require('electron');
window.addEventListener('load', async () => {
  await Promise.all(Array.from(document.images, image => {
    if (image.complete) return;
    return new Promise(resolve => {
      image.addEventListener('load', resolve, { once: true });
      image.addEventListener('error', resolve, { once: true });
    });
  }));
  ipcRenderer.send('print:ready');
}, { once: true });
