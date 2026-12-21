'use strict';
// The transfer engine. It knows nothing about Electron, so it can run in a worker and under test.
//
// Files are cut into chunks with a SHA-256 each. Chunks are packed into requests of about 16 MB, so
// one big file and fifty thousand small ones both keep the line full, and several requests run at
// once. Every chunk is checked on arrival, and progress is kept on disk for resuming.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { call, request, readAll } = require('./net');

const PACK = 16 << 20, MAX_FRAMES = 2000, HEAD = 44;
const sha = (b) => crypto.createHash('sha256').update(b).digest();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const WIN = process.platform === 'win32';

/** Turns a path from the server into one inside `root`, or throws. Never trusts the server here. */
function safePath(root, rel) {
  const parts = String(rel).replace(/\\/g, '/').split('/').map((p) => {
    if (!p || p === '.' || p === '..' || /[\0-\x1f]/.test(p)) throw new Error(`The server sent an unsafe path: ${rel}`);
    if (!WIN) return p;
    let q = p.replace(/[<>:"|?*]/g, '_').replace(/[. ]+$/, (m) => '_'.repeat(m.length));
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(q)) q = `_${q}`;
    return q;
  });
  const full = path.resolve(root, ...parts);
  if (!full.startsWith(path.resolve(root) + path.sep)) throw new Error(`The server sent an unsafe path: ${rel}`);
  return full;
}
const UNREACHABLE = new Set(['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'ENOTFOUND', 'EAI_AGAIN']);
/** A subfolder of root, made only of safe names, never outside it. */
function subfolder(root, rel) {
  const parts = String(rel ?? '').split(/[\\/]+/).map((x) => folderName(x)).filter((x) => x && x !== 'Game' && x !== '.' && x !== '..');
  return parts.length ? path.join(root, ...parts) : root;
}

const folderName = (s) => s.replace(/[<>:"/\\|?*\0-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 120) || 'Game';

/** Lists a file, a folder, or a hand-picked set of files ({name, items: [{path, from}]}) the way the server wants it. */
async function scan(source) {
  if (typeof source === 'object') {
    const files = [];
    for (const { path: p, from } of source.items) {
      const st = await fsp.stat(from);
      files.push({ path: p, from, size: st.size, mtime: st.mtimeMs, exec: !WIN && !!(st.mode & 0o111) });
    }
    return { kind: 'folder', name: source.name, files, dirs: [], size: files.reduce((a, f) => a + f.size, 0) };
  }
  const st = await fsp.stat(source);
  if (st.isFile()) return { kind: 'file', name: path.basename(source), root: path.dirname(source), files: [{ path: path.basename(source), size: st.size, mtime: st.mtimeMs, exec: !WIN && !!(st.mode & 0o111) }], dirs: [], size: st.size };
  const files = [], dirs = [];
  let size = 0;
  const walk = async (dir, rel) => {
    const list = await fsp.readdir(dir, { withFileTypes: true });
    if (!list.length && rel) dirs.push(rel);
    list.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of list) {
      const r = rel ? `${rel}/${e.name}` : e.name, full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full, r);
      else if (e.isFile() || e.isSymbolicLink()) {
        const s = await fsp.stat(full).catch(() => null); // a link to nowhere is left out
        if (!s?.isFile()) continue;
        files.push({ path: r, size: s.size, mtime: s.mtimeMs, exec: !WIN && !!(s.mode & 0o111) });
        size += s.size;
      }
    }
  };
  await walk(source, '');
  if (!files.length) throw new Error('That folder has no files.');
  return { kind: 'folder', name: path.basename(source), root: source, files, dirs, size };
}

/** Groups [file, chunk] pairs into requests. */
function* packs(files, chunk, need) {
  let cur = [], size = 0;
  for (let f = 0; f < files.length; f++) {
    const n = Math.ceil(files[f].size / chunk);
    for (let c = 0; c < n; c++) {
      if (!need(f, c)) continue;
      const len = Math.min(chunk, files[f].size - c * chunk);
      if (cur.length && (size + len > PACK || cur.length >= MAX_FRAMES)) { yield cur; cur = []; size = 0; }
      cur.push([f, c, len]); size += len;
    }
  }
  if (cur.length) yield cur;
}

class Engine extends EventEmitter {
  /** @param dir where state is kept. @param getServer (id) => {url, fingerprint, key} */
  constructor({ dir, getServer, connections = 6 }) {
    super();
    this.dir = dir; this.getServer = getServer; this.connections = connections;
    this.jobs = new Map();
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(dir, f)));
        if (['queued', 'scanning', 'running', 'finishing'].includes(j.state)) j.state = 'queued';
        j.rate = 0;
        this.jobs.set(j.id, j);
      } catch { fs.rmSync(path.join(dir, f), { force: true }); }
    }
  }

  list() {
    return [...this.jobs.values()].sort((a, b) => b.at - a.at).map(({ id, dir, title, size, done, rate, state, error, game_id, version_id, path: p, at, server, linked, missing, files }) => ({ id, dir, title, size, done, rate, state, error, game_id, version_id, path: p, at, server, linked, missing, parts: files?.length }));
  }
  changed(now) {
    if (this.timer && !now) return;
    clearTimeout(this.timer);
    this.timer = now ? null : setTimeout(() => { this.timer = null; this.emit('change', this.list()); }, 400);
    if (now) this.emit('change', this.list());
  }
  save(j) {
    const { run, abort, ...rest } = j;
    const f = path.join(this.dir, `${j.id}.json`);
    fs.writeFileSync(`${f}.tmp`, JSON.stringify(rest));
    fs.renameSync(`${f}.tmp`, f);
  }
  add(j) { return this.addAll([j])[0]; }
  addAll(list) {
    // Later ones get a slightly later time, so a batch keeps its order after a restart.
    const at = Date.now() / 1000;
    list.forEach((j, i) => { Object.assign(j, { id: crypto.randomUUID(), done: 0, rate: 0, state: 'queued', at: at + i / 1e5 }); this.jobs.set(j.id, j); this.save(j); });
    this.changed(true); this.next();
    return list.map((j) => j.id);
  }
  job({ server, source, title, label = '', platform = '', game_id = null, size = 0 }) { return { dir: 'up', server, source, title: title || source.name || path.basename(source), opts: { title: title || '', label, platform, game_id }, size, game_id: game_id ?? undefined }; }
  upload(o) { return this.add(this.job(o)); }
  uploadAll(list) { return this.addAll(list.map((o) => this.job(o))); }
  download({ server, version_id, game_id, title, target, flat }) {
    const same = [...this.jobs.values()].find((j) => j.dir === 'down' && j.server === server && j.version_id === version_id && j.state !== 'done');
    if (same) { this.act(same.id, 'resume'); return same.id; }
    return this.add({ dir: 'down', server, version_id, game_id, title, target, flat: !!flat, size: 0 });
  }

  /**
   * Checks that finished games are still where they were put, since files can be deleted or moved by hand.
   * A game whose files are all gone is forgotten; one missing some files is marked. On a drive that's unplugged
   * or not mounted nothing is decided. Returns how many changed.
   */
  async recheck() {
    let n = 0;
    for (const j of [...this.jobs.values()]) {
      if (j.dir !== 'down' || j.state !== 'done' || !j.path) continue;
      if (!reachable(j.path)) continue;
      const list = j.files?.length ? j.files : [j.path];
      let gone = 0;
      for (const p of list) if (!fs.existsSync(p)) gone++;
      if (gone === list.length) { await this.actOne(j.id, 'remove'); n++; continue; }
      const missing = gone || undefined;
      if (missing !== j.missing) { j.missing = missing; this.save(j); n++; }
    }
    if (n) this.changed(true);
    return n;
  }

  /** Marks games found on this computer as installed there, as if they had been downloaded. */
  link(list) {
    const at = Date.now() / 1000, ids = [];
    for (const o of list) {
      const p = path.resolve(String(o.path));
      const same = [...this.jobs.values()].find((j) => j.dir === 'down' && j.state === 'done' && j.server === o.server && j.version_id === o.version_id && j.path && path.resolve(j.path) === p);
      if (same) { ids.push(same.id); continue; }
      const j = { id: crypto.randomUUID(), dir: 'down', server: o.server, version_id: Number(o.version_id), game_id: Number(o.game_id), title: String(o.title),
        size: Number(o.size) || 0, done: Number(o.size) || 0, rate: 0, state: 'done', at: at + ids.length / 1e5, path: p, target: path.dirname(p), linked: true,
        ...(Array.isArray(o.files) && o.files.length ? { files: o.files.map((f) => path.resolve(String(f))) } : {}) };
      this.jobs.set(j.id, j); this.save(j); ids.push(j.id);
    }
    this.changed(true);
    return ids;
  }

  /** One download and one upload at a time: each already uses every connection it can. */
  next() {
    if (this.hold) return;
    for (const d of ['up', 'down']) {
      const all = [...this.jobs.values()].filter((j) => j.dir === d);
      if (all.some((j) => j.abort)) continue;
      const j = all.filter((x) => x.state === 'queued').sort((a, b) => a.at - b.at)[0];
      if (j) void this.start(j);
    }
  }

  async start(j) {
    j.abort = new AbortController();
    const { signal } = j.abort;
    j.error = undefined;
    try {
      await (j.dir === 'up' ? this.runUpload(j, signal) : this.runDownload(j, signal));
      if (!signal.aborted) { j.state = 'done'; j.done = j.size; }
    } catch (e) {
      if (!signal.aborted) {
        j.abort.abort();
        if (UNREACHABLE.has(e.code)) {
          // The server is restarting or the network is gone. Keep the whole queue and try again.
          j.state = 'queued'; j.error = "The server can't be reached. Trying again every 20 seconds.";
          clearTimeout(this.hold);
          this.hold = setTimeout(() => { this.hold = null; this.next(); }, this.holdFor ?? 20000);
        } else { j.state = 'error'; j.error = explain(e); }
      }
    }
    j.abort = undefined; j.rate = 0;
    if (this.jobs.has(j.id)) this.save(j);
    this.emit(`idle:${j.id}`);
    this.changed(true);
    if (j.state === 'done') {
      // One message for a whole batch, when the last of it is through.
      const n = (this.finished ??= { up: 0, down: 0 });
      n[j.dir]++;
      if (![...this.jobs.values()].some((x) => x.dir === j.dir && ['queued', 'running', 'scanning', 'finishing'].includes(x.state))) { this.emit('done', { title: j.title, dir: j.dir, count: n[j.dir] }); n[j.dir] = 0; }
    }
    this.next();
  }

  /** One or many. Waiting ones are held back first, so stopping one doesn't start the next. */
  async act(ids, action) {
    const list = [ids].flat();
    if (action === 'resume') { clearTimeout(this.hold); this.hold = null; }
    else for (const id of list) { const j = this.jobs.get(id); if (j?.state === 'queued') j.state = 'paused'; }
    for (const id of list) await this.actOne(id, action);
    this.changed(true);
  }

  async actOne(id, action) {
    const j = this.jobs.get(id);
    if (!j) return;
    const stop = async () => { if (j.abort) { const idle = new Promise((r) => this.once(`idle:${id}`, r)); j.abort.abort(); await idle; } };
    if (action === 'resume') { if (!j.abort && j.state !== 'done') { j.state = 'queued'; j.error = undefined; this.save(j); this.changed(); this.next(); } return; }
    if (action === 'pause') { if (j.state === 'done') return; j.state = 'paused'; await stop(); j.state = 'paused'; j.error = undefined; this.save(j); this.changed(); this.next(); return; }
    if (action === 'delete') {
      // Deletes a finished download's folder from this computer, and nothing outside the download folder.
      if (j.state !== 'done' || j.dir !== 'down') return this.actOne(id, 'cancel');
      // A game placed loose in a platform folder deletes just its own files, never the folder or its neighbours.
      const target = path.resolve(j.target ?? ''), list = (j.files?.length ? j.files : [j.path]).filter(Boolean).map((x) => path.resolve(x));
      if (!list.length || !j.target || list.some((p) => !p.startsWith(target + path.sep))) throw new Error('This game is outside the download folder, so it was left alone.');
      for (const p of list) await fsp.rm(p, { recursive: !j.files?.length, force: true });
      return this.actOne(id, 'remove');
    }
    if (action === 'cancel' || action === 'remove') {
      this.jobs.delete(id);
      const unfinished = j.state !== 'done';
      await stop();
      fs.rmSync(path.join(this.dir, `${id}.json`), { force: true });
      this.changed();
      if (unfinished && j.dir === 'up' && j.upload) await call(this.getServer(j.server), 'DELETE', `/uploads/${j.upload}`).catch(() => {});
      // Only ever removes the working folder this job made.
      if (unfinished && j.dir === 'down' && j.work) await fsp.rm(j.work, { recursive: true, force: true });
      this.next();
    }
  }

  meter(j, n) {
    j.done = Math.max(0, Math.min(j.size, j.done + n));
    const m = (j.run ??= { seen: 0, at: performance.now() });
    m.seen += Math.max(0, n);
    const dt = performance.now() - m.at;
    if (dt > 1000) { const r = (m.seen / dt) * 1000; j.rate = j.rate ? j.rate * 0.6 + r * 0.4 : r; m.seen = 0; m.at = performance.now(); }
    this.changed();
  }

  /** Runs `work` over every pack with several connections, retrying what can be retried. */
  async pool(groups, signal, work) {
    const it = groups[Symbol.iterator]();
    let failed;
    const worker = async () => {
      for (let g = it.next(); !g.done && !failed && !signal.aborted; g = it.next()) {
        for (let n = 0; ; n++) {
          try { await work(g.value); break; } catch (e) {
            if (signal.aborted || failed) return;
            const fatal = e.code === 'PIN' || e.fatal || (e.status >= 400 && e.status < 500 && e.status !== 429) || e.status === 507 || ['ENOSPC', 'EACCES', 'EPERM', 'EROFS', 'ENOENT', 'EDQUOT'].includes(e.code);
            if (fatal || n >= 7) { failed = e; return; }
            await wait(Math.min(15000, 400 * 2 ** n));
          }
        }
      }
    };
    await Promise.all(Array.from({ length: this.connections }, worker));
    if (failed) throw failed;
  }

  async runUpload(j, signal) {
    const server = this.getServer(j.server);
    j.state = 'scanning'; this.changed(true);
    const s = await scan(j.source);
    const sig = sha(JSON.stringify(s.files)).toString('hex');
    if (j.upload && j.sig !== sig) {
      // The files changed since the upload began, so what the server holds may not match them.
      await call(server, 'DELETE', `/uploads/${j.upload}`).catch(() => {});
      j.upload = undefined;
    }
    j.size = s.size;
    let st;
    if (j.upload) st = await call(server, 'GET', `/uploads/${j.upload}`, undefined, { signal, timeout: 600000 }).catch((e) => { if (e.status === 404) return null; throw e; });
    // Finished already: an earlier try got that far before the answer was lost (a dropped connection, the app
    // closed while a big game was put in place). Take the result rather than uploading it all again.
    if (st?.state === 'done') { j.game_id = st.game_id; j.version_id = st.version_id; return; }
    if (!st) {
      st = await call(server, 'POST', '/uploads', { name: s.name, kind: s.kind, ...j.opts, files: s.files.map(({ path: p, size, exec }) => ({ path: p, size, exec })), dirs: s.dirs }); // not abortable, so a cancel always knows which upload to remove
      j.upload = st.id; j.sig = sig; j.reused = false; this.save(j);
    }
    // A new version of a game the server has: chunks the old versions hold are copied there instead of sent.
    if (j.opts.game_id && !j.reused) {
      j.state = 'scanning'; this.changed(true);
      const hashes = [];
      for (const f of s.files) {
        const list = [], h = await fsp.open(f.from ?? path.join(s.root, f.path), 'r'), buf = Buffer.allocUnsafe(st.chunk_size);
        try {
          for (let at = 0; at < f.size; at += st.chunk_size) {
            if (signal.aborted) return;
            const len = Math.min(st.chunk_size, f.size - at);
            let got = 0;
            while (got < len) { const r = await h.read(buf, got, len - got, at + got); if (!r.bytesRead) break; got += r.bytesRead; }
            list.push(sha(buf.subarray(0, got)).toString('hex'));
          }
        } finally { await h.close(); }
        hashes.push(list);
      }
      await call(server, 'POST', `/uploads/${j.upload}/reuse`, { files: hashes }, { signal, timeout: 3600000 }).catch((e) => { if (e.status !== 404) throw e; });
      j.reused = true; this.save(j);
      st = await call(server, 'GET', `/uploads/${j.upload}`, undefined, { signal });
    }
    for (let round = 0; ; round++) {
      const have = new Set();
      for (const [f, c, n] of st.have) for (let k = 0; k < n; k++) have.add(f * 2 ** 24 + c + k);
      j.done = st.received; j.state = 'running'; j.run = undefined; this.changed(true);
      let sent = 0;
      await this.pool(packs(s.files, st.chunk_size, (f, c) => !have.has(f * 2 ** 24 + c)), signal, async (pack) => {
        sent++;
        const total = pack.reduce((a, p) => a + p[2] + HEAD, 0);
        const body = Buffer.allocUnsafe(total);
        let at = 0;
        for (const [f, c, len] of pack) {
          const h = await fsp.open(s.files[f].from ?? path.join(s.root, s.files[f].path), 'r');
          let got = 0;
          try { while (got < len) { const r = await h.read(body, at + HEAD + got, len - got, c * st.chunk_size + got); if (!r.bytesRead) break; got += r.bytesRead; } } finally { await h.close(); }
          if (got !== len) throw Object.assign(new Error(`${s.files[f].path} changed while it was being uploaded.`), { fatal: true });
          body.writeUInt32BE(f, at); body.writeUInt32BE(c, at + 4); body.writeUInt32BE(len, at + 8);
          sha(body.subarray(at + HEAD, at + HEAD + len)).copy(body, at + 12);
          at += HEAD + len;
        }
        let counted = 0;
        try {
          const res = await request(server, 'POST', `/api/v1/uploads/${j.upload}/chunks`, { headers: { 'content-type': 'application/octet-stream' }, body: meterBody(body, (n) => { counted += n; this.meter(j, n); }), signal, timeout: 300000, sockets: 16 });
          const v = JSON.parse((await readAll(res)).toString() || '{}');
          if (res.statusCode >= 400) throw Object.assign(new Error(v.error?.message ?? `The server answered ${res.statusCode}.`), { status: res.statusCode });
          if (v.bad.length) throw new Error('Some pieces arrived damaged.');
          this.meter(j, -pack.length * HEAD);
        } catch (e) { this.meter(j, -counted); throw e; }
      });
      if (signal.aborted) return;
      if (!sent) break;
      if (round > 4) throw new Error('The server keeps missing pieces of this upload.');
      st = await call(server, 'GET', `/uploads/${j.upload}`, undefined, { signal });
    }
    j.state = 'finishing'; j.rate = 0; this.changed(true);
    const r = await call(server, 'POST', `/uploads/${j.upload}/complete`, undefined, { signal, timeout: 3600000 });
    j.game_id = r.game_id; j.version_id = r.version_id;
  }

  async runDownload(j, signal) {
    const server = this.getServer(j.server);
    j.state = 'scanning'; this.changed(true);
    const m = await call(server, 'GET', `/versions/${j.version_id}/manifest?start=1`, undefined, { signal });
    j.size = m.size;
    if (!j.work) {
      await fsp.mkdir(j.target, { recursive: true });
      // Work beside the final place, so finishing is a rename and not a copy.
      const base = folderName(m.title);
      for (let i = 1; ; i++) {
        const name = i === 1 ? base : `${base} (${i})`;
        const final = path.join(j.target, name), work = path.join(j.target, `${name}.alxpart`);
        if (fs.existsSync(final)) continue;
        try { await fsp.mkdir(work); } catch (e) { if (e.code === 'EEXIST') continue; throw e; }
        j.final = final; j.work = work; j.have = {};
        break;
      }
      const fsinfo = await fsp.statfs(j.target).catch(() => null);
      if (fsinfo && fsinfo.bavail * fsinfo.bsize < m.size) { await fsp.rmdir(j.work); j.work = undefined; throw Object.assign(new Error(`This game needs ${(m.size / 1e9).toFixed(1)} GB and the disk has ${((fsinfo.bavail * fsinfo.bsize) / 1e9).toFixed(1)} GB free.`), { fatal: true }); }
      this.save(j);
    }
    await fsp.mkdir(j.work, { recursive: true });
    const files = m.files.map((f) => ({ ...f, full: safePath(j.work, f.path) }));
    // Two names that differ only by case, or only by characters Windows forbids, would overwrite each other.
    if (WIN || process.platform === 'darwin') { const seen = new Set(); for (const f of files) { const k = f.full.toLowerCase(); if (seen.has(k)) throw Object.assign(new Error(`This game has two files that can't exist side by side on this system: ${f.path}`), { fatal: true }); seen.add(k); } }
    const made = new Set();
    for (const d of [...m.dirs.map((d) => safePath(j.work, d)), ...files.map((f) => path.dirname(f.full))]) if (!made.has(d)) { await fsp.mkdir(d, { recursive: true }); made.add(d); }
    for (const f of files) if (!f.size) await fsp.writeFile(f.full, '');

    // Which chunks are already here. Re-read them: after a crash the disk is the only truth.
    const have = files.map((f, i) => Buffer.from(j.have[i] ?? '', 'base64'));
    const bit = (i, c) => !!(have[i][c >> 3] & (1 << (c & 7)));
    const setBit = (i, c, on) => { if (!have[i].length) have[i] = Buffer.alloc(Math.ceil(files[i].size / m.chunk_size / 8) || 1); if (on) have[i][c >> 3] |= 1 << (c & 7); else have[i][c >> 3] &= ~(1 << (c & 7)); };
    const hashOf = (f, c) => Buffer.from(f.hashes.slice(c * 64, c * 64 + 64), 'hex');
    j.done = 0; j.run = undefined;
    for (let i = 0; i < files.length; i++) {
      if (!have[i].length) continue;
      const h = await fsp.open(files[i].full, 'r').catch(() => null);
      for (let c = 0; c * m.chunk_size < files[i].size; c++) {
        if (signal.aborted) { await h?.close(); return; }
        if (!bit(i, c)) continue;
        const len = Math.min(m.chunk_size, files[i].size - c * m.chunk_size), b = Buffer.alloc(len);
        const r = h ? await h.read(b, 0, len, c * m.chunk_size).catch(() => ({ bytesRead: 0 })) : { bytesRead: 0 };
        if (r.bytesRead === len && sha(b).equals(hashOf(files[i], c))) { j.done += len; this.changed(); } else setBit(i, c, false);
      }
      await h?.close();
    }
    let saved = Date.now();
    const keep = () => { j.have = {}; have.forEach((b, i) => { if (b.length) j.have[i] = b.toString('base64'); }); if (this.jobs.has(j.id)) this.save(j); };
    j.state = 'running'; this.changed(true);
    try {
      await this.pool(packs(files, m.chunk_size, (f, c) => !bit(f, c)), signal, async (pack) => {
        const todo = pack.filter(([f, c]) => !bit(f, c));
        if (!todo.length) return;
        let counted = 0;
        try {
          const res = await request(server, 'POST', `/api/v1/versions/${j.version_id}/chunks`, { headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ chunks: todo.map(([f, c]) => [f, c]) })), signal, sockets: 16 });
          if (res.statusCode !== 200) { const t = await readAll(res); let e; try { e = JSON.parse(t).error; } catch { /* not JSON */ } throw Object.assign(new Error(e?.message ?? `The server answered ${res.statusCode}.`), { status: res.statusCode }); }
          const it = reader(res, (n) => { counted += n; this.meter(j, n); });
          for (const [f, c, len] of todo) {
            const head = await it(HEAD);
            if (head.readUInt32BE(0) !== f || head.readUInt32BE(4) !== c || head.readUInt32BE(8) !== len) throw new Error('The server sent the wrong piece.');
            const data = await it(len);
            if (!sha(data).equals(hashOf(files[f], c))) throw Object.assign(new Error(`${files[f].path} keeps arriving damaged. The copy on the server may be bad. An admin can run Check files on its listing.`), { code: 'DAMAGED' });
            const h = await fsp.open(files[f].full, fs.constants.O_WRONLY | fs.constants.O_CREAT);
            try { let off = 0; while (off < len) off += (await h.write(data, off, len - off, c * m.chunk_size + off)).bytesWritten; } finally { await h.close(); }
            setBit(f, c, true);
            counted -= len + HEAD; // these bytes are safe now
            this.meter(j, -HEAD);
          }
        } catch (e) { this.meter(j, -counted); throw e; }
        if (Date.now() - saved > 3000) { saved = Date.now(); keep(); }
      });
    } finally { keep(); }
    if (signal.aborted) return;
    j.state = 'finishing'; this.changed(true);
    for (const f of files) {
      if ((await fsp.stat(f.full)).size !== f.size) throw new Error(`${f.path} has the wrong size on disk.`);
      if (f.exec && !WIN) await fsp.chmod(f.full, 0o755);
    }
    const plan = j.flat ? flatPlan(files) : null;
    if (plan) {
      // ROMs go straight into the platform folder, as front ends like ES-DE expect: no folder per game.
      if (plan.keep.length === 1) {
        const f = files[plan.keep[0]], name = path.basename(f.full), ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
        let final = path.join(j.target, name);
        for (let i = 2; fs.existsSync(final); i++) final = path.join(j.target, `${stem} (${i})${ext}`);
        await fsp.rename(f.full, final);
        await fsp.rm(j.work, { recursive: true, force: true });
        j.path = final; j.files = [final]; j.work = undefined; j.have = undefined;
        return;
      }
      // Several files (a .cue and its tracks, the discs of one game) refer to each other by name, so they can't
      // be renamed. If any name is already taken there, the game keeps a folder of its own instead.
      const taken = new Set((await fsp.readdir(j.target)).map((x) => x.toLowerCase()));
      if (plan.keep.every((i) => !taken.has(path.basename(files[i].full).toLowerCase()))) {
        const moved = [];
        for (const i of plan.keep) { const to = path.join(j.target, path.basename(files[i].full)); await fsp.rename(files[i].full, to); moved.push(to); }
        await fsp.rm(j.work, { recursive: true, force: true });
        j.files = moved; j.path = moved[plan.keep.indexOf(plan.main)]; j.work = undefined; j.have = undefined;
        return;
      }
    }
    let final = j.final;
    for (let i = 2; fs.existsSync(final); i++) final = `${j.final} (${i})`;
    await fsp.rename(j.work, final);
    j.path = final; j.work = undefined; j.have = undefined;
  }
}

