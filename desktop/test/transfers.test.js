'use strict';
// Runs against a real server: ALEXANDARR_BIN points at the binary.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { Engine, safePath } = require('../src/transfers');
const { call, probe } = require('../src/net');

const BIN = process.env.ALEXANDARR_BIN ?? path.join(__dirname, '../../server/target/debug/alexandarr');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alx-'));
let child, server, port;
const boot = async () => {
  child = spawn(BIN, { env: { ...process.env, ALEXANDARR_DATA: path.join(dir, 'data'), ALEXANDARR_LIBRARY: path.join(dir, 'lib'), ALEXANDARR_PORT: String(port), ALEXANDARR_ADMIN_USER: 'bob', ALEXANDARR_ADMIN_PASSWORD: 'correct-horse', ALEXANDARR_LOG: 'error' }, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) { try { return await probe(`127.0.0.1:${port}`); } catch { await new Promise((r) => setTimeout(r, 100)); } }
  throw new Error('server did not start');
};
const stop = () => new Promise((r) => { child.once('exit', r); child.kill('SIGKILL'); });
before(async () => {
  port = await new Promise((r) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
  const p = await boot();
  assert.equal(p.trusted, false);
  server = { url: p.url, fingerprint: p.fingerprint };
  server.key = (await call(server, 'POST', '/auth/login', { username: 'bob', password: 'correct-horse', want: 'key' })).api_key;
});
after(async () => { await stop(); fs.rmSync(dir, { recursive: true, force: true }); });

const engine = (n, o = {}) => new Engine({ dir: path.join(dir, n), getServer: () => server, ...o });
const settle = (e, id, want = 'done') => new Promise((ok, no) => {
  const f = () => { const t = e.list().find((x) => x.id === id); if (t?.state === want) { clearInterval(i); ok(t); } else if (t?.state === 'error') { clearInterval(i); no(new Error(t.error)); } };
  const i = setInterval(f, 20);
});
const tree = (root, rel = '') => fs.readdirSync(path.join(root, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((e) => { const r = path.join(rel, e.name); return e.isDirectory() ? [[`${r}/`], ...tree(root, r)] : [[r, crypto.createHash('sha256').update(fs.readFileSync(path.join(root, r))).digest('hex'), fs.statSync(path.join(root, r)).mode & 0o111 ? 'x' : '']]; });

function makeGame(name, big) {
  const g = path.join(dir, name);
  fs.mkdirSync(path.join(g, 'data/levels'), { recursive: true });
  fs.mkdirSync(path.join(g, 'empty folder'));
  fs.writeFileSync(path.join(g, 'run.sh'), '#!/bin/sh\n', { mode: 0o755 });
  fs.writeFileSync(path.join(g, 'zero.bin'), '');
  fs.writeFileSync(path.join(g, 'data/big.pak'), crypto.randomBytes(big));
  for (let i = 0; i < 3000; i++) fs.writeFileSync(path.join(g, 'data/levels', `niveau é ${i}.dat`), crypto.randomBytes(i % 700));
  return g;
}

let version, source;
test('a folder goes up and comes back the same', async () => {
  source = makeGame('Test Quest', 90e6);
  const e = engine('a');
  const up = await settle(e, e.upload({ server: 's', source, title: '' }));
  version = up.version_id;
  const t = performance.now();
  const down = await settle(e, e.download({ server: 's', version_id: version, game_id: up.game_id, title: 'Test Quest', target: path.join(dir, 'out') }));
  console.log(`download: ${(down.size / 1e3 / (performance.now() - t)).toFixed(0)} MB/s on this machine, debug server`);
  assert.deepEqual(tree(down.path), tree(source));
  assert.equal(path.basename(down.path), 'Test Quest');
  assert.equal(fs.readdirSync(path.join(dir, 'out')).filter((f) => f.endsWith('.alxpart')).length, 0);
  // Deleting it from this computer removes the folder and the download, and nothing else.
  fs.writeFileSync(path.join(dir, 'out', 'keep.txt'), 'mine');
  await e.act(down.id, 'delete');
  assert.equal(fs.existsSync(down.path), false);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'out')), ['keep.txt']);
  assert.equal(e.list().some((x) => x.id === down.id), false);
});

test('an upload survives the server being killed, and the app restarting', async () => {
  const src = makeGame('Second Quest', 120e6);
  const a = engine('b', { connections: 2 });
  const id = a.upload({ server: 's', source: src, title: '' });
  while ((a.list()[0]?.done ?? 0) < 30e6) await new Promise((r) => setTimeout(r, 5));
  await stop();
  await boot();
  await a.act(id, 'pause');
  const b = engine('b');
  assert.equal(b.list()[0].state, 'paused');
  await b.act(id, 'resume');
  const up = await settle(b, id);
  const r = await call(server, 'POST', `/versions/${up.version_id}/verify`);
  assert.deepEqual(r, { ok: true, damaged: [] });
});

test('a download resumes, and repairs pieces damaged on disk', async () => {
  const a = engine('c', { connections: 1 });
  const id = a.download({ server: 's', version_id: version, game_id: 1, title: 'x', target: path.join(dir, 'out2') });
  while ((a.list()[0]?.done ?? 0) < 35e6) await new Promise((r) => setTimeout(r, 2));
  await a.act(id, 'pause');
  const part = path.join(dir, 'out2', fs.readdirSync(path.join(dir, 'out2'))[0]);
  const h = fs.openSync(path.join(part, 'data/big.pak'), 'r+');
  fs.writeSync(h, Buffer.from('damage'), 0, 6, 100);
  fs.closeSync(h);
  const b = engine('c');
  await b.act(id, 'resume');
  assert.deepEqual(tree((await settle(b, id)).path), tree(source));
});

test('damage on the server is noticed, not saved', async () => {
  const root = fs.readdirSync(path.join(dir, 'lib')).find((f) => f.startsWith('Test Quest'));
  const f = path.join(dir, 'lib', root, 'data/big.pak');
  const h = fs.openSync(f, 'r+');
  const was = Buffer.alloc(4); fs.readSync(h, was, 0, 4, 20e6); fs.writeSync(h, Buffer.from('oops'), 0, 4, 20e6);
  const r = await call(server, 'POST', `/versions/${version}/verify`);
  assert.deepEqual(r.damaged, ['data/big.pak']);
  fs.writeSync(h, was, 0, 4, 20e6); fs.closeSync(h);
});

test('a batch keeps its order, waits out a restart, and stops as one', async () => {
  const d = path.join(dir, 'roms'); fs.mkdirSync(d);
  const rom = (n, size) => { const p = path.join(d, n); fs.writeFileSync(p, crypto.randomBytes(size)); return p; };
  const list = Array.from({ length: 60 }, (_, i) => ({ server: 's', source: rom(`Game ${i} (USA).sfc`, 50000), title: '' }));
  list.push({ server: 's', title: '', source: { name: 'Two Discs', items: [{ path: 'd1.bin', from: rom('a.bin', 9e6) }, { path: 'd2/x.bin', from: rom('b.bin', 70) }] } });
  const e = engine('batch'); e.holdFor = 300;
  const told = []; e.on('done', (d) => told.push(d.count));
  await stop();
  const ids = e.uploadAll(list);
  while (!e.list().some((t) => /Trying again/.test(t.error))) await new Promise((r) => setTimeout(r, 10));
  assert.ok(e.list().every((t) => t.state !== 'error'), 'nothing fails while the server is away');
  await boot();
  const last = await settle(e, ids.at(-1));
  assert.ok(e.list().every((t) => t.state === 'done'));
  assert.deepEqual(told, [61], 'one notification for the batch');
  const games = ids.map((id) => e.list().find((t) => t.id === id).game_id);
  assert.deepEqual(games, [...games].sort((a, b) => a - b));
  const m = await call(server, 'GET', `/versions/${last.version_id}/manifest`);
  assert.deepEqual([m.name, m.kind, m.files.map((f) => f.path)], ['Two Discs', 'folder', ['d1.bin', 'd2/x.bin']]);
  assert.equal((await call(server, 'GET', `/games/${games[0]}`)).platform, 'SNES');
  const known = await call(server, 'POST', '/uploads/check', { files: [{ name: 'Game 7 (USA).sfc', size: 50000 }, { name: 'Game 99.sfc', size: 1 }] });
  assert.deepEqual(known, { known: [0] });

  const before = (await call(server, 'GET', '/games?per_page=1')).total;
  const f = engine('batch2');
  const more = f.uploadAll(list.slice(0, 60).map((x) => ({ ...x })));
  await f.act(more, 'cancel');
  assert.equal(f.list().length, 0);
  assert.ok((await call(server, 'GET', '/games?per_page=1')).total - before <= 1, 'cancelling a batch must not let the rest through');
  assert.deepEqual(await call(server, 'GET', '/uploads'), [], 'no unfinished upload is left on the server');
});

test('cancelling cleans up both ends', async () => {
  const e = engine('d');
  const id = e.download({ server: 's', version_id: version, game_id: 1, title: 'x', target: path.join(dir, 'out3') });
  while (!(e.list()[0]?.done > 0)) await new Promise((r) => setTimeout(r, 2));
  await e.act(id, 'cancel');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'out3')), []);
});

