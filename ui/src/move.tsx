import { useEffect, useState } from 'react';
import { bytes, count, left, native, useGet } from './api';
import { A, Empty, Ext, Field, go, Icon, mover, useAction, useApp, useRoute } from './kit';
import type { FullGame, Picked, Transfer } from './types';

export function UploadPage() {
  const { q } = useRoute();
  const { server } = useApp();
  const gid = q.get('game');
  const { data: game } = useGet<FullGame>(gid ? `/games/${gid}` : null);
  const [p, set] = useState<Picked | null>(null);
  const [o, put] = useState({ title: '', label: '', platform: '' });
  const run = useAction();
  const pick = (k: 'file' | 'folder') => run.do(async () => { const r = await mover.pick(k); if (r) set(r); });
  return <div className="wrap narrow">
    <h1>{game ? `New version of ${game.title}` : 'Upload a game'}</h1>
    <p className="soft">{game ? 'It joins the existing listing, beside the other versions.' : 'Choose one file, such as an installer or a ROM, or the whole game folder. The listing is made for you.'}</p>
    {!p ? <div className="picks"><button disabled={run.busy} onClick={() => pick('folder')}><Icon n="up" s={34} /><b>Choose a folder</b><small>An installed game, or anything with several files</small></button><button disabled={run.busy} onClick={() => pick('file')}><Icon n="up" s={34} /><b>Choose a file</b><small>An installer, archive, disc image or ROM</small></button></div>
      : <form className="form" onSubmit={(e) => { e.preventDefault(); void run.do(async () => { await mover.startUpload({ token: p.token, ...o, game_id: gid ? +gid : null }); go('/transfers'); }); }}>
        <div className="picked"><div><b>{p.name}</b><small>{p.kind === 'folder' ? `${count(p.files, 'file')}, ` : ''}{bytes(p.size)}</small></div><button type="button" onClick={() => set(null)}>Choose something else</button></div>
        {!game && <Field label="Title" hint="Leave empty to work it out from the name and the files."><input value={o.title} onChange={(e) => put({ ...o, title: e.target.value })} /></Field>}
        <Field label="Version" hint="For example 1.5.2, Director's Cut or Japanese. Optional."><input value={o.label} onChange={(e) => put({ ...o, label: e.target.value })} /></Field>
        {!game && <Field label="Platform" hint="Needed only for disc images such as ISO and BIN, which many consoles share."><select value={o.platform} onChange={(e) => put({ ...o, platform: e.target.value })}><option value="">Detect automatically</option>{server.platforms.map((x) => <option key={x}>{x}</option>)}</select></Field>}
        <footer><button className="primary" disabled={run.busy}>Upload {bytes(p.size)}</button></footer>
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
      {t.state === 'done' ? <button className="ghost" onClick={() => act('remove')} aria-label="Remove from this list"><Icon n="close" /></button> : t.state !== 'finishing' && <button className="ghost" onClick={() => act('cancel')} aria-label="Cancel"><Icon n="close" /></button>}
    </div></li>;
}

export function TransfersPage() {
  const { transfers } = useApp();
  const live = transfers.filter((t) => t.state !== 'done'), done = transfers.filter((t) => t.state === 'done');
  return <div className="wrap narrow"><h1>{native ? 'Downloads and uploads' : 'Uploads'}</h1>
    {!transfers.length && <Empty title="Nothing here yet"><p>{native ? 'Downloads and uploads show their progress here. They can be paused, and carry on after a restart.' : 'Uploads from this browser show their progress here. Keep the tab open until they finish.'}</p><p><A to="/upload" className="btn primary">Upload a game</A></p></Empty>}
    {live.length > 0 && <ul className="xfers">{live.map((t) => <One key={t.id} t={t} />)}</ul>}
    {done.length > 0 && <><h2 className="sec">Finished</h2><ul className="xfers">{done.map((t) => <One key={t.id} t={t} />)}</ul></>}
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
