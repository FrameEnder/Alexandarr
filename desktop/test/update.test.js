'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const u = require('../src/update');
test('repository addresses', () => {
  const url = (s) => u.repoUrl(u.parseRepo(s));
  assert.equal(url('https://github.com/FrameEnder/Alexandarr/settings'), 'https://github.com/FrameEnder/Alexandarr');
  assert.equal(url('me/fork'), 'https://github.com/me/fork');
  assert.equal(url('https://git.example.org/me/fork.git'), 'https://git.example.org/me/fork');
  assert.equal(url('http://100.79.235.78:3769/me/fork'), 'http://100.79.235.78:3769/me/fork');
  for (const bad of ['', 'github.com', 'http://example.org/a/b', 'ftp://x/a/b', 'https://github.com/one']) assert.throws(() => u.parseRepo(bad), bad);
});
test('versions', () => {
  assert.ok(u.newer('0.1.10', '0.1.9'));
  assert.ok(u.newer('v1.0.0', '0.9.9'));
  assert.ok(!u.newer('0.1.9', '0.1.9'));
  assert.ok(!u.newer('0.1.2', '0.1.10'));
});
test('releases on GitHub and Gitea', async () => {
  const seen = [];
  const f = async (a) => { seen.push(a); return { ok: true, status: 200, json: async () => ({ tag_name: 'v0.1.7', body: 'x', assets: [{ name: 'latest.yml' }] }) }; };
  assert.equal((await u.latest('https://github.com/a/b', f)).files, 'https://github.com/a/b/releases/download/v0.1.7/');
  assert.equal((await u.latest('https://git.example.org/a/b', f)).version, '0.1.7');
  assert.deepEqual(seen, ['https://api.github.com/repos/a/b/releases/latest', 'https://git.example.org/api/v1/repos/a/b/releases/latest']);
});
