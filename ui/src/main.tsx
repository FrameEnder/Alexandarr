import '@fontsource-variable/space-grotesk';
import '@fontsource-variable/jetbrains-mono';
import './style.css';
import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AccountPage, AdminPage, ApiPage, ModerationPage } from './admin';
import { api, clearCache, native } from './api';
import { EditPage } from './edit';
import { A, AppCtx, Empty, Ext, Field, go, Icon, Menu, mover, useRoute } from './kit';
import { DualBottom, DualTop, listen, PadBar, screen, send } from './controller';
import './pad';
import { AppsPage, TransfersPage, UploadPage } from './move';
import { DiscoverPage, LibraryPage, ShelfView, ShelvesPage } from './library';
import { GamePage, HomePage, SearchPage, StoreBar } from './store';
import { startSaveSync } from './saves';
import { startAutoFind } from './found';
import { autoPlatformDirs, foundText } from './platformsetup';
import type { Me, Probe, Saved, ServerInfo, Transfer, UpdateInfo } from './types';

const Mark = ({ s = 34 }: { s?: number }) => <img src="./icon.svg" width={s} height={s} alt="" />;

function Gate({ title, children }: { title: string; children: React.ReactNode }) { return <main className="gate"><div className="gate-in"><Mark s={64} /><h1>{title}</h1>{children}</div></main>; }

/** First start of a server: the person who can read its log becomes the admin. */
function SetupPage({ done }: { done: () => void }) {
  const [v, set] = useState({ code: '', username: '', password: '' });
  const [err, setErr] = useState('');
  return <Gate title="Set up your archive"><form className="form" onSubmit={async (e) => { e.preventDefault(); try { await api('POST', '/setup', v); done(); } catch (x) { setErr((x as Error).message); } }}>
    <Field label="Setup code" hint="It's in the container's log, which proves this server is yours."><input required autoFocus autoComplete="off" value={v.code} onChange={(e) => set({ ...v, code: e.target.value.toUpperCase() })} /></Field>
    <Field label="Admin username"><input required autoComplete="username" value={v.username} onChange={(e) => set({ ...v, username: e.target.value })} /></Field>
    <Field label="Password" hint="At least 8 characters."><input required type="password" minLength={8} autoComplete="new-password" value={v.password} onChange={(e) => set({ ...v, password: e.target.value })} /></Field>
    {err && <p className="err" role="alert">{err}</p>}<button className="primary wide-btn">Create admin account</button></form></Gate>;
}

function LoginPage({ name, done }: { name: string; done: () => void }) {
  const [v, set] = useState({ username: '', password: '' });
  const [err, setErr] = useState('');
  return <Gate title={name}><form className="form" onSubmit={async (e) => { e.preventDefault(); try { await api('POST', '/auth/login', v); done(); } catch (x) { setErr((x as Error).message); } }}>
    <Field label="Username"><input required autoFocus autoComplete="username" value={v.username} onChange={(e) => set({ ...v, username: e.target.value })} /></Field>
    <Field label="Password"><input required type="password" autoComplete="current-password" value={v.password} onChange={(e) => set({ ...v, password: e.target.value })} /></Field>
    {err && <p className="err" role="alert">{err}</p>}<button className="primary wide-btn">Sign in</button></form></Gate>;
}

