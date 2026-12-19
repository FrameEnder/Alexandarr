'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { scan } = require('../src/scan');

const sha = (b, a = 'sha256') => crypto.createHash(a).update(b).digest();
test('only files with a matching size and first chunk are fully hashed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-scan-'));
  const chunk = 1024, rom = crypto.randomBytes(2500), other = crypto.randomBytes(2500), sfc = crypto.randomBytes(300);
  fs.mkdirSync(path.join(dir, 'a/b'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'a/b/game.gba'), rom);
  fs.writeFileSync(path.join(dir, 'a/copy.gba'), rom);
  fs.writeFileSync(path.join(dir, 'same-size.bin'), other);
  fs.writeFileSync(path.join(dir, 'Tale.sfc'), sfc);
  const parts = [0, 1, 2].map((i) => sha(rom.subarray(i * chunk, (i + 1) * chunk)));
  const whole = sha(Buffer.concat(parts)).toString('hex');
  const seen = [];
  const found = await scan({ roots: [dir], chunk, sizes: [[2500, [parts[0].toString('hex')]]], inner: [300] }, (p) => seen.push(p));
  const rel = (f) => ({ ...f, path: path.relative(dir, f.path).split(path.sep).join('/') });
  assert.deepEqual(found.map(rel).sort((x, y) => (x.path < y.path ? -1 : 1)), [
    { path: 'Tale.sfc', size: 300, sha1: sha(sfc, 'sha1').toString('hex') },
    { path: 'a/b/game.gba', size: 2500, whole },
    { path: 'a/copy.gba', size: 2500, whole },
  ]);
  assert.ok(seen.at(-1).files === 4);
  fs.rmSync(dir, { recursive: true, force: true });
});