test('a different certificate is refused before the key is sent', async () => {
  const bad = { ...server, fingerprint: server.fingerprint.replace(/^../, server.fingerprint.startsWith('00') ? '11' : '00') };
  await assert.rejects(call(bad, 'GET', '/me'), { code: 'PIN' });
});

test('a new version only sends what changed', async () => {
  const e = engine('v2');
  const first = await settle(e, e.upload({ server: 's', source, title: '' }));
  fs.writeFileSync(path.join(source, 'run.sh'), '#!/bin/sh\necho patched\n', { mode: 0o755 });
  const up = await settle(e, e.upload({ server: 's', source, title: '', label: 'Patch 2', game_id: first.game_id }));
  assert.equal(up.game_id, first.game_id);
  const g = await call(server, 'GET', `/games/${first.game_id}`);
  const v = g.versions.find((x) => x.id === up.version_id);
  assert.ok(v.reused >= 88e6, `only ${v.reused} bytes were reused`);
  const down = await settle(e, e.download({ server: 's', version_id: up.version_id, game_id: up.game_id, title: 'Test Quest', target: path.join(dir, 'out-v2') }));
  assert.deepEqual(tree(down.path), tree(source));
});
test('a game found on this computer is linked as installed, once, and can be deleted', async () => {
  const e = engine('link');
  const where = path.join(dir, 'found', 'Test Quest');
  fs.cpSync(source, where, { recursive: true });
  const [id] = await e.link([{ server: 's', version_id: 5, game_id: 7, title: 'Test Quest', size: 10, path: where }]);
  const again = await e.link([{ server: 's', version_id: 5, game_id: 7, title: 'Test Quest', size: 10, path: where + path.sep }]);
  assert.deepEqual(again, [id]);
  const j = e.list().find((x) => x.id === id);
  assert.equal(j.state, 'done'); assert.equal(j.path, where); assert.equal(j.linked, true);
  await e.act(id, 'delete');
  assert.ok(!fs.existsSync(where));
});
test('unsafe paths from a server are refused', () => {
  for (const p of ['../x', '/etc/passwd', 'a/../../x', '', 'a//b', '..\\x']) assert.throws(() => safePath('/tmp/root', p), p);
  assert.equal(safePath('/tmp/root', 'a/b.txt'), path.resolve('/tmp/root/a/b.txt'));
});

