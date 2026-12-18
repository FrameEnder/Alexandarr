import { useEffect, useMemo, useState } from 'react';
import { api, bytes, count, left, native, useGet } from './api';
import { A, Confirm, Empty, Ext, Field, go, Icon, mover, useAction, useApp, useRoute } from './kit';
import { bundle, group, isJunk, platformOf, type Loose } from './group';
import { DeleteLocal } from './library';
import type { FullGame, Picked, PickKind, Transfer } from './types';

const asLoose = (p: Picked): Loose => ({ token: p.token, name: p.name, size: p.size, dir: p.dir ?? '' });

/** The check before a batch goes up: which games, and which are already there. */
function Batch({ files, skipped, onBack }: { files: Loose[]; skipped: number; onBack: () => void }) {
  const { server, toast } = useApp();
  const [one, setOne] = useState(false);
  const games = useMemo(() => (one ? [bundle(files[0].dir.split('/')[0] || files[0].name.replace(/\.[^.]+$/, ''), files)] : group(files)), [files, one]);
  const [known, setKnown] = useState<Set<string> | null>(null);
  const [off, setOff] = useState<Set<number>>(new Set());
  const [platform, setPlatform] = useState('');
  const run = useAction();
  useEffect(() => { let live = true; api<{ known: number[] }>('POST', '/uploads/check', { files: files.map(({ name, size }) => ({ name, size })) }).then((r) => { if (live) setKnown(new Set(r.known.map((i) => files[i].token))); }).catch(() => { if (live) setKnown(new Set()); }); return () => { live = false; }; }, [files]);
  const have = useMemo(() => games.map((g) => !!known && g.files.every((f) => known.has(f.token))), [games, known]);
  useEffect(() => setOff(new Set(have.flatMap((h, i) => (h ? [i] : [])))), [have]);
  const on = games.filter((_, i) => !off.has(i));
  const size = on.reduce((a, g) => a + g.size, 0);
  const flip = (i: number) => setOff((s) => { const n = new Set(s); if (!n.delete(i)) n.add(i); return n; });
  const dupes = have.filter(Boolean).length;
  return <form className="form" onSubmit={(e) => { e.preventDefault(); void run.do(async () => {
    await mover.startUploads(on.map((g) => ({ items: g.items, name: g.name, size: g.size, title: '', label: '', platform: platform || platformOf(g), game_id: null })));
    toast(on.length === 1 ? 'Upload started' : `${on.length} uploads queued`); go('/transfers');
  }); }}>
    <div className="picked"><div><b>{count(games.length, 'game')} from {count(files.length, 'file')}</b><small>{[dupes ? `${dupes} already in the archive` : '', skipped ? `${count(skipped, 'other file')} left out, such as saves, pictures and notes` : ''].filter(Boolean).join('. ') || 'Each gets its own listing.'}</small></div><button type="button" onClick={onBack}>Choose again</button></div>
    <div className="bar batchbar"><label className="check"><input type="checkbox" checked={!on.length ? false : on.length === games.length} ref={(x) => { if (x) x.indeterminate = on.length > 0 && on.length < games.length; }} onChange={() => setOff(on.length === games.length ? new Set(games.map((_, i) => i)) : new Set())} />Select all</label>
      <label className="check"><input type="checkbox" checked={one} onChange={(e) => setOne(e.target.checked)} />These files are all one game</label></div>
    <ul className="batch">{games.map((g, i) => <li key={g.files[0].token}><label><input type="checkbox" checked={!off.has(i)} onChange={() => flip(i)} /><span><b>{g.name}</b>{(g.files.length > 1 || have[i] || platformOf(g)) && <small>{[platform || platformOf(g), g.files.length > 1 ? count(g.files.length, 'file') : '', have[i] ? 'Already in the archive' : ''].filter(Boolean).join(', ')}</small>}</span><span className="num">{bytes(g.size)}</span></label></li>)}</ul>
    <Field label="Platform" hint="Leave on automatic for a mixed set. Disc images such as ISO, BIN and CHD are recognized when their folder is named after the console, such as PS2. Otherwise choose one here."><select value={platform} onChange={(e) => setPlatform(e.target.value)}><option value="">Detect automatically</option>{server.platforms.map((x) => <option key={x}>{x}</option>)}</select></Field>
    <footer className="sticky"><button className="primary" disabled={run.busy || !on.length || !known}>{on.length === 1 ? `Upload ${bytes(size)}` : `Upload ${on.length} games, ${bytes(size)}`}</button></footer>
  </form>;
}

