import { useEffect, useState } from 'react';
import type { Check } from './types';
import { ago, api, bytes, count, img, native, useGet } from './api';
import { A, Confirm, Copy, Dialog, Empty, Field, Loading, Menu, useAction, useApp, useRoute } from './kit';
import { reasonName } from './store';
import { CheckBadge } from './retro';
import { ControllerSettings } from './controller';
import { CloudSaves } from './cloud';
import { FindInstalled } from './found';
import { DumpsAdmin, FolderSettings, RaAccount } from './retro';
import type { ClientSettings, Role, UpdateInfo } from './types';

// ---- Moderation ----
interface Flag { id: number; game_id: number | null; game_title: string; reason: string; note: string; status: string; resolution: string | null; resolution_note: string | null; created_at: number; resolved_at: number | null; reporter: string | null; uploader: string | null; resolver: string | null; game_status: string | null; cover: string | null }
const DID: Record<string, string> = { dismiss: 'Dismissed', hide: 'Listing hidden', delete: 'Game deleted' };

function ResolveDialog({ f, onClose }: { f: Flag; onClose: () => void }) {
  const [action, set] = useState('dismiss');
  const [note, setNote] = useState('');
  const [sus, setSus] = useState(false);
  const run = useAction();
  const opt = (v: string, n: string, d: string) => <label className="radio"><input type="radio" name="a" checked={action === v} onChange={() => set(v)} /><span><b>{n}</b><small>{d}</small></span></label>;
  return <Dialog title={`Act on ${f.game_title}`} onClose={onClose}><div className="stack">{opt('dismiss', 'Dismiss the flag', 'The listing stays as it is.')}{opt('hide', 'Hide the listing', 'Only admins can see or download it. You can undo this.')}{opt('delete', 'Delete the game', 'Removes the listing and its files for good.')}
    {f.uploader && <label className="check"><input type="checkbox" checked={sus} onChange={(e) => setSus(e.target.checked)} />Also suspend {f.uploader}</label>}<Field label="Note for the record"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field></div>
    <footer><button onClick={onClose}>Cancel</button><button className={action === 'delete' ? 'danger' : 'primary'} disabled={run.busy} onClick={() => run.do(async () => { await api('POST', `/flags/${f.id}/resolve`, { action, note, suspend_uploader: sus }); onClose(); }, DID[action])}>{action === 'dismiss' ? 'Dismiss flag' : action === 'hide' ? 'Hide listing' : 'Delete game'}</button></footer></Dialog>;
}

export function ModerationPage() {
  const { me } = useApp();
  const { data, error, reload } = useGet<Flag[]>('/flags');
  const [f, set] = useState<Flag | null>(null);
  if (!data) return <Loading error={error} />;
  const open = data.filter((x) => x.status === 'open'), old = data.filter((x) => x.status !== 'open');
  return <div className="wrap narrow"><h1>Flagged uploads</h1>
    {!open.length && <Empty title="No open flags"><p>{me.role === 'admin' ? 'Moderators flag uploads from a listing. Those flags land here.' : 'Use Flag on a listing to bring an upload to the admins.'}</p></Empty>}
    <ul className="flags">{open.map((x) => <li key={x.id}>{x.cover ? <img src={img(x.cover, 80)} alt="" /> : <span className="blank" />}<div><b>{x.game_id ? <A to={`/game/${x.game_id}`}>{x.game_title}</A> : x.game_title}</b><p>{reasonName(x.reason)}{x.note && `: ${x.note}`}</p><small>Flagged by {x.reporter ?? 'a deleted account'}, {ago(x.created_at).toLowerCase()}. Uploaded by {x.uploader ?? 'a deleted account'}.{x.game_status === 'hidden' && ' Already hidden.'}</small></div>{me.role === 'admin' && <button className="primary" onClick={() => set(x)}>Take action</button>}</li>)}</ul>
    {old.length > 0 && <><h2 className="sec">Settled</h2><div className="table stack"><table><tbody>{old.map((x) => <tr key={x.id}><td><b>{x.game_title}</b><small>{reasonName(x.reason)}</small></td><td>{DID[x.resolution ?? ''] ?? x.resolution}<small>{x.resolution_note}</small></td><td>{x.resolver}</td><td>{ago(x.resolved_at)}</td></tr>)}</tbody></table></div></>}
    {f && <ResolveDialog f={f} onClose={() => { set(null); void reload(); }} />}</div>;
}