/**
 * Whether the drive a path is on is there. Removable drives and mounts (/run/media/you/Drive, /media/…, /mnt/…,
 * /Volumes/…, D:\) must exist and hold something; otherwise the game may only be on a drive that's away.
 */
function reachable(p) {
  const abs = path.resolve(p);
  const m = /^(\/run\/media\/[^/]+\/[^/]+|\/media\/[^/]+\/[^/]+|\/media\/[^/]+|\/mnt\/[^/]+|\/var\/mnt\/[^/]+|\/Volumes\/[^/]+|[A-Za-z]:\\)/.exec(abs);
  const root = m ? m[1] : path.parse(abs).root;
  try { return fs.readdirSync(root).length > 0; } catch { return false; }
}

// Folders a game must keep: console dumps that are a folder tree, and PC games.
const TREE_DIRS = new Set(['ps3_game', 'usrdir', 'sce_sys', 'sce_module', 'exefs', 'romfs', 'ps3_update']);
const PROGRAM = new Set(['exe', 'dll', 'bat', 'cmd', 'sh', 'x86_64', 'x86', 'so', 'dylib', 'app', 'jar', 'appimage', 'msi', 'love']);
// Files no front end or emulator needs, which only clutter a ROM folder and clash between games.
const JUNK = new Set(['txt', 'nfo', 'diz', 'url', 'sfv', 'md5', 'sha1', 'sha256', 'db', 'lnk', 'htm', 'html', 'ds_store']);
// The file a front end should list: a playlist or a disc's index before the data it points to.
const MAIN = ['m3u', 'cue', 'gdi', 'ccd', 'mds', 'toc', 'chd', 'rvz', 'cso', 'iso'];
/**
 * Whether a game's files can go loose into a platform folder, and which of them. Null when the game needs its
 * own folder: a PC game, a console dump that is a folder tree, two files with the same name, or nothing to keep.
 */
