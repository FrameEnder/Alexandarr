'use strict';
// The main process must at least load: a mistake there stops the app before any window opens.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { execFileSync } = require('node:child_process');

test('every desktop source file parses', () => {
  for (const f of fs.readdirSync(path.join(__dirname, '../src')).filter((x) => x.endsWith('.js'))) execFileSync(process.execPath, ['--check', path.join(__dirname, '../src', f)]);
});

test('the main process loads with Electron stubbed out', () => {
  // Anything Electron: callable, any property, promises that never settle, so only load-time code runs.
  const stub = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? () => stub : k === Symbol.toPrimitive ? () => '' : stub), apply: () => stub, construct: () => stub });
  const resolve = Module._resolveFilename;
  Module._resolveFilename = function (req, ...a) { return req === 'electron' ? 'electron-stub' : resolve.call(this, req, ...a); };
  require.cache['electron-stub'] = { id: 'electron-stub', filename: 'electron-stub', loaded: true, exports: stub };
  try { assert.doesNotThrow(() => require('../src/main.js')); } finally { Module._resolveFilename = resolve; }
});
