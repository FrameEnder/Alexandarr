import { api } from './api';
import type { Mover, Picked, Transfer, UploadOptions } from './types';

/** Uploads from the browser, using the same chunk protocol as the apps. */
const REQUEST = 16 << 20, PARALLEL = 4, HEAD = 44;
interface Job { t: Transfer; files: { f: File; path: string }[]; opts: UploadOptions; kind: 'file' | 'folder'; name: string; up?: string; run: number; abort?: AbortController }

const picked = new Map<string, { files: { f: File; path: string }[]; name: string; kind: 'file' | 'folder' }>();
const jobs: Job[] = [];
const subs = new Set<(t: Transfer[]) => void>();
const emit = () => subs.forEach((s) => s(jobs.map((j) => ({ ...j.t }))));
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
    }
    for (let round = 0; round < 5 && live(); round++) {
      const s = await api('GET', `/uploads/${j.up}`);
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
              if (e.fatal || tries >= 6) throw e.name === 'TypeError' ? new Error('The connection to the server dropped. Press Resume to carry on.') : e;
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
  } catch (e) {
    if (live()) { j.abort?.abort(); j.run++; Object.assign(j.t, { state: 'error', rate: 0, error: (e as Error).message }); }
  }
  emit();
}

export const webMover: Mover = {
  pick: (kind) => new Promise((ok) => {
    const el = document.createElement('input');
    el.type = 'file';
    if (kind === 'folder') el.webkitdirectory = true;
    el.oncancel = () => ok(null);
    el.onchange = () => {
      const list = [...(el.files ?? [])];
      if (!list.length) return ok(null);
      const name = kind === 'folder' ? list[0].webkitRelativePath.split('/')[0] : list[0].name;
      const files = list.map((f) => ({ f, path: kind === 'folder' ? f.webkitRelativePath.split('/').slice(1).join('/') : f.name }));
      const p: Picked = { token: id(), name, kind, files: files.length, size: files.reduce((a, b) => a + b.f.size, 0) };
      picked.set(p.token, { files, name, kind });
      ok(p);
    };
    el.click();
  }),
  async startUpload(opts) {
    const p = picked.get(opts.token);
    if (!p) throw new Error('Choose the file or folder again.');
    picked.delete(opts.token);
    const t: Transfer = { id: id(), dir: 'up', title: opts.title || p.name, size: p.files.reduce((a, b) => a + b.f.size, 0), done: 0, rate: 0, state: 'queued', at: Date.now() / 1000 };
    const j: Job = { t, files: p.files, opts, kind: p.kind, name: p.name, run: 0 };
    jobs.unshift(j);
    void send(j);
    return t.id;
  },
  transfers: async () => jobs.map((j) => ({ ...j.t })),
  onTransfers(cb) { subs.add(cb); return () => subs.delete(cb); },
  async transferAction(tid, a) {
    const i = jobs.findIndex((j) => j.t.id === tid), j = jobs[i];
    if (!j) return;
    if (a === 'resume') { void send(j); return; }
    if (a === 'pause' || a === 'cancel') { j.run++; j.abort?.abort(); j.t.state = 'paused'; j.t.rate = 0; }
    if (a === 'cancel' || a === 'remove') { jobs.splice(i, 1); if (j.up && j.t.state !== 'done') await api('DELETE', `/uploads/${j.up}`).catch(() => {}); }
    emit();
  },
};
addEventListener('beforeunload', (e) => { if (jobs.some((j) => j.t.state === 'running' || j.t.state === 'finishing')) e.preventDefault(); });