export function UploadPage() {
  const { q } = useRoute();
  const { server, toast } = useApp();
  const gid = q.get('game');
  const { data: game } = useGet<FullGame>(gid ? `/games/${gid}` : null);
  const [p, set] = useState<Picked[]>([]);
  const [batch, setBatch] = useState<{ files: Loose[]; skipped: number } | null>(null);
  const [o, put] = useState({ title: '', label: '', platform: '' });
  const run = useAction();
  const pick = (k: PickKind) => run.do(async () => {
    const r = await mover.pick(k);
    if (!r.length) return;
    if (gid || k === 'folder' || (k === 'files' && r.length === 1)) { set(r); return; }
    const all = r.map(asLoose), files = k === 'each' ? all.filter((f) => !isJunk(f)) : all;
    if (!files.length) { toast('There are no game files in that folder.', true); return; }
    setBatch({ files, skipped: all.length - files.length });
  });
  const size = p.reduce((a, x) => a + x.size, 0);
  const whole = p.length > 1 ? bundle(game?.title ?? p[0].name, p.map(asLoose)) : null;
  const choice = (k: PickKind, title: string, text: string) => <button disabled={run.busy} onClick={() => pick(k)}><Icon n="up" s={34} /><b>{title}</b><small>{text}</small></button>;
  return <div className="wrap narrow">
    <h1>{game ? `New version of ${game.title}` : 'Upload games'}</h1>
    <p className="soft">{game ? 'It joins the existing listing, beside the other versions.' : 'The listings are made for you, with artwork and details.'}</p>
    {batch ? <Batch files={batch.files} skipped={batch.skipped} onBack={() => setBatch(null)} />
      : !p.length ? <div className="picks">{choice('files', 'Choose files', gid ? 'Several files go up together as one version' : 'One or many. Each ROM, installer or disc image becomes a game')}{choice('folder', 'Choose a game folder', 'The whole folder is one game, such as an installed PC game')}{!gid && choice('each', 'Choose a folder of ROMs', 'Every game in it gets its own listing, subfolders included')}</div>
      : <form className="form" onSubmit={(e) => { e.preventDefault(); void run.do(async () => { await mover.startUploads([{ items: whole ? whole.items : [{ token: p[0].token, path: p[0].name }], name: whole ? whole.name : p[0].name, size, ...o, game_id: gid ? +gid : null }]); go('/transfers'); }); }}>
        <div className="picked"><div><b>{whole ? count(p.length, 'file') : p[0].name}</b><small>{p[0].kind === 'folder' ? `${count(p[0].files, 'file')}, ` : ''}{bytes(size)}</small></div><button type="button" onClick={() => set([])}>Choose something else</button></div>
        {!game && <Field label="Title" hint="Leave empty to work it out from the name and the files."><input value={o.title} onChange={(e) => put({ ...o, title: e.target.value })} /></Field>}
        <Field label="Version" hint="For example 1.5.2, Director's Cut or Japanese. Optional."><input value={o.label} onChange={(e) => put({ ...o, label: e.target.value })} /></Field>
        {!game && <Field label="Platform" hint="Needed only for disc images such as ISO and BIN, which many consoles share."><select value={o.platform} onChange={(e) => put({ ...o, platform: e.target.value })}><option value="">Detect automatically</option>{server.platforms.map((x) => <option key={x}>{x}</option>)}</select></Field>}
        <footer><button className="primary" disabled={run.busy}>Upload {bytes(size)}</button></footer>
      </form>}
  </div>;
}

const WORD: Record<string, string> = { queued: 'Waiting', scanning: 'Reading files', running: '', paused: 'Paused', finishing: 'Finishing', done: 'Done', error: 'Stopped' };

