import { useEffect, useState } from 'react';
import { api, bytes, count, native } from './api';
import { A, Icon, useAction, useApp } from './kit';
import { matchFound, probe, type Fingerprints, type Match } from './scanmatch';
import type { Folders } from './folders';
import type { ClientSettings, Transfer } from './types';

/** A path as people read it: Android's folder addresses become “Internal storage/ROMs/…”. */
export function pretty(p: string): string {
  const m = /^content:\/\/[^/]+\/tree\/([^/]+)(.*)$/.exec(p);
  if (!m) return p;
  const top = decodeURIComponent(m[1]).replace(/^primary:/, 'Internal storage/').replace(/^([0-9A-F]{4}-[0-9A-F]{4}):/i, 'SD card/');
  return (top + decodeURIComponent(m[2])).replace(/\/+/g, '/').replace(/\/$/, '');
}
const same = (a: string, b: string) => pretty(a).replace(/[\\/]+$/, '').toLowerCase() === pretty(b).replace(/[\\/]+$/, '').toLowerCase();
/** Whether a found copy is already listed as on this device. */
export const isLinked = (m: Match, ts: Transfer[]) => ts.some((t) => t.dir === 'down' && t.state === 'done' && t.version_id === m.version_id && !!t.path && same(t.path, m.path));

let busy = false;
/** Looks through folders for games the server has. */
export async function findInstalled(roots: string[] | 'computer'): Promise<Match[]> {
  if (busy) throw new Error('A search is already running.');
  busy = true;
  try {
    const fp = await api<Fingerprints>('GET', '/library/fingerprints');
    if (!fp.files.length && !fp.inner.length) return [];
    return matchFound(fp, await native!.scanFiles!({ roots, ...probe(fp) }));
  } finally { busy = false; }
}
export const link = (l: Match[]) => native!.linkLocal!(l.map((m) => ({ version_id: m.version_id, game_id: m.game_id, title: m.title, size: m.size, path: m.path, label: pretty(m.path), ...(m.files ? { files: m.files } : {}) })));

/** When the app starts, looks through the chosen folders and marks what it finds as installed. */
export function startAutoFind() {
  if (!native?.scanFiles || native.screen === 'bottom') return;
  window.setTimeout(() => void (async () => {
    const f = (await native!.settings()).folders?.scan;
    if (!f?.auto || !f.folders.length) return;
    const ts = await native!.transfers();
    const fresh = (await findInstalled(f.folders.map((x) => x.root))).filter((m) => !isLinked(m, ts));
    if (fresh.length) await link(fresh);
  })().catch(() => {}), 20000);
}

