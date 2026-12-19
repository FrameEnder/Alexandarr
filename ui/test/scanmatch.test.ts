import { test } from 'node:test';
import assert from 'node:assert';
import { matchFound, probe, type Fingerprints } from '../src/scanmatch.ts';

const x: Fingerprints = {
  chunk: 8,
  versions: {
    1: { game_id: 10, title: 'Pocket Comet', label: '', kind: 'file', platform: 'Game Boy Advance', files: 1 },
    2: { game_id: 20, title: 'Test Quest', label: 'Patch 2', kind: 'folder', platform: 'Linux', files: 3 },
    3: { game_id: 30, title: 'Tale', label: '', kind: 'file', platform: 'SNES', files: 1 },
    4: { game_id: 40, title: 'Disc Quest', label: '', kind: 'folder', platform: 'PlayStation', files: 2 },
  },
  files: [
    { v: 1, i: 0, p: 'Pocket Comet (Europe).gba', s: 100, f: 'a', w: 'A' },
    { v: 2, i: 0, p: 'data.pak', s: 200, f: 'b', w: 'B' },
    { v: 2, i: 1, p: 'bin/run.sh', s: 50, f: 'c', w: 'C' },
    { v: 2, i: 2, p: 'README', s: 100, f: 'a', w: 'D' },
    { v: 3, i: 0, p: 'Tale.zip', s: 70, f: 'z', w: 'Z' },
    { v: 4, i: 0, p: 'Disc Quest.bin', s: 900, f: 'q', w: 'Q' },
    { v: 4, i: 1, p: 'Disc Quest.cue', s: 90, f: 'r', w: 'R' },
  ],
  inner: [{ v: 3, i: 0, p: 'Tale (USA).sfc', s: 1024, h: 'abc' }],
};

test('the probe lists each size once with its first-chunk hashes', () => {
  const p = probe(x);
  assert.deepEqual(p.sizes.find(([s]) => s === 100)?.[1].sort(), ['a']);
  assert.deepEqual(p.inner, [1024]);
});

test('games are found as files, whole folders and ROMs from archives, in every place they are', () => {
  const m = matchFound(x, [
    { path: '/roms/gba/Pocket Comet (Europe).gba', size: 100, whole: 'A' },
    { path: '/backup/pc.gba', size: 100, whole: 'A' },
    { path: 'D:\\Games\\Test Quest\\data.pak', size: 200, whole: 'B' },
    { path: 'D:\\Games\\Test Quest\\bin\\run.sh', size: 50, whole: 'C' },
    { path: 'D:\\Games\\Test Quest\\README', size: 100, whole: 'D' },
    // Missing a file: not a complete copy.
    { path: '/old/Test Quest/data.pak', size: 200, whole: 'B' },
    { path: '/roms/snes/Tale (USA).sfc', size: 1024, sha1: 'ABC' },
    { path: '/roms/psx/Disc Quest.bin', size: 900, whole: 'Q' },
    { path: '/roms/psx/Disc Quest.cue', size: 90, whole: 'R' },
  ]);
  const dq = m.find((r) => r.title === 'Disc Quest')!;
  assert.deepEqual([dq.how, dq.path, dq.files], ['files', '/roms/psx/Disc Quest.cue', ['/roms/psx/Disc Quest.bin', '/roms/psx/Disc Quest.cue']], 'loose files, never the shared psx folder');
  assert.deepEqual(m.map((r) => [r.title, r.path, r.how]), [
    ['Disc Quest', '/roms/psx/Disc Quest.cue', 'files'],
    ['Pocket Comet', '/backup/pc.gba', 'file'],
    ['Pocket Comet', '/roms/gba/Pocket Comet (Europe).gba', 'file'],
    ['Tale', '/roms/snes/Tale (USA).sfc', 'archive'],
    ['Test Quest', 'D:\\Games\\Test Quest', 'folder'],
  ]);
  assert.equal(m.find((r) => r.title === 'Test Quest')!.size, 350);
});
