import { useEffect, useRef, useState } from 'react';
import { ago, api, bytes, count, native, useGet } from './api';
import { A, Confirm, Icon, Loading, useAction } from './kit';
import { canSync, changeConfig, lastSync, loadConfig, onSaveStatus, resolve, saveStatus, syncAll, type SaveConfig, type SetInfo } from './saves';
import { digestText, GAME_FOLDERS, WHOLE_FOLDERS, type Place } from './savesync';
import type { FullGame } from './types';

interface Rev { id: number; size: number; files: number; device: string; note: string; created_at: number; head: boolean }
const KIND: Record<SetInfo['kind'], string> = { game: 'Game', folder: 'Folder', ludusavi: 'PC game (Ludusavi)' };

function useStatus() { const [, d] = useState(0); useEffect(() => onSaveStatus(() => d((n) => n + 1)), []); }
const keyOf = (s: SetInfo) => s.kind === 'game' ? `g:${s.game_id}` : `${s.kind === 'folder' ? 'f' : 'l'}:${s.name.toLowerCase()}`;
const where = (s: SetInfo) => s.saved_at ? `Saved ${ago(s.saved_at).toLowerCase()}${s.device ? ` from ${s.device}` : ''}` : 'Nothing saved yet';
const note = (r: Rev) => r.note === 'aside' ? 'Kept when another device’s saves were chosen' : r.note.startsWith('restored:') ? `Brought back from ${ago(+r.note.slice(9)).toLowerCase()}` : '';

async function hex(b: ArrayBuffer) { return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), (x) => x.toString(16).padStart(2, '0')).join(''); }
async function b64(b: ArrayBuffer) { let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); }

/** A set's earlier revisions, each of which can be brought back. */
function Revisions({ set, changed }: { set: SetInfo; changed: () => void }) {
  const { data, error, reload } = useGet<SetInfo & { list: Rev[] }>(`/saves/${set.id}`);
  const run = useAction();
  if (!data) return <Loading error={error} />;
  return <ul className="revs">{data.list.map((r) => <li key={r.id}>
    <span><b>{new Date(r.created_at * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</b><small>{[r.device, note(r)].filter(Boolean).join('. ') || 'From the web page'}. {count(r.files, 'file')}, {bytes(r.size)}</small></span>
    <span className="btns">{r.head ? <span className="soft">Current</span> : <button disabled={run.busy} onClick={() => run.do(async () => { await api('POST', `/saves/revisions/${r.id}/restore`); await reload(); changed(); }, 'Brought back. Your devices get it on their next sync.')}>Bring back</button>}
      {!native && <a className="btn" href={`/api/v1/saves/revisions/${r.id}/zip`} download>Download</a>}</span></li>)}</ul>;
}

/** Cloud saves for one game, on its library page. */
export function GameSaves({ g }: { g: FullGame }) {
  useStatus();
  const { data, reload } = useGet<{ sets: SetInfo[] }>('/saves');
  const [cfg, setCfg] = useState<SaveConfig | null>(null);
  const [open, setOpen] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const run = useAction();
  useEffect(() => { if (canSync()) void loadConfig().then(setCfg); }, []);
  const set = data?.sets.find((s) => s.kind === 'game' && s.game_id === g.id);
  const key = `g:${g.id}`, st = saveStatus(key);
  const sync = () => run.do(async () => { await syncAll(key); await reload(); });
  const upload = (files: File[]) => run.do(async () => {
    const s = set ?? await api<SetInfo>('POST', '/saves', { kind: 'game', game_id: g.id });
    const list = await Promise.all(files.map(async (f) => { const b = await f.arrayBuffer(); return { path: `retroarch-saves/${f.name}`, data: await b64(b), sha: crypto.subtle ? await hex(b) : String(Math.random()) }; }));
    const digest = crypto.subtle ? await hex(new TextEncoder().encode(digestText(list)).buffer as ArrayBuffer) : String(Date.now());
    await api('POST', `/saves/${s.id}/revisions`, { base: s.head, digest, device: 'Web page', mode: 'force', files: list.map(({ path, data }) => ({ path, data })) });
    await reload();
  }, 'Saved to the cloud');
  const none = canSync() && cfg && !cfg.folders.length;
  return <section className="saves"><h2 className="sec">Cloud saves</h2>
    <div className="panel stack">
      <p>{set?.head ? <>{where(set)}. {count(set.files, 'file')}, {bytes(set.size)}.</> : 'No saves in the cloud for this game yet.'}</p>
      {canSync() && (none ? <p className="soft">Choose where your emulators keep saves, and they’re kept in the cloud from then on. {native?.screen === 'bottom' ? 'Set it up in Settings, under Cloud saves.' : <A to="/account">Set up cloud saves</A>}</p>
        : st?.state === 'conflict' ? <div className="note warn stack"><p>{st.message} Which should this device keep?</p><div className="btns">
            <button disabled={run.busy} onClick={() => run.do(async () => { await resolve(key, 'mine'); await reload(); }, 'This device’s saves are now in the cloud')}>Keep this device’s</button>
            <button disabled={run.busy} onClick={() => run.do(async () => { await resolve(key, 'cloud'); await reload(); }, 'The cloud’s saves are on this device. Its old ones are kept as an earlier save.')}>Use the cloud’s</button></div></div>
        : <p className="soft">{st?.state === 'syncing' ? 'Syncing…' : st?.state === 'error' ? `The last sync stopped: ${st.message}` : st?.state === 'none' ? 'No save files for this game in your save folders yet.' : st ? `Synced ${ago(st.at).toLowerCase()}.` : 'Synced when the app starts and every 10 minutes.'}</p>)}
      <div className="btns">
        {canSync() && !none && <button disabled={run.busy || st?.state === 'syncing'} onClick={sync}>Sync now</button>}
        {!native && <><button disabled={run.busy} onClick={() => file.current?.click()}><Icon n="up" s={18} />Add save files</button>
          <input ref={file} type="file" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) void upload(f); }} /></>}
        {!!set?.revisions && <button className="link" aria-expanded={open} onClick={() => setOpen(!open)}><Icon n={open ? 'up' : 'down'} s={16} />{open ? 'Hide' : 'Show'} earlier saves</button>}
      </div>
      {!native && <p className="soft">Files added here go to the RetroArch saves folder on your devices.</p>}
      {open && set && <Revisions set={set} changed={() => void reload()} />}
    </div></section>;
}