/** Account → This device: find games that are already here, and mark them as installed. */
export function FindInstalled({ s, set }: { s: ClientSettings; set: (s: ClientSettings) => void }) {
  const { transfers } = useApp();
  const f: Folders = s.folders ?? { preset: 'none', map: {}, flat: false };
  const sc = f.scan ?? { folders: [], auto: false };
  const [p, setP] = useState<{ files: number; found: number; at: string } | null>(null);
  const [res, setRes] = useState<Match[] | null>(null);
  const [off, setOff] = useState<Set<string>>(new Set());
  const run = useAction();
  useEffect(() => native?.onScan?.(setP), []);
  const save = (n: Folders['scan'], msg?: string) => run.do(async () => set(await native!.setSettings({ folders: { ...f, scan: n } })), msg);
  const desktop = native?.platform !== 'android';
  const installDirs = Object.values(f.dirs ?? {});
  const roots = [...new Map([...sc.folders, ...installDirs].map((x) => [x.root, x])).values()];
  const look = (r: string[] | 'computer') => run.do(async () => { setRes(null); setP({ files: 0, found: 0, at: '' }); try { setRes(await findInstalled(r)); setOff(new Set()); } finally { setP(null); } });
  const key = (m: Match) => `${m.version_id}\n${m.path}`;
  const fresh = (res ?? []).filter((m) => !isLinked(m, transfers));
  const chosen = fresh.filter((m) => !off.has(key(m)));
  const games = [...new Set((res ?? []).map((m) => m.game_id))];
  return <div className="field findhere"><span>Games already here</span>
    <small>Finds copies of the server’s games on this {desktop ? 'computer' : 'device'} by their checksums, whatever their file names, and marks them as installed where they are. Only files the same size as one on the server are read, so even a big drive is quick.</small>
    {sc.folders.map((x) => <div key={x.root} className="picked"><span><b>{x.label}</b></span><button onClick={() => save({ ...sc, folders: sc.folders.filter((y) => y.root !== x.root) }, 'Folder removed')}>Remove</button></div>)}
    <label className="check"><input type="checkbox" checked={sc.auto} disabled={!roots.length} onChange={(e) => save({ ...sc, auto: e.target.checked }, 'Saved')} />Look in these folders{installDirs.length ? ' and the install folders' : ''} when the app starts, and mark new finds as installed</label>
    {p ? <div className="scanning"><div className="loading" /><p>Looked at {count(p.files, 'file')}{p.found ? `, ${p.found} possible match${p.found === 1 ? '' : 'es'}` : ''}.{p.at && <small><code>{pretty(p.at)}</code></small>}</p><button onClick={() => void native!.cancelScan!()}>Stop</button></div>
      : <div className="btns">
        <button disabled={run.busy} onClick={() => run.do(async () => { const r = await native!.pickFolder!('Choose a folder to look in'); if (!r) return; if (!sc.folders.some((x) => x.root === r.root)) set(await native!.setSettings({ folders: { ...f, scan: { ...sc, folders: [...sc.folders, r] } } })); await look([r.root]).catch(() => {}); })}><Icon n="plus" s={18} />Look in a folder</button>
        {roots.length > 0 && <button disabled={run.busy} onClick={() => look(roots.map((x) => x.root))}>Look in {roots.length === 1 ? 'that folder' : `these ${roots.length} folders`} again</button>}
        {desktop && <button disabled={run.busy} onClick={() => look('computer')}>Look through this computer</button>}
      </div>}
    {res && (res.length === 0 ? <p className="soft">No games from the server were found there.</p> : <>
      <p>Found {count(games.length, 'game')}{res.length > games.length ? ` in ${res.length} places` : ''}.{fresh.length < res.length && ` ${res.length - fresh.length} already marked as installed.`}</p>
      <ul className="found">{games.map((g) => { const l = res.filter((m) => m.game_id === g), m0 = l[0]; return <li key={g}>
        <div><A to={`/library/game/${g}`}><b>{m0.title}</b></A><small>{m0.platform}{l.length > 1 && `. Found in ${l.length} places`}</small></div>
        <ul>{l.map((m) => { const done = isLinked(m, transfers), k = key(m); return <li key={k}>
          {done ? <span className="tick"><Icon n="check" s={16} /></span> : <input type="checkbox" checked={!off.has(k)} aria-label={`Mark ${pretty(m.path)} as installed`} onChange={() => { const n = new Set(off); n.has(k) ? n.delete(k) : n.add(k); setOff(n); }} />}
          <span><code>{pretty(m.path)}</code><small>{[m.label, m.how === 'folder' ? 'Whole folder' : m.how === 'files' ? `${m.files!.length} files, loose in this folder` : m.how === 'archive' ? 'The ROM from the server’s archive' : '', bytes(m.size), done ? 'Marked as installed' : ''].filter(Boolean).join('. ')}</small></span></li>; })}</ul>
      </li>; })}</ul>
      {fresh.length > 0 && <div className="btns"><button className="primary" disabled={run.busy || !chosen.length} onClick={() => run.do(async () => { await link(chosen); }, `${count(chosen.length, 'copy', 'copies')} marked as installed`)}>Mark {chosen.length === fresh.length ? 'all' : chosen.length} as installed</button></div>}
    </>)}
  </div>;
}