test('an upload whose finish was missed is not sent again as a new game', async () => {
  const src = path.join(dir, 'Ultra Moon');
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, 'Ultra Moon.3ds'), crypto.randomBytes(300000));
  const e = engine('missed');
  const id = await e.upload({ server: 's', source: src, title: 'Ultra Moon' });
  const first = await settle(e, id);
  const before = (await call(server, 'GET', '/games')).total;
  // As if the app never heard the server finish: the job runs again with the same upload.
  const j = e.jobs.get(id);
  j.state = 'queued'; j.game_id = undefined; j.version_id = undefined;
  e.next();
  const again = await settle(e, id);
  assert.equal(again.version_id, first.version_id);
  assert.equal((await call(server, 'GET', '/games')).total, before, 'no new game');
  // And the same files uploaded from scratch land on the game that's there.
  const fresh = await settle(e, await e.upload({ server: 's', source: src, title: 'Ultra Moon copy' }));
  assert.equal(fresh.version_id, first.version_id);
  assert.equal((await call(server, 'GET', '/games')).total, before);
});

test('a disc game with several files goes loose into its platform folder, and deleting it takes only its files', async () => {
  const src = path.join(dir, 'Disc Quest');
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, 'Disc Quest (USA).cue'), 'FILE "Disc Quest (USA) (Track 1).bin" BINARY\nFILE "Disc Quest (USA) (Track 2).bin" BINARY\n');
  fs.writeFileSync(path.join(src, 'Disc Quest (USA) (Track 1).bin'), crypto.randomBytes(200000));
  fs.writeFileSync(path.join(src, 'Disc Quest (USA) (Track 2).bin'), crypto.randomBytes(9000));
  fs.writeFileSync(path.join(src, 'readme.txt'), 'thanks for downloading');
  const e = engine('flatdisc');
  const up = await settle(e, e.upload({ server: 's', source: src, title: 'Disc Quest' }));
  const psx = path.join(dir, 'roms', 'psx');
  fs.mkdirSync(psx, { recursive: true });
  fs.writeFileSync(path.join(psx, 'Other Game.chd'), 'not ours');
  const a = await settle(e, e.download({ server: 's', version_id: up.version_id, game_id: up.game_id, title: 'Disc Quest', target: psx, flat: true }));
  assert.equal(a.path, path.join(psx, 'Disc Quest (USA).cue'), 'the .cue is what front ends list');
  assert.deepEqual(fs.readdirSync(psx).sort(), ['Disc Quest (USA) (Track 1).bin', 'Disc Quest (USA) (Track 2).bin', 'Disc Quest (USA).cue', 'Other Game.chd']);
  // The same game again: its names are taken, so this copy keeps a folder rather than being renamed.
  const b = await settle(e, e.download({ server: 's', version_id: up.version_id, game_id: up.game_id, title: 'Disc Quest', target: psx, flat: true }));
  assert.equal(b.path, path.join(psx, 'Disc Quest'));
  assert.ok(fs.existsSync(path.join(psx, 'Disc Quest', 'readme.txt')), 'a game in its own folder keeps every file');
  await e.act(a.id, 'delete');
  assert.deepEqual(fs.readdirSync(psx).sort(), ['Disc Quest', 'Other Game.chd']);
  await e.act(b.id, 'delete');
  assert.deepEqual(fs.readdirSync(psx), ['Other Game.chd']);
});