/** Picking a save folder: the suggested ones found here, or any other. */
function AddFolder({ places, whole, taken, onAdd }: { places: Place[]; whole: boolean; taken: string[]; onAdd: (p: Place, root: { root: string; label: string }, name: string) => Promise<void> }) {
  const free = places.filter((p) => p.id === 'other' || !taken.includes(p.id));
  const [id, setId] = useState(free[0]?.id ?? 'other');
  const [hints, setHints] = useState<string[]>([]);
  const p = places.find((x) => x.id === id) ?? places[places.length - 1];
  const [name, setName] = useState(p.name);
  const run = useAction();
  useEffect(() => { setName(p.id === 'other' ? '' : p.name); setHints([]); if (native?.saveFolderHints && p.paths.length) void native.saveFolderHints(p.paths).then(setHints); }, [id]);
  const add = (root: { root: string; label: string } | null) => { if (root) return onAdd(p, root, name.trim() || p.name); };
  return <div className="stack addsave">
    <div className="inline"><select value={id} onChange={(e) => setId(e.target.value)} aria-label="Which emulator">{free.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
      {whole && <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, such as Yuzu saves" aria-label="Name of the set" />}</div>
    <small className="soft">{p.note}{native?.platform === 'android' && p.android ? ` On Android it’s usually ${p.android}.` : ''}{whole ? ' Devices that use the same name share the set.' : ''}</small>
    <div className="btns">
      {hints.map((h) => <button key={h} disabled={run.busy || (whole && !name.trim())} onClick={() => run.do(async () => add(await native!.useSaveFolder!(h)), 'Folder added')}>Use <code>{h}</code></button>)}
      <button disabled={run.busy || (whole && !name.trim())} onClick={() => run.do(async () => add(await native!.pickSaveFolder!(`Choose the ${p.name} folder`)), 'Folder added')}>{hints.length ? 'Choose another folder' : 'Choose the folder'}</button>
    </div></div>;
}

function Ludusavi({ cfg, save }: { cfg: SaveConfig; save: (f: (c: SaveConfig) => void, msg?: string) => Promise<void> }) {
  const [games, setGames] = useState<{ name: string; size: number }[] | null>(null);
  const [found, setFound] = useState<boolean | null>(null);
  const run = useAction();
  useEffect(() => { void native!.ludusavi!('find').then((r) => setFound(r.found)).catch(() => setFound(false)); }, []);
  const shown = [...new Set([...cfg.ludusavi, ...(games ?? []).map((g) => g.name)])].sort((a, b) => a.localeCompare(b));
  return <div className="field"><span>PC games through Ludusavi</span>
    <small>Ludusavi knows where thousands of PC games keep their saves, Steam games on Bazzite and SteamOS included. {found === false && 'It isn’t installed here: install it from Flathub or its website, then come back.'}</small>
    {found && <div className="btns"><button disabled={run.busy} onClick={() => run.do(async () => setGames(await native!.ludusavi!('list')))}>{games ? 'Look again' : 'Find games with saves'}</button></div>}
    {shown.length > 0 && <div className="savegames">{shown.map((n) => { const on = cfg.ludusavi.includes(n), g = games?.find((x) => x.name === n); return <label key={n} className="check"><input type="checkbox" checked={on} onChange={(e) => save((c) => { c.ludusavi = e.target.checked ? [...c.ludusavi, n] : c.ludusavi.filter((x) => x !== n); })} />{n}{g ? <small className="soft"> {bytes(g.size)}</small> : null}</label>; })}</div>}
  </div>;
}

/** Account page: what this device syncs, and every set in the cloud. */
export function CloudSaves() {
  useStatus();
  const { data, error, reload } = useGet<{ sets: SetInfo[] }>('/saves');
  const [cfg, setCfg] = useState<SaveConfig | null>(null);
  const [gone, setGone] = useState<SetInfo | null>(null);
  const [adding, setAdding] = useState<'' | 'game' | 'whole'>('');
  const run = useAction();
  useEffect(() => { if (canSync()) void loadConfig().then(setCfg); }, []);
  const save = (f: (c: SaveConfig) => void, msg?: string) => run.do(async () => setCfg(await changeConfig(f)), msg);
  const problems = (data?.sets ?? []).map((s) => ({ s, st: saveStatus(keyOf(s)) })).filter((x) => x.st?.state === 'conflict' || x.st?.state === 'error');
  const unlinked = (data?.sets ?? []).filter((s) => s.kind === 'folder' && cfg && !cfg.links.some((l) => l.name.toLowerCase() === s.name.toLowerCase()));
  return <><h2 className="sec" id="saves">Cloud saves</h2>
    {cfg && <div className="panel stack">
      <p className="soft">Saves from this device go to the server and come back on your other devices. The last 10 of each are kept, so an older one can always be brought back.</p>
      <label className="check"><input type="checkbox" checked={cfg.auto} onChange={(e) => save((c) => { c.auto = e.target.checked; }, 'Saved')} />Sync on their own: when the app starts, every 10 minutes, and when you come back to it</label>
      <label className="check"><input type="checkbox" checked={cfg.states} onChange={(e) => save((c) => { c.states = e.target.checked; }, 'Saved')} />Include save states, not just in-game saves</label>
      <div className="field"><span>Folders with a save for each game</span>
        <small>Saves named after a game’s file, like RetroArch’s, are matched to the games you’ve downloaded.</small>
        {cfg.folders.map((f) => <div key={f.key} className="picked"><span><b>{GAME_FOLDERS.find((p) => f.key.startsWith(p.id))?.name ?? 'Folder'}</b><code>{f.label}</code></span><button onClick={() => save((c) => { c.folders = c.folders.filter((x) => x.key !== f.key); }, 'Folder removed')}>Remove</button></div>)}
        {adding === 'game' ? <AddFolder places={GAME_FOLDERS} whole={false} taken={cfg.folders.map((f) => f.key)} onAdd={async (p, r) => { await save((c) => { let k = p.id, i = 2; while (c.folders.some((x) => x.key === k)) k = `${p.id}-${i++}`; c.folders.push({ key: k, ...r }); }); setAdding(''); }} />
          : <div className="btns"><button onClick={() => setAdding('game')}><Icon n="plus" s={18} />Add a folder</button></div>}
      </div>
      <div className="field"><span>Whole folders</span>
        <small>For emulators that keep saves their own way, such as memory cards. The folder is kept as one set.</small>
        {cfg.links.map((l) => <div key={l.name} className="picked"><span><b>{l.name}</b><code>{l.label}</code></span><button onClick={() => save((c) => { c.links = c.links.filter((x) => x.name !== l.name); }, 'Folder removed')}>Remove</button></div>)}
        {unlinked.map((s) => <div key={s.id} className="picked"><span><b>{s.name}</b><small className="soft">In the cloud, not on this device yet</small></span><button disabled={run.busy} onClick={() => run.do(async () => { const r = await native!.pickSaveFolder!(`Choose the folder for ${s.name}`); if (r) setCfg(await changeConfig((c) => { c.links.push({ name: s.name, ...r }); })); })}>Choose its folder</button></div>)}
        {adding === 'whole' ? <AddFolder places={WHOLE_FOLDERS} whole taken={cfg.links.map((l) => WHOLE_FOLDERS.find((p) => p.name === l.name)?.id ?? '')} onAdd={async (_p, r, name) => { await save((c) => { if (c.links.some((x) => x.name.toLowerCase() === name.toLowerCase())) throw new Error(`There’s already a folder called ${name}.`); c.links.push({ name, ...r }); }); setAdding(''); }} />
          : <div className="btns"><button onClick={() => setAdding('whole')}><Icon n="plus" s={18} />Add a whole folder</button></div>}
      </div>
      {native?.ludusavi && <Ludusavi cfg={cfg} save={save} />}
      {problems.map(({ s, st }) => <div key={s.id} className="note warn stack"><p><b>{s.title}</b>: {st!.message}</p>{st!.state === 'conflict' && <div className="btns">
        <button disabled={run.busy} onClick={() => run.do(async () => { await resolve(keyOf(s), 'mine'); await reload(); }, 'Saved')}>Keep this device’s</button>
        <button disabled={run.busy} onClick={() => run.do(async () => { await resolve(keyOf(s), 'cloud'); await reload(); }, 'Done')}>Use the cloud’s</button></div>}</div>)}
      <div className="btns"><button className="primary" disabled={run.busy} onClick={() => run.do(async () => { await syncAll(); await reload(); }, 'Saves synced')}>Sync now</button><span className="soft">{lastSync() ? `Last synced ${ago(lastSync()).toLowerCase()}` : ''}</span></div>
    </div>}
    {!data ? <Loading error={error} /> : data.sets.length > 0 ? <div className="table stack"><table><tbody>{data.sets.map((s) => <tr key={s.id}>
      <td>{s.kind === 'game' && s.game_id ? <A to={`/library/game/${s.game_id}`}><b>{s.title}</b></A> : <b>{s.title}</b>}<small>{KIND[s.kind]}</small></td>
      <td>{where(s)}</td><td>{bytes(s.size)}</td><td className="act"><button onClick={() => setGone(s)}>Delete</button></td></tr>)}</tbody></table></div>
      : !cfg && <p className="soft">No saves in the cloud yet. The desktop and Android apps keep them in sync; here you can add save files on a game’s library page.</p>}
    {gone && <Confirm title={`Delete the cloud saves for ${gone.title}?`} yes="Delete saves" danger onClose={() => setGone(null)} onYes={async () => { await api('DELETE', `/saves/${gone.id}`); await reload(); }}><p>Every saved copy goes from the server. Saves on your devices stay where they are.</p></Confirm>}
  </>;
}