function flatPlan(files) {
  const ext = (p) => (/\.([^./]+)$/.exec(p)?.[1] ?? '').toLowerCase();
  const segs = files.map((f) => f.path.toLowerCase().split('/'));
  if (segs.some((s) => s.slice(0, -1).some((d) => TREE_DIRS.has(d)))) return null;
  const top = new Set(segs.filter((s) => s.length > 1).map((s) => s[s.length - 2]));
  if (top.has('code') && top.has('content') && top.has('meta')) return null; // Wii U
  if (files.some((f) => PROGRAM.has(ext(f.path)))) return null;
  const keep = files.map((f, i) => i).filter((i) => { const n = files[i].path.split('/').pop(); return !JUNK.has(ext(n)) && !n.startsWith('.') && n.toLowerCase() !== 'thumbs.db'; });
  if (!keep.length || keep.length > 200) return null;
  const names = new Set(keep.map((i) => files[i].path.split('/').pop().toLowerCase()));
  if (names.size !== keep.length) return null;
  const rank = (i) => { const r = MAIN.indexOf(ext(files[i].path)); return r < 0 ? MAIN.length : r; };
  const main = [...keep].sort((a, b) => rank(a) - rank(b) || files[b].size - files[a].size)[0];
  return { keep, main };
}

/** Streams a buffer in slices, so progress follows the network and not the disk. */
function meterBody(buf, tick) {
  const { Readable } = require('node:stream');
  let at = 0;
  return new Readable({ highWaterMark: 1 << 18, read() { if (at >= buf.length) return void this.push(null); const n = Math.min(1 << 18, buf.length - at); const s = buf.subarray(at, at + n); at += n; tick(n); this.push(s); } });
}