test('games deleted by hand drop off the list, and a missing drive changes nothing', async () => {
  const e = engine('recheck');
  const roms = path.join(dir, 'recheck', 'psx');
  fs.mkdirSync(roms, { recursive: true });
  const one = path.join(roms, 'Solo.chd'), cue = path.join(roms, 'Duo.cue'), bin = path.join(roms, 'Duo.bin');
  for (const f of [one, cue, bin]) fs.writeFileSync(f, 'x');
  const [a] = await e.link([{ server: 's', version_id: 1, game_id: 1, title: 'Solo', size: 1, path: one }]);
  const [b] = await e.link([{ server: 's', version_id: 2, game_id: 2, title: 'Duo', size: 2, path: cue, files: [cue, bin] }]);
  // On a drive that isn't mounted: left alone.
  const [c] = await e.link([{ server: 's', version_id: 3, game_id: 3, title: 'Away', size: 1, path: '/run/media/bob/NoSuchDrive/roms/gba/Away.gba' }]);
  assert.equal(await e.recheck(), 0);
  fs.rmSync(one); fs.rmSync(bin);
  assert.equal(await e.recheck(), 2);
  const ids = e.list().map((j) => j.id);
  assert.ok(!ids.includes(a), 'a game whose file is gone is forgotten');
  assert.equal(e.list().find((j) => j.id === b).missing, 1, 'a game missing some files is marked');
  assert.ok(ids.includes(c));
  // A whole platform folder deleted by hand: its games go too.
  fs.rmSync(cue);
  await e.recheck();
  assert.ok(!e.list().some((j) => j.id === b));
});

