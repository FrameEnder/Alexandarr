import { test } from 'node:test';
import assert from 'node:assert';
import { decide, digestText, matcher, splitKey } from '../src/savesync.ts';

test('a game\'s saves are found by its file names', () => {
  const re = new RegExp(matcher(['Pocket Comet (Europe)', 'Disc [1]'], false)!, 'i');
  for (const ok of ['Pocket Comet (Europe).srm', 'pocket comet (europe).SAV', 'Disc [1].mcd']) assert.ok(re.test(ok), ok);
  for (const no of ['Pocket Comet (Europe).png', 'Pocket Comet (Europe).state1', 'Pocket Comet (USA).srm', 'xPocket Comet (Europe).srm']) assert.ok(!re.test(no), no);
  const st = new RegExp(matcher(['Pocket Comet (Europe)'], true)!, 'i');
  for (const ok of ['Pocket Comet (Europe).state', 'Pocket Comet (Europe).state3', 'Pocket Comet (Europe).state.auto']) assert.ok(st.test(ok), ok);
  assert.equal(matcher([], true), null);
});

test('the digest ignores order and skipped files', () => {
  const a = digestText([{ path: 'b', sha: '2' }, { path: 'a', sha: '1' }, { path: 'g/mapping.yaml', sha: '9' }], (p) => p.endsWith('mapping.yaml'));
  assert.equal(a, 'a\t1\nb\t2\n');
  assert.deepEqual(splitKey('retroarch-saves/mGBA/x.srm'), ['retroarch-saves', 'mGBA/x.srm']);
});

test('each device knows when to push, pull or ask', () => {
  const head = { rev: 5, digest: 'H' };
  assert.equal(decide({ digest: 'L', count: 2 }, null), 'push');
  assert.equal(decide({ digest: '', count: 0 }, null), 'empty');
  assert.equal(decide({ digest: 'H', count: 2 }, head, { rev: 5, digest: 'H' }), 'idle');
  assert.equal(decide({ digest: 'H', count: 2 }, head), 'adopt');
  assert.equal(decide({ digest: 'L', count: 2 }, head, { rev: 5, digest: 'H' }), 'push');
  assert.equal(decide({ digest: 'H', count: 2 }, { rev: 6, digest: 'N' }, { rev: 5, digest: 'H' }), 'pull');
  assert.equal(decide({ digest: '', count: 0 }, head), 'pull');
  assert.equal(decide({ digest: '', count: 0 }, head, { rev: 5, digest: 'H' }), 'idle');
  // Both changed since the last sync, or a device that never synced has different files.
  assert.equal(decide({ digest: 'L', count: 2 }, { rev: 6, digest: 'N' }, { rev: 5, digest: 'H' }), 'conflict');
  assert.equal(decide({ digest: 'L', count: 2 }, head), 'conflict');
});