function One({ t }: { t: Transfer }) {
  const run = useAction();
  const act = (a: 'pause' | 'resume' | 'cancel' | 'remove' | 'open') => run.do(() => mover.transferAction(t.id, a));
  const f = t.size ? t.done / t.size : t.state === 'done' ? 1 : 0;
  const busy = ['queued', 'scanning', 'running', 'finishing'].includes(t.state);
  return <li className={`xfer ${t.state}`}>
    <span className="dir"><Icon n={t.dir === 'up' ? 'up' : 'down'} /></span>
    <div><div className="xt"><b>{t.game_id ? <A to={`/game/${t.game_id}`}>{t.title}</A> : t.title}</b><span>{t.state === 'running' ? `${bytes(t.rate)}/s` : WORD[t.state]}</span></div>
      {t.state !== 'done' && <div className="prog" role="progressbar" aria-valuenow={Math.round(f * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={t.title}><i style={{ width: `${f * 100}%` }} /></div>}
      <small>{t.state === 'done' ? bytes(t.size) + (t.path ? ` in ${t.path}` : '') : `${bytes(t.done)} of ${bytes(t.size)}`}{t.state === 'running' && left(t) && `, ${left(t)}`}</small>
      {t.error && <p className="err">{t.error}</p>}</div>
    <div className="acts">
      {busy && t.state !== 'finishing' && <button className="ghost" onClick={() => act('pause')} aria-label="Pause"><Icon n="pause" /></button>}
      {(t.state === 'paused' || t.state === 'error') && <button onClick={() => act('resume')}>Resume</button>}
      {t.state === 'done' && t.dir === 'down' && native && native.platform !== 'android' && <button onClick={() => act('open')}>Open folder</button>}
      {t.state === 'done' && t.dir === 'down' && native && <DeleteLocal t={t} className="ghost" />}
      {t.state === 'done' ? <button className="ghost" onClick={() => act('remove')} aria-label="Remove from this list"><Icon n="close" /></button> : t.state !== 'finishing' && <button className="ghost" onClick={() => act('cancel')} aria-label="Cancel"><Icon n="close" /></button>}
    </div></li>;
}

export function TransfersPage() {
  const { transfers } = useApp();
  const run = useAction();
  const done = transfers.filter((t) => t.state === 'done');
  const rank = { running: 0, finishing: 0, scanning: 0, error: 1, queued: 2, paused: 2, done: 3 };
  const live = transfers.filter((t) => t.state !== 'done').sort((a, b) => rank[a.state] - rank[b.state] || a.at - b.at);
  const ids = (f: (t: Transfer) => boolean) => live.filter(f).map((t) => t.id);
  const going = ids((t) => t.state !== 'paused' && t.state !== 'error' && t.state !== 'finishing'), held = ids((t) => t.state === 'paused' || t.state === 'error');
  const act = (list: string[], a: 'pause' | 'resume' | 'cancel' | 'remove') => run.do(() => mover.transferAction(list, a));
  const [ask, setAsk] = useState(false);
  return <div className="wrap narrow"><h1>{native ? 'Downloads and uploads' : 'Uploads'}</h1>
    {!transfers.length && <Empty title="Nothing here yet"><p>{native ? 'Downloads and uploads show their progress here. They can be paused, and carry on after a restart.' : 'Uploads from this browser show their progress here. Keep the tab open until they finish.'}</p><p><A to="/upload" className="btn primary">Upload games</A></p></Empty>}
    {live.length > 1 && <div className="bar allbar"><span>{live.length.toLocaleString()} left, {bytes(live.reduce((a, t) => a + t.size - t.done, 0))}</span><div className="btns">{going.length > 0 && <button disabled={run.busy} onClick={() => act(going, 'pause')}>Pause all</button>}{held.length > 0 && <button disabled={run.busy} onClick={() => act(held, 'resume')}>Resume all</button>}<button disabled={run.busy} onClick={() => setAsk(true)}>Cancel all</button></div></div>}
    {live.length > 0 && <ul className="xfers">{live.slice(0, 40).map((t) => <One key={t.id} t={t} />)}</ul>}
    {live.length > 40 && <p className="soft center more">and {(live.length - 40).toLocaleString()} more waiting</p>}
    {done.length > 0 && <><div className="bar donebar"><h2 className="sec">{done.length > 1 ? `Finished (${done.length.toLocaleString()})` : 'Finished'}</h2>{done.length > 1 && <button disabled={run.busy} onClick={() => act(done.map((t) => t.id), 'remove')}>Clear list</button>}</div><ul className="xfers">{done.slice(0, 40).map((t) => <One key={t.id} t={t} />)}</ul>{done.length > 40 && <p className="soft center more">and {(done.length - 40).toLocaleString()} earlier</p>}</>}
    {ask && <Confirm title={`Cancel ${count(live.length, 'transfer')}?`} yes="Cancel all" danger onClose={() => setAsk(false)} onYes={() => mover.transferAction(live.map((t) => t.id), 'cancel')}><p>What has finished stays. Anything part-way is discarded.</p></Confirm>}
  </div>;
}

/** Links to the installers of the repository the server's admin has set. */
export function AppsPage() {
  const { server } = useApp();
  const url = `${server.client_repo.replace(/\/+$/, '')}/releases/latest`;
  useEffect(() => { document.title = 'Get the apps'; }, []);
  return <div className="wrap narrow"><h1>Get the apps</h1><p>The apps download over several connections at once, check every piece, and carry on after an interruption. Sign in with this address and your username and password, or an API key from your account page.</p>
    <div className="panel stack"><dl className="plain"><div><dt>Linux</dt><dd>Alexandarr.AppImage</dd></div><div><dt>Windows</dt><dd>Alexandarr-Setup.exe</dd></div><div><dt>Android</dt><dd>Alexandarr.apk</dd></div></dl><p><Ext href={url}>Open the latest release</Ext></p></div>
    <h2 className="sec">This server's address</h2><p><code>{native ? 'Shown under Settings' : location.origin}</code></p></div>;
}
