'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const saves = require('../src/saves');

test('save files are found by name, hashed, and written back safely', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-saves-'));
  fs.mkdirSync(path.join(dir, 'mGBA'));
  fs.writeFileSync(path.join(dir, 'mGBA', 'Pocket Comet (Europe).srm'), 'save');
  fs.writeFileSync(path.join(dir, 'Pocket Comet (Europe).png'), 'not a save');
  fs.writeFileSync(path.join(dir, 'Other Game.srm'), 'other');
  const l = await saves.list([{ key: 'saves', root: dir, match: '^(?:Pocket Comet \\(Europe\\))\\.(?:srm|sav)$' }]);
  assert.deepEqual(l.map((f) => [f.path, f.size]), [['saves/mGBA/Pocket Comet (Europe).srm', 4]]);
  assert.equal(l[0].sha, require('node:crypto').createHash('sha256').update('save').digest('hex'));
  assert.equal((await saves.list([{ key: '', root: dir, match: null }])).length, 3);
  await saves.write(dir, 'Cards/Mcd001.ps2', Buffer.from('card').toString('base64'));
  assert.equal(await saves.read(dir, 'Cards/Mcd001.ps2'), Buffer.from('card').toString('base64'));
  await assert.rejects(saves.write(dir, '../escape.srm', ''));
  assert.deepEqual(saves.existing([dir, path.join(dir, 'nope'), '~']), [dir, os.homedir()]);
  fs.rmSync(dir, { recursive: true, force: true });
});
