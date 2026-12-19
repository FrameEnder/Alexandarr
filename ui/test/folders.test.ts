import { test } from 'node:test';
import assert from 'node:assert';
import { folderFor, presetFolders } from '../src/folders.ts';

test('platform folders follow the chosen preset', () => {
  const plats = ['Game Boy Advance', 'GameCube', 'TurboGrafx-16', 'PC (Windows)'];
  const es = presetFolders('esde', plats);
  assert.deepEqual([es.map['Game Boy Advance'], es.map.GameCube, es.map['TurboGrafx-16']], ['gba', 'gc', 'tg16']);
  assert.equal(es.flat, true);
  const bat = presetFolders('batocera', plats);
  assert.deepEqual([bat.map.GameCube, bat.map['TurboGrafx-16']], ['gamecube', 'pcengine']);
  assert.equal(folderFor(presetFolders('none', plats), 'Game Boy Advance'), '');
  assert.equal(folderFor(null, 'SNES'), '');
  // A platform added later still gets a folder from the preset.
  assert.equal(folderFor(es, 'SNES'), 'snes');
  assert.equal(folderFor({ ...es, preset: 'custom', map: { ...es.map, 'Game Boy Advance': 'Handhelds/GBA' } }, 'Game Boy Advance'), 'Handhelds/GBA');
  assert.equal(folderFor(presetFolders('names', plats), 'Mega Drive / Genesis'), 'Mega Drive Genesis');
});

test('PC platforms are told apart from consoles', async () => {
  const { isPC } = await import('../src/folders.ts');
  for (const p of ['PC (Windows)', 'Windows', 'DOS', 'Linux', 'macOS', 'ScummVM', 'Steam']) assert.ok(isPC(p), p);
  for (const p of ['PlayStation', 'Game Boy Advance', 'Nintendo Switch', 'Dreamcast', 'PC Engine CD', 'PC-FX', 'PC-98', 'TurboGrafx-16']) assert.ok(!isPC(p), p);
});