/** The apps: pick a server, check its certificate once, sign in. */
function ConnectPage({ done, note }: { done: () => void; note: string }) {
  const [list, setList] = useState<Saved[]>([]);
  const [url, setUrl] = useState('');
  const [p, setP] = useState<Probe | null>(null);
  const [ok, trust] = useState(false);
  const [how, setHow] = useState<'password' | 'key'>('password');
  const [v, set] = useState({ username: '', password: '', apiKey: '' });
  const [err, setErr] = useState(note);
  const [busy, setBusy] = useState(false);
  const load = () => native!.servers().then((s) => setList(s.list));
  useEffect(() => { void load(); }, []);
  const go_ = async (f: () => Promise<void>) => { setBusy(true); setErr(''); try { await f(); } catch (e) { setErr((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); } setBusy(false); };
  if (!p) return <Gate title="Connect to your archive">
    {list.length > 0 && <ul className="servers">{list.map((s) => <li key={s.id}><button onClick={() => go_(async () => { await native!.useServer(s.id); done(); })}><b>{s.name}</b><small>{s.username} at {s.url.replace(/^https?:\/\//, '')}</small></button><button className="ghost" aria-label={`Forget ${s.name}`} onClick={() => go_(async () => { await native!.forgetServer(s.id); await load(); })}><Icon n="close" /></button></li>)}</ul>}
    <form className="form" onSubmit={(e) => { e.preventDefault(); void go_(async () => { const r = await native!.probe(url); setP(r); trust(r.trusted); }); }}><Field label={list.length ? 'Another server' : 'Server address'} hint="For example 192.168.1.17:7667"><input required autoFocus={!list.length} inputMode="url" autoCapitalize="none" autoCorrect="off" value={url} onChange={(e) => setUrl(e.target.value)} /></Field>{err && <p className="err" role="alert">{err}</p>}<button className="primary wide-btn" disabled={busy}>Continue</button></form></Gate>;
  if (p.setup_required) return <Gate title={p.name}><p>This server has no admin yet. Open {p.url} in a browser to set it up, then come back.</p><button onClick={() => setP(null)}>Back</button></Gate>;
  if (!ok) return <Gate title="Is this your server?"><p>{p.url.startsWith('http:') ? 'This server has no encryption of its own. Anyone on the network could read what you send, including your password. Carry on only over a private link such as Tailscale.' : 'The server made its own certificate, which is normal at home. Compare this fingerprint with the one in the server\'s log or on its Admin page. The app then refuses any other.'}</p>{p.fingerprint && <code className="finger">{p.fingerprint}</code>}<div className="btns"><button onClick={() => setP(null)}>Back</button><button className="primary" onClick={() => trust(true)}>{p.fingerprint ? 'It matches' : 'Carry on'}</button></div></Gate>;
  return <Gate title={p.name}><form className="form" onSubmit={(e) => { e.preventDefault(); void go_(async () => { await native!.connect({ url: p.url, fingerprint: p.trusted ? '' : p.fingerprint, ...(how === 'key' ? { apiKey: v.apiKey.trim() } : { username: v.username, password: v.password }) }); done(); }); }}>
    <div className="tabs">{(['password', 'key'] as const).map((k) => <button type="button" key={k} aria-selected={k === how} onClick={() => setHow(k)}>{k === 'key' ? 'API key' : 'Password'}</button>)}</div>
    {how === 'key' ? <Field label="API key" hint="Make one on your account page, or ask an admin."><input required type="password" autoComplete="off" value={v.apiKey} onChange={(e) => set({ ...v, apiKey: e.target.value })} /></Field> : <><Field label="Username"><input required autoCapitalize="none" autoComplete="username" value={v.username} onChange={(e) => set({ ...v, username: e.target.value })} /></Field><Field label="Password" hint="Used once to get an API key for this device. It isn't saved."><input required type="password" autoComplete="current-password" value={v.password} onChange={(e) => set({ ...v, password: e.target.value })} /></Field></>}
    {err && <p className="err" role="alert">{err}</p>}<div className="btns"><button type="button" onClick={() => setP(null)}>Back</button><button className="primary" disabled={busy}>Sign in</button></div></form></Gate>;
}

function Shell({ me, server, signOut }: { me: Me; server: ServerInfo; signOut: () => void }) {
  const { path } = useRoute();
  const [transfers, setT] = useState<Transfer[]>([]);
  const [toasts, setToasts] = useState<{ id: number; m: string; bad?: boolean }[]>([]);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const toast = useCallback((m: string, bad?: boolean) => { const id = Date.now() + Math.random(); setToasts((t) => [...t.slice(-2), { id, m: m.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), bad }]); setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), bad ? 8000 : 4000); }, []);
  useEffect(() => { void mover.transfers().then(setT); return mover.onTransfers(setT); }, []);
  useEffect(() => { startSaveSync(); startAutoFind(); void autoPlatformDirs(server.platforms).then((r) => { if (r?.added.length) toast(foundText(r.added)); }).catch(() => {}); }, []);
  useEffect(() => { scrollTo(0, 0); document.title = server.name; }, [path, server.name]);
  useEffect(() => { if (native) void native.settings().then((s) => (s.autoCheck ? native!.checkUpdate() : null)).then((u) => { if (u?.available) setUpdate(u); }).catch(() => {}); }, []);
  if (screen !== 'single') return <AppCtx.Provider value={{ me, server, transfers, toast, signOut }}>{screen === 'top' ? <DualTop /> : <DualBottom />}<div className="toasts" role="status">{toasts.map((t) => <p key={t.id} className={t.bad ? 'bad' : ''}>{t.m}</p>)}</div></AppCtx.Provider>;
  const live = transfers.filter((t) => ['queued', 'scanning', 'running', 'finishing'].includes(t.state));
  const part = live.length ? live.reduce((a, t) => a + t.done, 0) / Math.max(1, live.reduce((a, t) => a + t.size, 0)) : 0;
  const seg = path.split('/').filter(Boolean);
  const store = ['', 'search', 'game', 'shelves', 'discover'].includes(seg[0] ?? '');
  const tab = (to: string, n: string, on: boolean, icon: Parameters<typeof Icon>[0]['n'], badge?: number) => <A to={to} aria-current={on ? 'page' : undefined}><Icon n={icon} /><span>{n}</span>{!!badge && <em>{badge}</em>}</A>;
  let page = <Empty title="There's no page here"><p><A to="/">Go to the store</A></p></Empty>;
  if (!seg.length) page = <HomePage />;
  else if (seg[0] === 'search') page = <SearchPage />;
  else if (seg[0] === 'library' || seg[0] === 'shelf') page = <LibraryPage seg={seg[0] === 'library' ? seg.slice(1) : []} />;
  else if (seg[0] === 'shelves' && seg[1]) page = <ShelfView key={seg[1]} id={seg[1]} />;
  else if (seg[0] === 'shelves') page = <ShelvesPage />;
  else if (seg[0] === 'discover') page = <DiscoverPage />;
  else if (seg[0] === 'game' && seg[2] === 'edit') page = <EditPage key={seg[1]} id={seg[1]} />;
  else if (seg[0] === 'game' && seg[1]) page = <GamePage key={seg[1]} id={seg[1]} />;
  else if (seg[0] === 'upload') page = <UploadPage key={location.hash} />;
  else if (seg[0] === 'transfers') page = <TransfersPage />;
  else if (seg[0] === 'apps') page = <AppsPage />;
  else if (seg[0] === 'account') page = <AccountPage />;
  else if (seg[0] === 'api') page = <ApiPage />;
  else if (seg[0] === 'moderation' && me.role !== 'user') page = <ModerationPage />;
  else if (seg[0] === 'admin' && me.role === 'admin') page = <AdminPage />;
  return <AppCtx.Provider value={{ me, server, transfers, toast, signOut }}>
    <header className="head"><div className="wrap"><A to="/" className="brand"><Mark /><b>{server.name}</b></A>
      <nav aria-label="Main">{tab('/', 'Store', store, 'store')}{tab('/library', 'Library', seg[0] === 'library' || seg[0] === 'shelf', 'book')}{tab('/upload', 'Upload', seg[0] === 'upload', 'up')}{tab('/transfers', 'Transfers', seg[0] === 'transfers', 'down', live.length)}{me.role !== 'user' && tab('/moderation', 'Flags', seg[0] === 'moderation', 'flag')}{me.role === 'admin' && tab('/admin', 'Admin', seg[0] === 'admin', 'shield')}</nav>
      <Menu label={<><Icon n="user" /><span>{me.username}</span></>} className="right who"><A to="/account">Account{native && ' and settings'}</A>{!native && <A to="/apps">Get the apps</A>}<A to="/api">API reference</A>{native && <button onClick={() => void native!.useServer(null).then(() => location.reload())}>Switch server</button>}<button onClick={signOut}>{native ? 'Disconnect this device' : 'Sign out'}</button></Menu></div>
      {live.length > 0 && <div className="headprog" style={{ width: `${part * 100}%` }} />}</header>
    {update && <p className="note top-note"><span>Version {update.latest} of the app is ready.</span> <A to="/account">Update</A> <button className="link" onClick={() => setUpdate(null)}>Later</button></p>}
    {store && <StoreBar />}
    <main className={store ? 'store' : seg[0] === 'library' || seg[0] === 'shelf' ? 'library-main' : ''}>{page}</main>
    <footer className="end wrap"><span>{server.name}, running Alexandarr {server.version}</span><span><A to="/api">API</A> <Ext href={server.client_repo}>Source and releases</Ext></span></footer>
    <div className="toasts" role="status">{toasts.map((t) => <p key={t.id} className={t.bad ? 'bad' : ''}>{t.m}</p>)}</div>
    <PadBar />
  </AppCtx.Provider>;
}

function Root() {
  const [s, set] = useState<{ server?: ServerInfo; me?: Me; need: 'load' | 'connect' | 'setup' | 'login' | 'app' | 'down'; note: string }>({ need: 'load', note: '' });
  const start = useCallback(async () => {
    clearCache();
    try {
      if (native && !(await native.servers()).current) return set({ need: 'connect', note: '' });
      const server = await api<ServerInfo>('GET', '/server');
      if (server.setup_required && !native) return set({ server, need: 'setup', note: '' });
      try { set({ server, me: await api<Me>('GET', '/me'), need: 'app', note: '' }); } catch (e: any) { if (e.status === 0 || e.status >= 500) throw e; set({ server, need: native ? 'connect' : 'login', note: e.status === 403 || native ? e.message : '' }); }
    } catch (e) { set({ need: 'down', note: (e as Error).message }); }
  }, []);
  // The lower screen waits for the upper one to sign in.
  useEffect(() => listen((m) => { if (m.t === 'reload' && screen === 'bottom') void start(); }), [start]);
  useEffect(() => { if (screen === 'top' && s.need === 'app') send({ t: 'reload' }); }, [s.need]);
  useEffect(() => { void start(); const out = () => set((x) => (x.need === 'app' ? { ...x, need: native ? 'connect' : 'login', me: undefined, note: 'You were signed out.' } : x)); addEventListener('signed-out', out); return () => removeEventListener('signed-out', out); }, [start]);
  const signOut = async () => { await api('POST', '/auth/logout').catch(() => {}); if (native) { const c = (await native.servers()).current; if (c) await native.forgetServer(c); } go('/', true); await start(); };
  if (s.need === 'load') return <div className="loading" />;
  if (screen === 'bottom' && s.need !== 'app') return <Gate title="Alexandarr"><p>Sign in on the upper screen.</p></Gate>;
  if (s.need === 'down') return <Gate title="Can't reach the server"><p>{s.note}</p><div className="btns"><button className="primary" onClick={() => { set({ need: 'load', note: '' }); void start(); }}>Try again</button>{native && <button onClick={() => void native!.useServer(null).then(start)}>Choose another server</button>}</div></Gate>;
  if (s.need === 'connect') return <ConnectPage done={start} note={s.note} />;
  if (s.need === 'setup') return <SetupPage done={start} />;
  if (s.need === 'login') return <LoginPage name={s.server!.name} done={start} />;
  return <Shell me={s.me!} server={s.server!} signOut={signOut} />;
}
createRoot(document.getElementById('root')!).render(<Root />);
