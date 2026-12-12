/* Timaeus - byte-preserving document text formats. */
'use strict';
const { isUtf8 } = require('node:buffer');

const boms = {
  utf8: Buffer.from([0xef, 0xbb, 0xbf]),
  utf16le: Buffer.from([0xff, 0xfe]),
  utf16be: Buffer.from([0xfe, 0xff])
};

function describeEol(text) {
  const counts = new Map();
  const breaks = /\r\n|\n|\r/g;
  let match;
  while ((match = breaks.exec(text))) {
    counts.set(match[0], (counts.get(match[0]) || 0) + 1);
  }
  let dominantEol = null, max = 0;
  for (const [eol, count] of counts) {
    if (count > max) {
      dominantEol = eol;
      max = count;
    }
  }
  return { dominantEol, mixedEol: counts.size > 1 };
}

function decodeText(bytes) {
  const detected = Object.keys(boms).find(encoding => bytes.subarray(0, boms[encoding].length).equals(boms[encoding]));
  const encoding = detected || 'utf8';
  const body = detected ? bytes.subarray(boms[detected].length) : bytes;
  // Decode with replacement for preview, and validate the original bytes independently.
  const text = encoding === 'utf8' ? body.toString('utf8') :
    new TextDecoder(encoding === 'utf16le' ? 'utf-16le' : 'utf-16be', { ignoreBOM: true }).decode(body);
  const lossy = encoding === 'utf8' ? !isUtf8(body) : !encodeText(text, { encoding }).equals(body);
  return { text, format: { encoding, bom: !!detected, ...describeEol(text), lossy } };
}

function encodeText(text, { encoding = 'utf8', bom = false } = {}) {
  if (!Object.hasOwn(boms, encoding)) throw new Error('不支持的文件编码。');
  const body = Buffer.from(text, encoding === 'utf8' ? 'utf8' : 'utf16le');
  if (encoding === 'utf16be') body.swap16();
  return bom ? Buffer.concat([boms[encoding], body]) : body;
}

module.exports = { decodeText, encodeText, describeEol };
