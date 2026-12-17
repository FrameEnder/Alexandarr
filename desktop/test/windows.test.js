'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { safePath } = require('../src/transfers');
test('names Windows forbids are changed, not refused', { skip: process.platform !== 'win32' }, () => {
  const r = 'C:\\games\\x';
  assert.equal(safePath(r, 'a:b/c?.txt'), path.join(r, 'a_b', 'c_.txt'));
  assert.equal(safePath(r, 'aux.cfg'), path.join(r, '_aux.cfg'));
  assert.equal(safePath(r, 'dir. /end.'), path.join(r, 'dir__', 'end_'));
  for (const p of ['../x', 'C:/../../x', '..\\x']) assert.throws(() => safePath(r, p), p);
  assert.ok(safePath(r, 'C:/windows/x').startsWith(r + path.sep));
});
