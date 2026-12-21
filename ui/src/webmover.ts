import { api } from './api';
import type { Mover, Picked, Transfer } from './types';

/** Uploads from the browser, using the same chunk protocol as the apps. */
const REQUEST = 16 << 20, PARALLEL = 4, HEAD = 44;
interface Job { t: Transfer; files: { f: File; path: string }[]; opts: { title: string; label: string; platform: string; game_id: number | null }; kind: 'file' | 'folder'; name: string; up?: string; reused?: boolean; run: number; abort?: AbortController }

const picked = new Map<string, { files: { f: File; path: string }[]; name: string; kind: 'file' | 'folder' }>();
const jobs: Job[] = [];
const subs = new Set<(t: Transfer[]) => void>();
const list = () => jobs.map((j) => ({ ...j.t })).sort((a, b) => b.at - a.at);
let timer = 0, hold = 0;
/** Tells the page, at most four times a second. */
const emit = () => { timer ||= window.setTimeout(() => { timer = 0; const l = list(); subs.forEach((s) => s(l)); }, 250); };
/** One upload at a time: each already uses several connections. */
function next() {
  if (hold || jobs.some((j) => j.t.state === 'running' || j.t.state === 'finishing')) return;
  const j = jobs.filter((x) => x.t.state === 'queued').sort((a, b) => a.t.at - b.t.at)[0];
  if (j) void send(j);
}
const id = () => Math.random().toString(36).slice(2);

async function pack(j: Job, list: [number, number][], chunk: number): Promise<{ body: Blob; bytes: number }> {
  const parts: BlobPart[] = [];
  let bytes = 0;
  for (const [i, c] of list) {
    const data = await j.files[i].f.slice(c * chunk, (c + 1) * chunk).arrayBuffer();
    const head = new Uint8Array(HEAD), v = new DataView(head.buffer);
    v.setUint32(0, i); v.setUint32(4, c); v.setUint32(8, data.byteLength);
    // Browsers only hash on HTTPS pages. An all-zero hash tells the server to compute its own.
    if (crypto.subtle) head.set(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), 12);
    parts.push(head, data);
    bytes += data.byteLength;
  }
  return { body: new Blob(parts), bytes };
}

async function send(j: Job) {
  const run = ++j.run, live = () => j.run === run;
  j.abort = new AbortController();
  j.t.state = 'running'; j.t.error = undefined; emit();
  try {
    if (!j.up) {
      const r = await api('POST', '/uploads', { name: j.name, kind: j.kind, title: j.opts.title, label: j.opts.label, platform: j.opts.platform, game_id: j.opts.game_id, files: j.files.map((f) => ({ path: f.path, size: f.f.size })) });
      j.up = r.id;
      // Cancelled while the server was creating it.
      if (!jobs.includes(j)) { void api('DELETE', `/uploads/${j.up}`).catch(() => {}); return; }
    }
    // A new version of a game the server has: chunks the old versions hold are copied there instead of sent.
    if (j.opts.game_id && !j.reused && crypto.subtle) {
      const { chunk_size: size } = await api('GET', `/uploads/${j.up}`);
      j.t.state = 'scanning'; emit();
      const files: string[][] = [];
      for (const { f } of j.files) {
        const l: string[] = [];
        for (let at = 0; at < f.size; at += size) {
          if (!live()) return;
          const h = new Uint8Array(await crypto.subtle.digest('SHA-256', await f.slice(at, at + size).arrayBuffer()));
          l.push(Array.from(h, (b) => b.toString(16).padStart(2, '0')).join(''));
        }
        files.push(l);
      }
      await api('POST', `/uploads/${j.up}/reuse`, { files });
      j.reused = true;
      j.t.state = 'running'; emit();
    }
    for (let round = 0; round < 5 && live(); round++) {
      const s = await api('GET', `/uploads/${j.up}`);
      // Finished already: an earlier try got that far before the answer was lost.
      if (s.state === 'done') { Object.assign(j.t, { state: 'done', done: j.t.size, game_id: s.game_id, version_id: s.version_id }); emit(); return; }
      j.t.done = s.received;
      const have = new Set<string>();
      for (const [f, c, n] of s.have) for (let k = 0; k < n; k++) have.add(`${f}:${c + k}`);
      const groups: [number, number][][] = [];
      let cur: [number, number][] = [], size = 0;
      j.files.forEach(({ f }, i) => {
        for (let c = 0; c * s.chunk_size < f.size; c++) {
          if (have.has(`${i}:${c}`)) continue;
          const len = Math.min(s.chunk_size, f.size - c * s.chunk_size);
          if (cur.length && (size + len > REQUEST || cur.length >= 2000)) { groups.push(cur); cur = []; size = 0; }
          cur.push([i, c]); size += len;
        }
      });
      if (cur.length) groups.push(cur);
      if (!groups.length) break;
      let next = 0, seen = j.t.done, at = performance.now();
      const worker = async () => {
        while (live() && next < groups.length) {
          const g = groups[next++];
          for (let tries = 0; ; tries++) {
            try {
              const { body, bytes } = await pack(j, g, s.chunk_size);
              const r = await fetch(`/api/v1/uploads/${j.up}/chunks`, { method: 'POST', headers: { 'x-alexandarr': '1', 'content-type': 'application/octet-stream' }, body, signal: j.abort!.signal });
              if (!r.ok) { const e = await r.json().catch(() => null); throw Object.assign(new Error(e?.error?.message ?? `The server answered ${r.status}.`), { fatal: r.status < 500 || r.status === 507 }); }
              j.t.done = Math.min(j.t.size, j.t.done + bytes);
              const now = performance.now();
              if (now - at > 800) { j.t.rate = j.t.rate * 0.5 + ((j.t.done - seen) / (now - at)) * 500; seen = j.t.done; at = now; }
              if (live()) emit();
              break;
            } catch (e: any) {
              if (!live()) return;
              if (e.fatal || tries >= 6) throw e.name === 'TypeError' ? Object.assign(new Error('The connection to the server dropped.'), { away: true }) : e;
              await new Promise((r) => setTimeout(r, 500 * 2 ** tries));
            }
          }
        }
      };
      await Promise.all(Array.from({ length: PARALLEL }, worker));
    }
    if (!live()) return;
    j.t.state = 'finishing'; j.t.rate = 0; emit();
    const d = await api('POST', `/uploads/${j.up}/complete`);
    Object.assign(j.t, { state: 'done', done: j.t.size, game_id: d.game_id, version_id: d.version_id });
  } catch (e: any) {
    if (live()) {
      j.abort?.abort(); j.run++; j.t.rate = 0;
      if (e.status === 0 || e.away) {
        // The server is restarting or the network is gone. Keep the queue and try again.
        j.t.state = 'queued'; j.t.error = "The server can't be reached. Trying again every 20 seconds.";
        clearTimeout(hold);
        hold = window.setTimeout(() => { hold = 0; next(); }, 20000);
      } else { j.t.state = 'error'; j.t.error = e.message; }
    }
  }
  emit();
  next();
}