/** Reads exact byte counts from a response. */
function reader(res, tick) {
  const it = res[Symbol.asyncIterator]();
  let rest = Buffer.alloc(0);
  return async (n) => {
    const out = Buffer.allocUnsafe(n);
    let at = 0;
    while (at < n) {
      if (!rest.length) { const r = await it.next(); if (r.done) throw new Error('The connection dropped.'); rest = r.value; tick(rest.length); }
      const k = Math.min(rest.length, n - at);
      rest.copy(out, at, 0, k);
      rest = rest.subarray(k); at += k;
    }
    return out;
  };
}

function explain(e) {
  switch (e.code) {
    case 'ENOSPC': case 'EDQUOT': return 'The disk is full. Make room, then press Resume.';
    case 'EACCES': case 'EPERM': case 'EROFS': return `This app isn't allowed to use that folder: ${e.path ?? ''}`;
    case 'ENOENT': return `A file is no longer there: ${e.path ?? ''}`;
    case 'ECONNREFUSED': case 'ECONNRESET': case 'EPIPE': case 'ETIMEDOUT': case 'EHOSTUNREACH': case 'ENETUNREACH': case 'ENOTFOUND': case 'EAI_AGAIN': return "The server can't be reached. Press Resume when it's back.";
    default: return e.message;
  }
}

module.exports = { flatPlan, Engine, scan, safePath, folderName, subfolder };
