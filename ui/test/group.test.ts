import { test } from 'node:test';
import assert from 'node:assert';
import { bundle, group, isJunk, platformOf, type Loose } from '../src/group.ts';

const f = (path: string, size = 10): Loose => { const i = path.lastIndexOf('/'); return { token: path, name: path.slice(i + 1), dir: i < 0 ? '' : path.slice(0, i), size }; };
const run = (...p: (string | Loose)[]) => group(p.map((x) => (typeof x === 'string' ? f(x) : x))).map((b) => [b.name, b.files.length]);

test('every ROM is its own game', () => assert.deepEqual(run('Tetris (World).gb', 'SNES/Super Mario World (USA).sfc', 'SNES/Super Metroid (USA).zip', 'Final Fantasy II (USA).sfc', 'Final Fantasy III (USA).sfc'),
  [['Final Fantasy II (USA).sfc', 1], ['Final Fantasy III (USA).sfc', 1], ['Super Mario World (USA).sfc', 1], ['Super Metroid (USA).zip', 1], ['Tetris (World).gb', 1]]));
test('the same name on two systems stays apart', () => assert.deepEqual(run('Aladdin (USA).sfc', 'Aladdin (USA).md'), [['Aladdin (USA).md', 1], ['Aladdin (USA).sfc', 1]]));
test('discs are one game', () => assert.deepEqual(run('Final Fantasy VII (USA) (Disc 1).chd', 'Final Fantasy VII (USA) (Disc 2).chd', 'Final Fantasy VII (USA) (Disc 3).chd', 'Final Fantasy VII (USA).m3u', 'Final Fantasy VIII (USA) (Disc 1).chd'),
  [['Final Fantasy VII (USA)', 4], ['Final Fantasy VIII (USA) (Disc 1).chd', 1]]));
test('cue and tracks', () => assert.deepEqual(run('Ridge Racer (USA).cue', 'Ridge Racer (USA) (Track 1).bin', 'Ridge Racer (USA) (Track 02).bin', 'Wipeout.cue', 'Wipeout.bin'), [['Ridge Racer (USA)', 3], ['Wipeout', 2]]));
test('discs in folders of their own keep those folders', () => {
  const b = group(['PSX/Riven (Disc 1)/game.cue', 'PSX/Riven (Disc 1)/game.bin', 'PSX/Riven (Disc 2)/game.cue', 'PSX/Riven (Disc 2)/game.bin'].map((p) => f(p)));
  assert.deepEqual(b.map((x) => x.name), ['Riven']);
  assert.equal(new Set(b[0].items.map((i) => i.path)).size, 4);
});
test('Dreamcast folders', () => assert.deepEqual(run('DC/Crazy Taxi/disc.gdi', 'DC/Crazy Taxi/track01.bin', 'DC/Crazy Taxi/track02.raw', 'DC/Ikaruga/disc.gdi', 'DC/Ikaruga/track01.bin'), [['Crazy Taxi', 3], ['Ikaruga', 2]]));
test('Switch games with updates and add-ons', () => assert.deepEqual(run('Star Quest [010074F013262000][v0].nsp', 'upd/Star Quest [010074F013262800][v65536].nsp', 'Star Quest DLC [010074F013263001][v0].nsp', 'Other [0100A3D008C5C000].xci'),
  [['Other [0100A3D008C5C000].xci', 1], ['Star Quest [010074F013262000][v0]', 3]]));
test('split archives and GOG installers', () => assert.deepEqual(run('Big.7z.001', 'Big.7z.002', 'Old.part1.rar', 'Old.part2.rar', 'setup_myst_1.0.exe', 'setup_myst_1.0-1.bin', 'setup_myst_1.0-2.bin', 'setup_riven_2.0.exe'),
  [['Big', 2], ['Old', 2], ['setup_myst_1.0', 3], ['setup_riven_2.0.exe', 1]]));
test('sequels and lookalikes are not merged', () => assert.deepEqual(run('Mega Man 2.nes', 'Mega Man 3.nes', 'Half-Life.zip', 'Half-Life 2.zip', 'Sonic CD.chd', 'Catalog-1.bin').length, 6));
test('notes, pictures and saves are left out', () => {
  for (const p of ['readme.txt', 'README.md', 'box.png', 'Zelda.srm', '.DS_Store', 'gamelist.xml', 'a/.trash/x.sfc', '__MACOSX/x.sfc']) assert.ok(isJunk(f(p)), p);
  assert.ok(isJunk(f('empty.sfc', 0)));
  for (const p of ['Sonic.md', 'x.iso', 'x.zip', 'x.cue', 'x.gba']) assert.ok(!isJunk(f(p)), p);
});
test('the folder names the console of a disc image', () => {
  const p = (path: string) => platformOf(group([f(path)])[0]);
  for (const [a, b] of [['PSX/x.chd', 'PlayStation'], ['ROMs/Sony - PlayStation 2/x.iso', 'PlayStation 2'], ['PS4 Games/x.pkg', 'PlayStation 4'], ['ps5/Sub Folder/x.pkg', 'PlayStation 5'], ['Microsoft - Xbox 360/x.iso', 'Xbox 360'], ['Nintendo - GameCube/x.iso', 'GameCube'], ['PS2 (USA)/x.iso', 'PlayStation 2'],
    ['x.iso', ''], ['Downloads/x.iso', ''], ['GB/Tetris.gbc', ''], ['Saturn/x.cue', 'Saturn']]) assert.equal(p(a), b, a);
});
test('one game by hand', () => assert.deepEqual(bundle('x', [f('a/r.bin'), f('b/r.bin')]).items.map((i) => i.path), ['a/r.bin', 'b/r.bin']));
test('nothing is lost and ten thousand files are quick', () => {
  const many = Array.from({ length: 10000 }, (_, i) => f(`S${i % 40}/Game ${i} (USA).sfc`));
  const t = performance.now();
  assert.equal(group(many).reduce((a, b) => a + b.files.length, 0), 10000);
  assert.ok(performance.now() - t < 3000);
});