// ---- Administration ----
interface U { id: number; username: string; role: Role; disabled: boolean; created_at: number; last_seen_at: number | null; keys: number; uploads: number; uploaded_bytes: number }
const ROLE: [Role, string][] = [['user', 'User'], ['mod', 'Moderator'], ['admin', 'Admin']];

function NewUser({ onClose }: { onClose: () => void }) {
  const [v, set] = useState({ username: '', password: '', role: 'user' });
  const [key, setKey] = useState('');
  const run = useAction();
  if (key) return <Dialog title={`${v.username} can sign in`} onClose={onClose}><div className="stack"><p>They can use their username and password, or this API key. The key is shown only now.</p><Copy text={key} /></div><footer><button className="primary" onClick={onClose}>Done</button></footer></Dialog>;
  return <Dialog title="Add an account" onClose={onClose}><form onSubmit={(e) => { e.preventDefault(); void run.do(async () => setKey((await api('POST', '/admin/users', v)).api_key)); }}><div className="stack"><Field label="Username"><input required autoFocus autoComplete="off" value={v.username} onChange={(e) => set({ ...v, username: e.target.value })} /></Field><Field label="Password" hint="At least 8 characters. They can change it later."><input required type="password" autoComplete="new-password" minLength={8} value={v.password} onChange={(e) => set({ ...v, password: e.target.value })} /></Field><Field label="Role"><select value={v.role} onChange={(e) => set({ ...v, role: e.target.value })}>{ROLE.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></Field><p className="soft">Users upload, download and edit listings. Moderators can also flag uploads. Admins control everything.</p></div><footer><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={run.busy}>Add account</button></footer></form></Dialog>;
}

function Users() {
  const { me } = useApp();
  const { data, error, reload } = useGet<U[]>('/admin/users');
  const [dlg, open] = useState<{ k: 'new' | 'pw' | 'del'; u?: U } | null>(null);
  const [pw, setPw] = useState('');
  const run = useAction();
  if (!data) return <Loading error={error} />;
  const edit = (u: U, b: object, done: string) => run.do(async () => { try { await api('PATCH', `/admin/users/${u.id}`, b); } finally { await reload(); } }, done);
  return <><div className="bar"><span>{count(data.length, 'account')}</span><button className="primary" onClick={() => open({ k: 'new' })}>Add an account</button></div>
    <div className="table"><table><thead><tr><th>Name</th><th>Role</th><th>Last seen</th><th>Uploads</th><th /></tr></thead><tbody>{data.map((u) => <tr key={u.id} className={u.disabled ? 'off' : ''}><td><b>{u.username}</b>{u.disabled && <small>Suspended</small>}</td><td><select aria-label={`Role of ${u.username}`} value={u.role} onChange={(e) => edit(u, { role: e.target.value }, 'Role changed')}>{ROLE.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></td><td>{ago(u.last_seen_at)}</td><td>{u.uploads}<small>{bytes(u.uploaded_bytes)}</small></td><td className="act"><Menu label="Manage" className="right"><button onClick={() => { setPw(''); open({ k: 'pw', u }); }}>Set a new password</button><button onClick={() => run.do(async () => { await api('DELETE', `/admin/users/${u.id}/keys`); await reload(); }, 'Keys and sessions revoked')}>Revoke keys and sessions</button>{u.id !== me.id && <><button onClick={() => edit(u, { disabled: !u.disabled }, u.disabled ? 'Account restored' : 'Account suspended')}>{u.disabled ? 'Restore account' : 'Suspend account'}</button><button onClick={() => open({ k: 'del', u })}>Delete account</button></>}</Menu></td></tr>)}</tbody></table></div>
    {dlg?.k === 'new' && <NewUser onClose={() => { open(null); void reload(); }} />}
    {dlg?.k === 'pw' && <Confirm title={`New password for ${dlg.u!.username}`} yes="Set password" onClose={() => open(null)} onYes={() => api('PATCH', `/admin/users/${dlg.u!.id}`, { password: pw })}><Field label="Password"><input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field></Confirm>}
    {dlg?.k === 'del' && <Confirm title={`Delete ${dlg.u!.username}?`} yes="Delete account" danger onClose={() => open(null)} onYes={async () => { await api('DELETE', `/admin/users/${dlg.u!.id}`); await reload(); }}><p>Their games stay in the archive. Unfinished uploads are removed.</p></Confirm>}</>;
}

interface S { server_name: string; edit_policy: string; client_repo: string; [k: string]: string | boolean }
function Settings() {
  const { data: s, error, set } = useGet<S>('/admin/settings');
  const [d, put] = useState<Record<string, string>>({});
  const run = useAction();
  const { toast } = useApp();
  if (!s) return <Loading error={error} />;
  const val = (k: string) => d[k] ?? (s[k] as string);
  const key = (k: string, label: string) => <Field label={label}><input type="password" autoComplete="off" value={d[k] ?? ''} placeholder={s[`${k}_set`] ? 'Saved. Type to replace it.' : 'Not set'} onChange={(e) => put({ ...d, [k]: e.target.value })} /></Field>;
  const test = (p: string) => <button type="button" disabled={run.busy} onClick={() => run.do(async () => { const r = await api('POST', `/admin/providers/${p}/test`); toast(r.message, !r.ok); })}>Test</button>;
  const clear = (...k: string[]) => k.some((x) => s[`${x}_set`]) && <button type="button" onClick={() => run.do(async () => set(await api('PATCH', '/admin/settings', Object.fromEntries(k.map((x) => [x, ''])))), 'Key removed')}>Remove</button>;
  return <form className="form" onSubmit={(e) => { e.preventDefault(); void run.do(async () => { set(await api('PATCH', '/admin/settings', d)); put({}); }, 'Settings saved'); }}>
    <Field label="Server name"><input value={val('server_name')} onChange={(e) => put({ ...d, server_name: e.target.value })} /></Field>
    <Field label="Who can edit listings"><select value={val('edit_policy')} onChange={(e) => put({ ...d, edit_policy: e.target.value })}><option value="everyone">Everyone with an account</option><option value="uploader">The uploader and admins</option></select></Field>
    <Field label="App releases" hint="The repository that the Get the apps page points to."><input value={val('client_repo')} onChange={(e) => put({ ...d, client_repo: e.target.value })} /></Field>
    <h2 className="sec">Game databases</h2><p className="soft">Steam, GOG, Hasheous, libretro and Wikipedia work without a key. The free keys below add full details for console games and much more artwork.</p>
    <div className="panel stack"><h3>IGDB</h3><p className="soft">Best for ROMs. Make an application at dev.twitch.tv and copy its client ID and secret.</p><div className="two">{key('igdb_client_id', 'Client ID')}{key('igdb_client_secret', 'Client secret')}</div><div className="btns">{test('igdb')}{clear('igdb_client_id', 'igdb_client_secret')}</div></div>
    <div className="panel stack"><h3>SteamGridDB</h3><p className="soft">Alternative covers, backgrounds and logos. The key is under Preferences, API at steamgriddb.com.</p>{key('steamgriddb_key', 'API key')}<div className="btns">{test('steamgriddb')}{clear('steamgriddb_key')}</div></div>
    <div className="panel stack"><h3>RetroAchievements</h3><p className="soft">Achievement lists for cartridge and disc games, and each person’s progress once they add their RetroAchievements name. The web API key is on your RetroAchievements settings page.</p>{key('ra_key', 'Web API key')}<div className="btns">{clear('ra_key')}</div></div>
    <div className="panel stack"><h3>RAWG</h3><p className="soft">A second opinion on every platform. Get a key at rawg.io/apidocs.</p>{key('rawg_key', 'API key')}<div className="btns">{test('rawg')}{clear('rawg_key')}</div></div>
    <div className="btns"><span className="soft">Check the sources without keys:</span><span>Steam</span>{test('steam')}<span>GOG</span>{test('gog')}</div>
    <footer className="sticky"><button type="button" disabled={!Object.keys(d).length} onClick={() => put({})}>Undo changes</button><button className="primary" disabled={!Object.keys(d).length || run.busy}>Save settings</button></footer></form>;
}

interface DupCopy { version_id: number; game_id: number; title: string; platform: string; label: string; size: number; created_at: number; game_versions: number; uploader: string; name: string; check?: Check; differs?: number; pieces?: number }
interface DupGroup { key: string; copies: DupCopy[] }

/** One group of same-named copies whose contents differ: the admin picks the one to keep. */
function Similar({ g, clean, busy }: { g: DupGroup; clean: (key: string, keep: number) => void; busy: boolean }) {
  // A verified dump is the obvious keeper; otherwise the oldest, which has its artwork and history.
  const verified = g.copies.filter((c) => c.check?.state === 'verified');
  const [keep, setKeep] = useState((verified.length === 1 ? verified[0] : g.copies[0]).version_id);
  const piece = (n: number) => bytes(Math.min(n * 8 * 1024 * 1024, g.copies[0].size));
  return <li className="similar">
    <div><A to={`/game/${g.copies[0].game_id}`}><b>{g.copies[0].title}</b></A><small>{g.copies[0].platform}. Same file names and sizes, different contents.</small></div>
    <div className="choose" role="radiogroup" aria-label={`Which copy of ${g.copies[0].title} to keep`}>{g.copies.map((c, i) => <label key={c.version_id} className="check">
      <input type="radio" name={g.key} checked={keep === c.version_id} onChange={() => setKeep(c.version_id)} />
      <span><span><b>Added {ago(c.created_at).toLowerCase()}</b>{c.title !== g.copies[0].title && ` as ${c.title}`}{c.uploader && ` by ${c.uploader}`}</span>
        <small>{i === 0 ? 'The first copy' : c.differs === c.pieces ? 'Different from the first all the way through: likely another dump or a damaged copy' : `${c.differs} of ${c.pieces} pieces differ from the first (about ${piece(c.differs ?? 0)})`}</small>
        <CheckBadge c={c.check} /></span></label>)}</div>
    <button disabled={busy} onClick={() => clean(g.key, keep)}>Keep the chosen one, remove {g.copies.length === 2 ? 'the other' : 'the others'}</button>
  </li>;
}

/** Games uploaded more than once: identical copies, and same-named ones whose contents differ. */
function Duplicates({ changed }: { changed: () => void }) {
  const { data, reload } = useGet<{ groups: DupGroup[]; similar: DupGroup[] }>('/admin/duplicates');
  const [all, setAll] = useState(false);
  const run = useAction();
  if (!data?.groups.length && !data?.similar.length) return null;
  const extra = data.groups.reduce((n, g) => n + g.copies.length - 1, 0);
  const clean = (key?: string, keep?: number) => run.do(async () => { await api('POST', '/admin/duplicates/clean', key ? { key, keep } : {}); await reload(); changed(); }, keep ? 'Kept the one you chose and removed the rest' : key ? 'Removed the extra copy' : 'Removed every extra copy');
  return <div className="panel stack dupes">
    {extra > 0 && <><div><b>{count(extra, 'game')} {extra === 1 ? 'is' : 'are'} in the archive twice</b>
      <p className="soft">These hold exactly the same files as a game added earlier, usually because an upload was sent again after its answer got lost. The earliest copy, with its artwork and history, stays. Favorites, played marks, collections, shelves and cloud saves on a copy move to the one that stays.</p></div>
    <ul>{(all ? data.groups : data.groups.slice(0, 6)).map((g) => <li key={g.key}>
      <div><A to={`/game/${g.copies[0].game_id}`}><b>{g.copies[0].title}</b></A><small>{g.copies[0].platform}, {bytes(g.copies[0].size)}. Kept: added {ago(g.copies[0].created_at).toLowerCase()}. {g.copies.length - 1 === 1 ? 'Copy' : 'Copies'}: added {g.copies.slice(1).map((c) => `${ago(c.created_at).toLowerCase()}${c.title !== g.copies[0].title ? ` as ${c.title}` : ''}`).join(', ')}.</small></div>
      <button disabled={run.busy} onClick={() => clean(g.key)}>Remove {g.copies.length === 2 ? 'the copy' : 'the copies'}</button></li>)}</ul>
    <div className="btns">{data.groups.length > 6 && <button className="link" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${data.groups.length}`}</button>}<button className="primary" disabled={run.busy} onClick={() => clean()}>Remove all {extra} copies</button></div></>}
    {data.similar.length > 0 && <><div><b>{count(data.similar.length, 'game')} {data.similar.length === 1 ? 'looks' : 'look'} uploaded twice, but the files differ</b>
      <p className="soft">Same file names and sizes, different contents: usually two different dumps of the same game, or a copy that got damaged on its way. They aren't removed along with exact copies. Choose the one to keep; a verified dump is picked for you when there is one.</p></div>
    <ul>{data.similar.map((g) => <Similar key={g.key} g={g} clean={clean} busy={run.busy} />)}</ul></>}
  </div>;
}

function Overview() {
  const { data: s, error, reload } = useGet<Record<string, any>>('/admin/stats');
  if (!s) return <Loading error={error} />;
  const used = s.disk_total - s.disk_free;
  return <div className="stack">
    <Duplicates changed={() => void reload()} />
    <dl className="facts"><div><dt>Games</dt><dd>{s.games}</dd></div><div><dt>Archive size</dt><dd>{bytes(s.bytes)}</dd></div><div><dt>Downloads</dt><dd>{s.downloads}</dd></div><div><dt>Accounts</dt><dd>{s.users}</dd></div>{s.reused > 0 && <div><dt>Shared between versions</dt><dd>{bytes(s.reused)}</dd></div>}{s.saves > 0 && <div><dt>Cloud saves</dt><dd>{bytes(s.saves)}</dd></div>}</dl>
    {s.disk_total > 0 && <div className="panel"><div className="xt"><b>Disk</b><span>{bytes(s.disk_free)} free of {bytes(s.disk_total)}</span></div><div className="prog"><i style={{ width: `${(used / s.disk_total) * 100}%` }} /></div></div>}
    <ul className="todo">{s.open_flags > 0 && <li><A to="/moderation">{count(s.open_flags, 'open flag')} to review</A></li>}{s.needs_match > 0 && <li><A to="/search?meta=review,unmatched,error">{count(s.needs_match, 'game needs', 'games need')} a match</A></li>}{s.hidden > 0 && <li><A to="/search?status=hidden">{count(s.hidden, 'hidden game')}</A></li>}{s.uploads_in_progress > 0 && <li>{count(s.uploads_in_progress, 'unfinished upload')}</li>}</ul>
    {s.tls ? <div className="panel stack"><h3>Certificate fingerprint</h3><p className="soft">The apps show this when they first connect. If it matches, they are talking to this server and nothing in between.</p><Copy text={s.fingerprint} /></div> : <p className="note warn">This server runs without its own encryption. That is safe only behind a reverse proxy that adds HTTPS.</p>}
    <p className="soft">Alexandarr {s.version}</p></div>;
}

function Activity() {
  const { data, error } = useGet<{ by: string; action: string; detail: string; at: number }[]>('/admin/audit');
  if (!data) return <Loading error={error} />;
  return <div className="table stack"><table><tbody>{data.map((a, i) => <tr key={i}><td>{ago(a.at)}</td><td><b>{a.by}</b></td><td>{a.action.replace(/_/g, ' ')}</td><td>{a.detail}</td></tr>)}</tbody></table></div>;
}

/** Admin pages. The lower screen's settings pass its own tab, so moving between them doesn't leave that screen. */
export function AdminPage({ at, go }: { at?: string; go?: (t: string) => void }) {
  const { q } = useRoute();
  const tab = at ?? q.get('tab') ?? 'overview';
  const tabs: [string, string][] = [['overview', 'Overview'], ['accounts', 'Accounts'], ['settings', 'Settings'], ['dumps', 'Verified dumps'], ['activity', 'Activity']];
  return <div className="wrap narrow"><h1>Admin</h1><div className="tabs main">{tabs.map(([k, n]) => go ? <button key={k} aria-selected={k === tab} onClick={() => go(k)}>{n}</button> : <A key={k} aria-selected={k === tab} to={`/admin?tab=${k}`}>{n}</A>)}</div>{tab === 'overview' && <Overview />}{tab === 'accounts' && <Users />}{tab === 'settings' && <Settings />}{tab === 'dumps' && <DumpsAdmin />}{tab === 'activity' && <Activity />}</div>;
}

// ---- Your account, and this device ----
interface Key { id: number; name: string; prefix: string; created_at: number; last_used_at: number | null; current: boolean }

export function Device() {
  const { toast } = useApp();
  const [s, set] = useState<ClientSettings | null>(null);
  const [u, setU] = useState<UpdateInfo | null>(null);
  const [repo, setRepo] = useState('');
  const [prog, setProg] = useState<number | null>(null);
  const run = useAction();
  useEffect(() => { native!.settings().then((x) => { set(x); setRepo(x.updateRepo); }); return native!.onUpdateProgress(setProg); }, []);
  if (!s) return null;
  const save = (p: Partial<ClientSettings>, done: string) => run.do(async () => { const n = await native!.setSettings(p); set(n); setRepo(n.updateRepo); setU(null); }, done);
  const std = 'https://github.com/FrameEnder/Alexandarr';
  return <><h2 className="sec">This device</h2><div className="panel stack">
    <div className="field"><span>Download folder</span><div className="picked"><code>{s.downloadDir || 'Not chosen yet'}</code><button onClick={() => run.do(async () => set(await native!.pickDownloadDir()))}>Change</button></div></div>
    <FolderSettings s={s} set={set} />
    {native?.scanFiles && <FindInstalled s={s} set={set} />}
    <Field label="Connections per transfer" hint="More can be faster on quick networks. 6 suits most."><input type="number" min={1} max={16} value={s.connections} onChange={(e) => { const n = Math.max(1, Math.min(16, +e.target.value || 1)); set({ ...s, connections: n }); void native!.setSettings({ connections: n }); }} /></Field></div>
    <h2 className="sec">Updates</h2><div className="panel stack">
      <form className="field" onSubmit={(e) => { e.preventDefault(); void save({ updateRepo: repo }, 'Update source saved'); }}><span>Update from this repository</span><div className="inline"><input value={repo} onChange={(e) => setRepo(e.target.value)} aria-label="Update repository" /><button disabled={repo === s.updateRepo || run.busy}>Save</button>{s.updateRepo !== std && <button type="button" onClick={() => save({ updateRepo: std }, 'Back to the standard repository')}>Reset</button>}</div><small>Any GitHub, Gitea or Forgejo repository that publishes releases of this app. Updates run with your permissions, so use only one you trust.</small></form>
      <label className="check"><input type="checkbox" checked={s.autoCheck} onChange={(e) => save({ autoCheck: e.target.checked }, 'Saved')} />Check for updates when the app starts</label>
      <div className="btns"><button disabled={run.busy} onClick={() => run.do(async () => { const r = await native!.checkUpdate(); setU(r); if (!r.available) toast('This is the latest version'); })}>Check now</button><span className="soft">Version {native!.version}</span></div>
      {u?.available && <div className="stack"><p><b>Version {u.latest} is ready.</b></p>{prog != null ? <div className="prog"><i style={{ width: `${prog * 100}%` }} /></div> : <div className="btns"><button className="primary" onClick={() => run.do(async () => { setProg(0); try { await native!.installUpdate(); } finally { setProg(null); } })}>Download and install</button></div>}</div>}
    </div></>;
}

/** Your account. part 'account' leaves out this device and cloud saves, which the lower screen shows apart. */
export function AccountPage({ part }: { part?: 'account' }) {
  const { me, signOut } = useApp();
  const { data: keys, error, reload } = useGet<Key[]>('/me/keys');
  const [name, set] = useState('');
  const [made, setMade] = useState<{ name: string; api_key: string } | null>(null);
  const [gone, setGone] = useState<Key | null>(null);
  const [pw, setPw] = useState({ current_password: '', new_password: '' });
  const run = useAction();
  return <div className="wrap narrow"><h1>{me.username}</h1><p className="soft">{ROLE.find((r) => r[0] === me.role)![1]} since {new Date(me.created_at * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'long' })}</p>
    <RaAccount />
    {native && !part && <Device />}
    {!part && <CloudSaves />}
    <ControllerSettings />
    <h2 className="sec">API keys</h2><p className="soft">A key signs an app or script in as you. Make one per device, so you can revoke one without the others.</p>
    <form className="inline" onSubmit={(e) => { e.preventDefault(); void run.do(async () => { setMade(await api('POST', '/me/keys', { name })); set(''); await reload(); }); }}><input required placeholder="Name, such as Living room PC" aria-label="Key name" value={name} onChange={(e) => set(e.target.value)} /><button className="primary" disabled={run.busy}>Create key</button></form>
    {!keys ? <Loading error={error} /> : keys.length > 0 && <div className="table stack"><table><tbody>{keys.map((k) => <tr key={k.id}><td><b>{k.name}</b><small><code>{k.prefix}…</code></small></td><td>{k.current ? 'This device' : `Used ${ago(k.last_used_at).toLowerCase()}`}</td><td className="act"><button onClick={() => setGone(k)}>Revoke</button></td></tr>)}</tbody></table></div>}
    <h2 className="sec">Password</h2><form className="form" onSubmit={(e) => { e.preventDefault(); void run.do(async () => { await api('POST', '/me/password', pw); setPw({ current_password: '', new_password: '' }); }, 'Password changed'); }}><div className="two"><Field label="Current password"><input required type="password" autoComplete="current-password" value={pw.current_password} onChange={(e) => setPw({ ...pw, current_password: e.target.value })} /></Field><Field label="New password"><input required type="password" minLength={8} autoComplete="new-password" value={pw.new_password} onChange={(e) => setPw({ ...pw, new_password: e.target.value })} /></Field></div><footer><button disabled={run.busy}>Change password</button></footer></form>
    <p><button onClick={signOut}>{native ? 'Disconnect this device' : 'Sign out'}</button></p>
    {made && <Dialog title={`Key for ${made.name}`} onClose={() => setMade(null)}><div className="stack"><p>Copy it now. It isn't shown again.</p><Copy text={made.api_key} /></div><footer><button className="primary" onClick={() => setMade(null)}>Done</button></footer></Dialog>}
    {gone && <Confirm title={`Revoke ${gone.name}?`} yes="Revoke key" danger onClose={() => setGone(null)} onYes={async () => { await api('DELETE', `/me/keys/${gone.id}`); await reload(); }}><p>{gone.current ? 'This device will be signed out.' : 'Anything using this key stops working at once.'}</p></Confirm>}</div>;
}

// ---- API reference ----
interface Op { summary: string; description: string; tags: string[]; 'x-access': string; requestBody?: any; responses: any }
export function ApiPage() {
  const { data, error } = useGet<any>('/openapi.json');
  const [q, set] = useState('');
  if (!data) return <Loading error={error} />;
  const ops = Object.entries<any>(data.paths).flatMap(([p, m]) => Object.entries<Op>(m).map(([k, o]) => ({ p, m: k.toUpperCase(), o }))).filter((x) => `${x.p} ${x.o.summary}`.toLowerCase().includes(q.toLowerCase()));
  const groups = [...new Set(ops.map((o) => o.o.tags[0]))];
  const ex = (c: any) => { const j = c?.['application/json']; return j ? (j.example == null ? null : <pre>{JSON.stringify(j.example, null, 2)}</pre>) : c?.['application/octet-stream'] ? <p className="soft">Binary: {c['application/octet-stream'].schema.description}</p> : null; };
  return <div className="wrap narrow apidoc"><h1>API reference</h1><p>{data.info.description}</p><div className="inline"><input type="search" placeholder="Find an endpoint" aria-label="Find an endpoint" value={q} onChange={(e) => set(e.target.value)} />{!native && <a className="btn" href="/api/v1/openapi.json" download="alexandarr-openapi.json">Download OpenAPI file</a>}</div>
    {groups.map((g) => <section key={g}><h2 className="sec">{g}</h2>{ops.filter((o) => o.o.tags[0] === g).map(({ p, m, o }) => <details key={m + p}><summary><code className={`m ${m}`}>{m}</code><code>{p.replace('/api/v1', '')}</code><span>{o.summary}</span></summary><div>{o.description && <p>{o.description}</p>}<p className="soft">Access: {o['x-access']}</p>{o.requestBody && <><h4>Send</h4>{ex(o.requestBody.content)}</>}<h4>Get back</h4>{ex(o.responses['200'].content)}</div></details>)}</section>)}</div>;
}
