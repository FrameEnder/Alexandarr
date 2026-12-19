import { test } from 'node:test';
import assert from 'node:assert';
import { detect } from '../src/platformdirs.ts';

const P = ['Game Boy Advance', 'SNES', 'PlayStation', 'PlayStation 2', 'Nintendo Switch', 'GameCube', 'Mega Drive / Genesis', 'PC (Windows)', 'Nintendo DS'];
const d = (rel: string, exts: Record<string, number> = {}) => ({ rel, root: `/dl/${rel}`, exts, files: Object.values(exts).reduce((a, b) => a + b, 0) });

test('platform folders are recognised by name, by files, or both', () => {
  const r = detect([
    d('roms'), d('roms/gba', { gba: 40, sav: 10 }), d('roms/snes'), d('roms/psx', { chd: 12 }),
    d('Nintendo - GameCube'), d('Sony - PlayStation 2 (Redump)'), d('Genesis'), d('Windows Games'),
    // Named nothing useful, but full of Switch games.
    d('stuff', { nsp: 8, xci: 3, txt: 1 }),
    // Mixed files say nothing.
    d('misc', { gba: 2, nds: 2 }),
    // A deeper GBA folder loses to the shallower one.
    d('backup/old/gba', { gba: 5 }),
  ], P);
  assert.deepEqual(r.map((x) => [x.platform, x.rel, x.why]), [
    ['Game Boy Advance', 'roms/gba', 'both'],
    ['GameCube', 'Nintendo - GameCube', 'name'],
    ['Mega Drive / Genesis', 'Genesis', 'name'],
    ['Nintendo Switch', 'stuff', 'files'],
    ['PC (Windows)', 'Windows Games', 'name'],
    ['PlayStation', 'roms/psx', 'name'],
    ['PlayStation 2', 'Sony - PlayStation 2 (Redump)', 'name'],
    ['SNES', 'roms/snes', 'name'],
  ]);
});

test('a name and files that disagree are left alone, and unknown platforms are ignored', () => {
  assert.deepEqual(detect([d('gba', { nds: 9 }), d('n64', { z64: 3 })], P), []);
});