export const webMover: Mover = {
  pick: (kind) => new Promise((ok) => {
    const el = document.createElement('input');
    // On the page but unseen: a browser may discard a loose one while its dialog is open.
    document.querySelectorAll('input.picker').forEach((x) => x.remove());
    el.className = 'picker'; el.hidden = true;
    document.body.append(el);
    el.type = 'file';
    if (kind === 'files') el.multiple = true; else el.webkitdirectory = true;
    el.oncancel = () => ok([]);
    el.onchange = () => {
      const all = [...(el.files ?? [])];
      const rel = (f: File) => f.webkitRelativePath.split('/').slice(1).join('/');
      const keep = (files: { f: File; path: string }[], name: string, k: 'file' | 'folder', dir = ''): Picked => {
        const token = id();
        picked.set(token, { files, name, kind: k });
        return { token, name, kind: k, files: files.length, size: files.reduce((a, b) => a + b.f.size, 0), dir };
      };
      picked.clear();
      if (!all.length) ok([]);
      else if (kind === 'folder') ok([keep(all.map((f) => ({ f, path: rel(f) })), all[0].webkitRelativePath.split('/')[0], 'folder')]);
      else ok(all.map((f) => keep([{ f, path: f.name }], f.name, 'file', kind === 'each' ? rel(f).split('/').slice(0, -1).join('/') : '')));
    };
    el.click();
  }),
  async startUploads(all) {
    const at = Date.now() / 1000;
    const made = all.map((o, i): Job => {
      const from = o.items.map((x) => { const p = picked.get(x.token); if (!p) throw new Error('Choose the files or the folder again.'); return { p, path: x.path }; });
      const one = from.length === 1 ? from[0].p : null;
      const files = one ? one.files : from.map((x) => ({ f: x.p.files[0].f, path: x.path }));
      const name = one ? one.name : o.name;
      const t: Transfer = { id: id(), dir: 'up', title: o.title || name, size: files.reduce((a, b) => a + b.f.size, 0), done: 0, rate: 0, state: 'queued', at: at + i / 1e5 };
      return { t, files, opts: { title: o.title, label: o.label, platform: o.platform, game_id: o.game_id }, kind: one ? one.kind : 'folder', name, run: 0 };
    });
    picked.clear();
    jobs.push(...made);
    emit(); next();
  },
  transfers: async () => list(),
  onTransfers(cb) { subs.add(cb); return () => subs.delete(cb); },
  async transferAction(ids, a) {
    const set = new Set([ids].flat()), mine = jobs.filter((j) => set.has(j.t.id));
    if (a === 'resume') { clearTimeout(hold); hold = 0; for (const j of mine) if (j.t.state === 'paused' || j.t.state === 'error') { j.t.state = 'queued'; j.t.error = undefined; } }
    // Hold everything back first, so stopping one doesn't start the next.
    if (a === 'pause' || a === 'cancel') for (const j of mine) if (j.t.state !== 'done' && !(a === 'pause' && j.t.state === 'finishing')) { j.run++; j.abort?.abort(); Object.assign(j.t, { state: 'paused', rate: 0, error: undefined }); }
    if (a === 'cancel' || a === 'remove') {
      for (const j of mine) jobs.splice(jobs.indexOf(j), 1);
      emit();
      for (const j of mine) if (j.up && j.t.state !== 'done') await api('DELETE', `/uploads/${j.up}`).catch(() => {});
    }
    emit(); next();
  },
};
addEventListener('beforeunload', (e) => { if (jobs.some((j) => ['queued', 'running', 'finishing'].includes(j.t.state))) e.preventDefault(); });
