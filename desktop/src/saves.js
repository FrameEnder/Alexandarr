'use strict';
// Save files on this computer, for cloud saves. The page decides what to sync; this reads, hashes and writes.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { safePath } = require('./transfers');

const MAX_FILE = 64 << 20, MAX_FILES = 5000, DEPTH = 5;

/** ~, %APPDATA% and the like, for the suggested folders. */
function expand(p) {
  return String(p).replace(/^~(?=$|[/\\])/, os.homedir()).replace(/%([A-Z_]+)%/gi, (m, v) => process.env[v] ?? process.env[v.toUpperCase()] ?? m);
}
/** The suggested folders that exist here, made absolute. */
function existing(paths) {
  const out = [];
  for (const p of paths) {
    const full = path.resolve(expand(p));
    if (full.includes('%')) continue;
    try { if (fs.statSync(full).isDirectory() && !out.includes(full)) out.push(full); } catch { /* not here */ }
  }
  return out;
}

/**
 * Files in each root whose name matches (a regular expression source, any case; null for all), with SHA-256.
 * Paths come back as key/relative path, or just the relative path when the key is empty.
 */
async function list(roots) {
  const out = [];
  for (const { key, root, match } of roots) {
    const re = match ? new RegExp(match, 'i') : null;
    const walk = async (dir, rel, depth) => {
      let ents;
      try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (out.length >= MAX_FILES) return;
        const r = rel ? `${rel}/${e.name}` : e.name, full = path.join(dir, e.name);
        if (e.isDirectory()) { if (depth < DEPTH) await walk(full, r, depth + 1); continue; }
        if (!e.isFile() || (re && !re.test(e.name))) continue;
        const st = await fs.promises.stat(full);
        if (st.size > MAX_FILE) continue;
        const sha = crypto.createHash('sha256').update(await fs.promises.readFile(full)).digest('hex');
        out.push({ path: key ? `${key}/${r}` : r, size: st.size, mtime: Math.floor(st.mtimeMs), sha });
      }
    };
    await walk(root, '', 0);
  }
  return out;
}
const read = async (root, rel) => (await fs.promises.readFile(safePath(root, rel))).toString('base64');
async function write(root, rel, b64) {
  const p = safePath(root, rel);
  await fs.promises.mkdir(path.dirname(p), { recursive: true });
  await fs.promises.writeFile(`${p}.alxsave`, Buffer.from(String(b64), 'base64'));
  await fs.promises.rename(`${p}.alxsave`, p);
}

// ---- Ludusavi, for PC games: it knows where thousands of games keep their saves. ----
const run = (cmd, args, timeout = 600000) => new Promise((ok, no) => execFile(cmd[0], [...cmd.slice(1), ...args], { timeout, maxBuffer: 256 << 20, windowsHide: true }, (e, out, err) => {
  // Ludusavi exits non-zero when some games failed, but still reports in JSON.
  if (out && out.trim().startsWith('{')) return ok(out);
  no(e ? Object.assign(new Error(String(err || e.message).trim().split('\n').pop() || 'Ludusavi failed.'), { missing: e.code === 'ENOENT' }) : new Error('Ludusavi gave no answer.'));
}));
let found;
/** ludusavi on the path, or the Flatpak (Bazzite, Steam Deck). */
async function ludusavi() {
  if (found !== undefined) return found;
  for (const cmd of [['ludusavi'], ['flatpak', 'run', 'com.github.mtkennerly.ludusavi']]) {
    const ok = await new Promise((r) => execFile(cmd[0], [...cmd.slice(1), '--version'], { timeout: 30000, windowsHide: true }, (e, out) => r(!e && /ludusavi/i.test(out))));
    if (ok) return (found = cmd);
  }
  return (found = null);
}
async function need() { const c = await ludusavi(); if (!c) throw new Error("Ludusavi isn't installed. Install it from its website, or on Bazzite and SteamOS from Flathub."); return c; }
/** Games Ludusavi finds saves for here. */
async function ludusaviGames() {
  const v = JSON.parse(await run(await need(), ['backup', '--preview', '--api']));
  return Object.entries(v.games ?? {}).map(([name, g]) => ({ name, size: Object.values(g.files ?? {}).reduce((a, f) => a + (f.bytes ?? 0), 0) })).sort((a, b) => a.name.localeCompare(b.name));
}
/** Backs one game up into a fresh folder under base, and returns that folder. */
async function ludusaviBackup(base, name) {
  const dir = path.join(base, crypto.randomUUID());
  await fs.promises.mkdir(dir, { recursive: true });
  await run(await need(), ['backup', '--force', '--api', '--path', dir, String(name)]);
  return dir;
}
/** Writes a set's files into a fresh folder and has Ludusavi put them back where the game reads them. */
async function ludusaviRestore(base, name, files) {
  const dir = path.join(base, crypto.randomUUID());
  try {
    for (const f of files) await write(dir, f.path, f.data);
    await run(await need(), ['restore', '--force', '--api', '--path', dir, String(name)]);
  } finally { await fs.promises.rm(dir, { recursive: true, force: true }); }
}

module.exports = { expand, existing, list, read, write, ludusavi, ludusaviGames, ludusaviBackup, ludusaviRestore };