test('PC games and console folder dumps always keep their own folder', () => {
  const { flatPlan } = require('../src/transfers');
  const f = (...l) => l.map((p, i) => ({ path: p, size: i + 1 }));
  assert.equal(flatPlan(f('Game/game.exe', 'Game/data/level1.pak')), null);
  assert.equal(flatPlan(f('run.sh', 'data.pak')), null);
  assert.equal(flatPlan(f('BLUS30001/PS3_GAME/USRDIR/EBOOT.BIN', 'BLUS30001/PS3_DISC.SFB')), null);
  assert.equal(flatPlan(f('Game/code/app.rpx', 'Game/content/a.bin', 'Game/meta/meta.xml')), null);
  assert.equal(flatPlan(f('Disc 1/Track 01.bin', 'Disc 2/Track 01.bin')), null, 'two files with one name');
  assert.equal(flatPlan(f('readme.txt')), null, 'nothing worth keeping');
  const p = flatPlan(f('Saga (Disc 1).chd', 'Saga (Disc 2).chd', 'Saga.m3u', 'Saga.nfo'));
  assert.deepEqual(p, { keep: [0, 1, 2], main: 2 });
});

test('a single-file game goes straight into its platform folder', async () => {
  const rom = path.join(dir, 'Pocket Hero (USA).gba');
  fs.writeFileSync(rom, crypto.randomBytes(300000));
  const e = engine('flat');
  const up = await settle(e, e.upload({ server: 's', source: rom, title: '' }));
  const { subfolder } = require('../src/transfers');
  const target = subfolder(path.join(dir, 'roms'), 'gba/../../escape');
  assert.equal(target, path.join(dir, 'roms', 'gba', 'escape'));
  const a = await settle(e, e.download({ server: 's', version_id: up.version_id, game_id: up.game_id, title: 'Pocket Hero', target: subfolder(path.join(dir, 'roms'), 'gba'), flat: true }));
  assert.equal(a.path, path.join(dir, 'roms', 'gba', 'Pocket Hero (USA).gba'));
  const b = await settle(e, e.download({ server: 's', version_id: up.version_id, game_id: up.game_id, title: 'Pocket Hero', target: subfolder(path.join(dir, 'roms'), 'gba'), flat: true }));
  assert.equal(b.path, path.join(dir, 'roms', 'gba', 'Pocket Hero (USA) (2).gba'));
  assert.deepEqual(fs.readdirSync(path.join(dir, 'roms', 'gba')).sort(), ['Pocket Hero (USA) (2).gba', 'Pocket Hero (USA).gba']);
  assert.ok(fs.readFileSync(a.path).equals(fs.readFileSync(rom)));
  await e.act(b.id, 'delete');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'roms', 'gba')), ['Pocket Hero (USA).gba']);
});
