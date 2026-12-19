'use strict';
// Looks through folders for files the server has. Only files whose size matches a stored file are read,
// and only past the first chunk when that chunk matches, so a whole computer goes quickly.
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');

// Folders that never hold games, skipped when looking through a whole computer.
const SKIP = new Set(['node_modules', 'proc', 'sys', 'dev', 'tmp', 'snap', 'lost+found', '$recycle.bin', 'system volume information', 'windows', 'winsxs', 'trash', '.trash', '.cache', '.git', 'cache', 'caches']);

/** Where games usually live on this computer: home, other drives and mounted disks. */
function computer() {
  if (process.platform === 'win32') {
    const out = [];
    for (let c = 67; c <= 90; c++) { const d = `${String.fromCharCode(c)}:\\`; try { fs.accessSync(d); out.push(d); } catch { /* no drive */ } }
    return out;
  }
  const out = [os.homedir()];
  for (const d of ['/mnt', '/media', '/run/media', '/var/mnt', '/Volumes', '/userdata/roms']) { try { if (fs.statSync(d).isDirectory()) out.push(d); } catch { /* not here */ } }
  return out;
}

async function hashChunks(file, size, chunk, firsts, signal) {
  const h = await fsp.open(file, 'r'), buf = Buffer.allocUnsafe(Math.min(chunk, size));
  try {
    const all = [];
    for (let at = 0; at < size; at += chunk) {
      if (signal?.aborted) return null;
      const len = Math.min(chunk, size - at);
      let got = 0;
      while (got < len) { const r = await h.read(buf, got, len - got, at + got); if (!r.bytesRead) return null; got += r.bytesRead; }
      const d = crypto.createHash('sha256').update(buf.subarray(0, len)).digest();
      if (at === 0 && !firsts.has(d.toString('hex'))) return null;
      all.push(d);
    }
    return crypto.createHash('sha256').update(Buffer.concat(all)).digest('hex');
  } finally { await h.close(); }
}
async function sha1(file, signal) {
  const h = crypto.createHash('sha1');
  for await (const b of fs.createReadStream(file, { highWaterMark: 1 << 20, signal })) h.update(b);
  return h.digest('hex');
}

/**
 * Walks the roots ('computer' for the usual places) and returns the files that may be games:
 * { path, size, whole } for stored files, { path, size, sha1 } for ROMs the server keeps inside archives.
 */
async function scan({ roots, chunk, sizes, inner }, progress = () => {}, signal) {
  const all = roots === 'computer';
  const bySize = new Map(sizes.map(([s, f]) => [s, new Set(f)]));
  const innerSizes = new Set(inner);
  const found = [], seen = new Set();
  const st = { files: 0, folders: 0, found: 0, at: '' };
  let last = 0;
  const tick = (force) => { const n = Date.now(); if (force || n - last > 300) { last = n; progress({ ...st }); } };
  const walk = async (dir, depth) => {
    if (signal?.aborted || depth > 40) return;
    let real;
    try { real = await fsp.realpath(dir); } catch { return; }
    if (seen.has(real)) return;
    seen.add(real);
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    st.folders++; st.at = dir; tick();
    for (const e of ents) {
      if (signal?.aborted) return;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (all && (e.name.startsWith('.') || SKIP.has(e.name.toLowerCase()) || /^appdata$/i.test(e.name))) continue;
        await walk(p, depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      st.files++;
      const want = (s) => bySize.has(s) || innerSizes.has(s);
      let size;
      try { size = (await fsp.stat(p)).size; } catch { continue; }
      if (!size || !want(size)) continue;
      try {
        if (bySize.has(size)) { const w = await hashChunks(p, size, chunk, bySize.get(size), signal); if (w) { found.push({ path: p, size, whole: w }); st.found++; } }
        if (innerSizes.has(size)) { found.push({ path: p, size, sha1: await sha1(p, signal) }); }
      } catch { /* unreadable: skip it */ }
      tick();
    }
  };
  for (const r of all ? computer() : roots) await walk(r, 0);
  tick(true);
  return found;
}

/**
 * The folders under root, a few levels down, with how many files of each extension they hold. Only names are
 * read, so this is quick even on a big drive. Used to recognise platform folders.
 */
async function folders(root, depth = 3) {
  const out = [];
  const walk = async (dir, rel, left) => {
    if (out.length >= 3000) return;
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    const exts = {};
    let files = 0;
    for (const e of ents) if (e.isFile() && files++ < 400) { const m = /\.([a-z0-9]{1,5})$/i.exec(e.name); if (m) exts[m[1].toLowerCase()] = (exts[m[1].toLowerCase()] ?? 0) + 1; }
    if (rel) out.push({ rel, root: dir, exts, files });
    if (left > 0) for (const e of ents) if (e.isDirectory() && !e.name.startsWith('.') && !SKIP.has(e.name.toLowerCase())) await walk(path.join(dir, e.name), rel ? `${rel}/${e.name}` : e.name, left - 1);
  };
  await walk(root, '', depth);
  return out;
}

module.exports = { scan, computer, folders };
