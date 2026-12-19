import { useEffect, useMemo, useRef, useState } from 'react';
import { bytes, count, date, img, native, useGet } from './api';
import { Cover, Field, Icon, Md, mover, useAction, useApp, useRoute, Wide } from './kit';
import { focus, focusFirst, forceOn, onPad, onStick, setMode, usePad, usePadMode, type Mode } from './pad';
import { isMine, MarkBar, OnHere, Player, recheckLocal, type LibData, type LibGame } from './library';
import { Achievements, CheckBadge, startGame } from './retro';
import { GameSaves } from './cloud';
import { AccountPage, AdminPage, Device } from './admin';
import { CloudSaves } from './cloud';
import type { ClientSettings, FullGame, Game, Home, Page, Transfer } from './types';

export const K = ({ children }: { children: string }) => <kbd className={children.length > 1 ? 'k w' : 'k'}>{children}</kbd>;
const Hint = ({ k, children }: { k: string[]; children: string }) => <span>{k.map((x) => <K key={x}>{x}</K>)}{children}</span>;

/** Which buttons do what, shown while a controller is in use. */
export function PadBar() {
  const on = usePad();
  const { path } = useRoute();
  if (!on) return null;
  return <div className="padbar" aria-hidden="true"><Hint k={['A']}>Select</Hint><Hint k={['B']}>Back</Hint>{/^\/game\/\d+$/.test(path) && <Hint k={['X']}>Download</Hint>}<Hint k={['Y']}>Search</Hint><Hint k={['LB', 'RB']}>Sections</Hint><Hint k={['Start']}>Menu</Hint></div>;
}

// ---- The Account page section ----
export function ControllerSettings() {
  const mode = usePadMode();
  const [s, set] = useState<ClientSettings | null>(null);
  const run = useAction();
  useEffect(() => { if (native) void native.settings().then(set); }, []);
  const save = (p: Partial<ClientSettings>) => run.do(async () => set(await native!.setSettings(p)));
  const opt = (m: Mode, n: string, d: string) => <label className="radio"><input type="radio" name="padmode" checked={mode === m} onChange={() => setMode(m)} /><span><b>{n}</b><small>{d}</small></span></label>;
  return <><h2 className="sec">Controller</h2><div className="panel stack">
    {opt('auto', 'When a controller is used', 'Moving the mouse switches back.')}{opt('on', 'Always', 'For handhelds and TVs.')}{opt('off', 'Never', 'Controller buttons do nothing here.')}
    <p className="soft">D-pad or left stick moves, A selects, B goes back, Y searches, LB and RB switch sections, the right stick scrolls.</p>
    {s?.secondScreen && <><label className="check"><input type="checkbox" checked={!!s.dual} onChange={(e) => save({ dual: e.target.checked })} />Use both screens: game art above, the store below</label>
      <label className="check"><input type="checkbox" disabled={!s.dual} checked={!!s.swapScreens} onChange={(e) => save({ swapScreens: e.target.checked })} />Swap the screens</label></>}
    {native && s && <label className="check"><input type="checkbox" checked={!!s.fullScreen} onChange={(e) => save({ fullScreen: e.target.checked })} />{native.platform === 'android' ? 'Full screen: hide the status and navigation bars' : 'Full screen (F11)'}</label>}
  </div></>;
}

// ---- Two screens, such as the AYN Thor: game art above, a store like the DS one below ----
export type Screen = 'single' | 'top' | 'bottom';
const asked = new URLSearchParams(location.search).get('screen');
/** In a browser, ?screen=top and ?screen=bottom in two windows act as the two screens. */
export const screen: Screen = native?.screen ?? (asked === 'top' || asked === 'bottom' ? asked : 'single');
type Msg = { t: 'select' | 'open'; id: number | null; g?: Game | null } | { t: 'scroll'; dy: number } | { t: 'hello' } | { t: 'reload' };
const chan = !native?.dualSend && screen !== 'single' ? new BroadcastChannel('alexandarr-dual') : null;
// The last messages each way, for diagnosing the two screens.
const trail: string[] = ((window as unknown as { __alxDual?: string[] }).__alxDual = []);
const note = (dir: string, m: Msg) => { trail.push(`${(performance.now() / 1000).toFixed(1)} ${dir} ${m.t}${'id' in m ? ` ${m.id}` : ''}`); if (trail.length > 30) trail.shift(); };
export function send(m: Msg) { note('sent', m); if (native?.dualSend) native.dualSend(JSON.stringify(m)); else chan?.postMessage(m); }
export function listen(f: (m: Msg) => void): () => void {
  if (native?.onDual) return native.onDual((v) => { const m = (typeof v === 'string' ? JSON.parse(v) : v) as Msg; note('got', m); f(m); });
  if (!chan) return () => {};
  const h = (e: MessageEvent) => f(e.data as Msg);
  chan.addEventListener('message', h);
  return () => chan.removeEventListener('message', h);
}

const down = (transfers: Transfer[], f: (t: Transfer) => boolean) => transfers.find((t) => t.dir === 'down' && t.state !== 'error' && f(t));
const pct = (t: Transfer) => Math.floor((t.done / Math.max(1, t.size)) * 100);

export function DualTop() {
  const { server } = useApp();
  const [id, setId] = useState<number | null>(null);
  const [pre, setPre] = useState<Game | null>(null);
  const [open, setOpen] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const off = listen((m) => {
      if (m.t === 'select') { setId(m.id); setPre(m.g ?? null); }
      else if (m.t === 'open') { setOpen(m.id !== null); if (m.id !== null) { setId(m.id); if (m.g) setPre(m.g); } }
      else if (m.t === 'scroll') body.current?.scrollBy(0, m.dy);
    });
    send({ t: 'hello' });
    return off;
  }, []);
  useEffect(() => { body.current?.scrollTo(0, 0); }, [id, open]);
  if (id === null) return <div className="duo duo-idle"><img src="./icon.svg" width={96} height={96} alt="" /><h1>{server.name}</h1><p>Choose a game on the lower screen.</p></div>;
  return <Showcase key={id} id={id} pre={pre?.id === id ? pre : null} open={open} body={body} />;
}

function Showcase({ id, pre, open, body }: { id: number; pre: Game | null; open: boolean; body: React.RefObject<HTMLDivElement | null> }) {
  // Peek: moving over games on the lower screen isn't the same as looking at them.
  const { data: full } = useGet<FullGame>(`/games/${id}?peek=true`);
  // The lower screen sends what it already knows, so the art changes at once and the rest follows.
  const g: (Game & Partial<FullGame>) | undefined = full ?? pre ?? undefined;
  const { transfers } = useApp();
  const [n, step] = useState(0);
  const [rest, settle] = useState(false);
  useEffect(() => { const t = setTimeout(() => settle(true), 1500); return () => clearTimeout(t); }, []);
  useEffect(() => { if (matchMedia('(prefers-reduced-motion: reduce)').matches) return; const t = setInterval(() => step((x) => x + 1), 4500); return () => clearInterval(t); }, []);
  if (!g) return <div className="duo"><div className="loading" /></div>;
  const shots = g.screenshots.length ? g.screenshots : [g.art.hero].filter((x): x is string => !!x);
  const back = g.art.hero ?? shots[0] ?? g.art.cover;
  const t = down(transfers, (x) => x.game_id === g.id && x.state !== 'done');
  // A selected game plays its trailer silently after a moment, like a store.
  const trailer = g.trailers?.find((x) => x.source === 'steam');
  const meta = [g.platform, date(g.release_date), g.developer, g.size ? bytes(g.size) : ''].filter(Boolean);
  return <div className="duo" data-id={g.id}>
    {back && <img className="duo-back" src={img(back, 960)} alt="" />}
    <div className="duo-in">
      <header>{g.art.logo ? <img className="duo-logo" src={img(g.art.logo, 640)} alt={g.title} /> : <h1>{g.title}</h1>}
        <p>{meta.map((m) => <span key={m}>{m}</span>)}{g.rating != null && <b className={g.rating >= 70 ? 'good' : g.rating >= 45 ? 'mid' : 'bad'}>{g.rating}</b>}</p></header>
      {open ? <div className="duo-body" ref={body}><p className="lead">{g.short_description}</p>{g.description && <Md text={g.description} />}{g.requirements && <><h3>System requirements</h3><Md text={g.requirements} /></>}</div>
        : <div className="duo-row"><div className="duo-shot">{rest && trailer && !matchMedia('(prefers-reduced-motion: reduce)').matches ? <Player t={trailer} muted /> : shots.length ? <img key={n % shots.length} src={img(shots[n % shots.length], 960)} alt="" /> : <Wide g={g} w={960} eager />}</div>
          <div className="duo-side"><p>{g.short_description}</p><span className="tags">{[...g.genres, ...g.tags].slice(0, 6).map((x) => <i key={x}>{x}</i>)}</span></div></div>}
      {t && <div className="duo-prog"><span>{t.state === 'paused' ? 'Paused' : `Downloading, ${pct(t)}%`}</span><div className="prog"><i style={{ width: `${pct(t)}%` }} /></div></div>}
    </div>
  </div>;
}

const TABS = [['featured', 'Featured'], ['library', 'Library'], ['foryou', 'For you'], ['new', 'New'], ['favorites', 'Favorites'], ['top', 'Top rated'], ['search', 'Search'], ['downloads', 'Downloads']] as const;
type Tab = (typeof TABS)[number][0];

const SIZES = [2, 3, 4, 5, 6];

export function DualBottom() {
  const [tab, setTab] = useState<Tab>('featured');
  const [open, setOpen] = useState<number | null>(null);
  const [cur, setCur] = useState<number | null>(null);
  const [cols, setCols] = useState(() => { try { return Number(localStorage.getItem('alx.dscols')) || 4; } catch { return 4; } });
  const [menu, setMenu] = useState(false);
  const sel = useRef<number | null>(null);
  const known = useRef(new Map<number, Game>());
  const openRef = useRef<number | null>(null);
  const pick = (id: number | null) => { if (sel.current !== id) { sel.current = id; setCur(id); send({ t: 'select', id, g: id === null ? null : known.current.get(id) ?? null }); } };
  const zoom = (d: number) => setCols((c) => { const n = SIZES[Math.max(0, Math.min(SIZES.length - 1, SIZES.indexOf(c) + d))] ?? 4; try { localStorage.setItem('alx.dscols', String(n)); } catch { /* private */ } setTimeout(() => (document.activeElement as HTMLElement | null)?.scrollIntoView({ block: 'nearest' }), 50); return n; });
  const show = (id: number | null) => {
    const was = openRef.current;
    openRef.current = id; setOpen(id); send({ t: 'open', id, g: id === null ? null : known.current.get(id) ?? null });
    if (id === null && was !== null) setTimeout(() => focus(document.querySelector<HTMLElement>(`.ds [data-id="${was}"]`)), 30);
  };
  const go = (d: number) => { show(null); setTab((t) => TABS[(TABS.findIndex((x) => x[0] === t) + d + TABS.length) % TABS.length][0]); };
  useEffect(() => { forceOn(); }, []);
  useEffect(() => listen((m) => { if (m.t === 'hello') { send({ t: 'select', id: sel.current }); send({ t: 'open', id: openRef.current }); } }), []);
  useEffect(() => onPad((b) => {
    if (b === 'lb' || b === 'rb') { go(b === 'rb' ? 1 : -1); return true; }
    if (b === 'y') { show(null); setTab('search'); setTimeout(() => focus(document.querySelector<HTMLElement>('.ds input'), true), 30); return true; }
    if (b === 'b' && openRef.current !== null && !document.querySelector('dialog[open]') && !(document.activeElement as HTMLElement)?.matches?.('input')) { show(null); return true; }
    if (b === 'select') { show(null); setTab('downloads'); return true; }
    // Triggers make the covers bigger or smaller. Start opens the settings.
    if (b === 'rt' || b === 'lt') { if (!document.querySelector('dialog[open]')) zoom(b === 'rt' ? -1 : 1); return true; }
    if (b === 'start') { setMenu((m) => !m); return true; }
    return false;
  }), []);
  useEffect(() => onStick((dy) => { send({ t: 'scroll', dy }); return true; }), []);
  const tile = (id: number) => { if (sel.current === id) show(id); else pick(id); };
  const seen = (l: Game[]) => { for (const g of l) known.current.set(g.id, g); };
  const grid = { pick, tile, cur, seen };
  return <div className="ds" style={{ ['--cols' as string]: cols }}>
    <header className="ds-tabs" role="tablist"><K>LB</K>{TABS.map(([k, n]) => <button key={k} role="tab" tabIndex={-1} aria-selected={k === tab} onClick={() => { show(null); setTab(k); }}>{n}</button>)}<K>RB</K></header>
    <div className="ds-main">{open !== null ? <DsGame id={open} back={() => show(null)} /> : tab === 'downloads' ? <DsDownloads /> : tab === 'search' ? <DsSearch {...grid} /> : tab === 'library' ? <DsLibrary {...grid} /> : <DsList key={tab} tab={tab} {...grid} />}</div>
    <footer className="ds-hints"><Hint k={['A']}>{open !== null ? 'Select' : 'Open'}</Hint><Hint k={['B']}>Back</Hint>{open !== null ? <Hint k={['X']}>Download</Hint> : <Hint k={['LT', 'RT']}>Zoom</Hint>}<Hint k={['Y']}>Search</Hint><button className="ds-hintbtn" tabIndex={-1} onClick={() => setMenu(true)}><Hint k={['Start']}>Settings</Hint></button></footer>
    {menu && <DsSettings cols={cols} zoom={zoom} onClose={() => setMenu(false)} />}
  </div>;
}

type GridProps = { pick: (id: number) => void; tile: (id: number) => void; cur: number | null; seen: (l: Game[]) => void };

function Grid({ games, pick, tile, cur, seen, empty, here }: GridProps & { games: Game[]; empty: string; here?: Set<number> }) {
  const r = useRef<HTMLDivElement>(null);
  // A tap first chooses a game and a second tap opens it. Focus arrives before the click, so remember
  // whether it was already chosen when the finger went down.
  const was = useRef<boolean | null>(null);
  seen(games);
  useEffect(() => { const a = document.activeElement; if (!a || a === document.body || !document.contains(a)) focusFirst(r.current ?? undefined); }, [games]);
  if (!games.length) return <p className="ds-empty">{empty}</p>;
  // The chosen tile is marked by state as well as focus, so it shows after a tap too.
  return <div className="ds-grid" ref={r}>{games.map((g) => <button key={g.id} className={`ds-tile${g.id === cur ? ' on' : ''}`} data-id={g.id} onPointerDown={() => { was.current = cur === g.id; }} onFocus={() => pick(g.id)} onClick={() => { if (was.current === false) pick(g.id); else tile(g.id); was.current = null; }}><Cover g={g} w={240} />{here?.has(g.id) && <i className="ds-here" aria-label="On this device"><Icon n="check" s={14} /></i>}<span>{g.title}</span></button>)}</div>;
}

function DsList({ tab, ...grid }: GridProps & { tab: Tab }) {
  const home = useGet<Home>(tab === 'featured' ? '/home' : null);
  const list = useGet<Page | { games: Game[] }>(tab === 'new' ? '/games?sort=added&per_page=60' : tab === 'top' ? '/games?sort=rating&per_page=60' : tab === 'foryou' ? '/recommendations?limit=36' : tab === 'favorites' ? '/library/favorite?per_page=60' : null);
  const h = home.data, p = list.data;
  const error = tab === 'featured' ? home.error : list.error;
  const again = () => (tab === 'featured' ? home.reload() : list.reload());
  // A failed load tries again by itself a few times, then says what went wrong. The same error twice
  // doesn't change state, so the retries run in one loop rather than one per error.
  const tries = useRef(0);
  const [, gaveUp] = useState(0);
  useEffect(() => {
    if (!error || tries.current >= 3) return;
    let stop = false;
    void (async () => {
      while (!stop && tries.current < 3) {
        tries.current++;
        await new Promise((r) => setTimeout(r, 1500 * tries.current));
        if (stop) return;
        await again();
      }
      if (!stop) gaveUp((n) => n + 1);
    })();
    return () => { stop = true; };
  }, [error]);
  const games = tab === 'featured' ? (h ? [...new Map([...h.featured, ...h.recent, ...h.popular].map((g) => [g.id, g])).values()] : null) : p?.games;
  // An answer that never arrives (seen now and then on the second screen right after it opens) is asked for again.
  const loaded = !!games;
  useEffect(() => {
    if (loaded) return;
    let n = 0;
    const t = setInterval(() => { if (++n > 4) clearInterval(t); else void again(); }, 7000);
    return () => clearInterval(t);
  }, [loaded, tab]);
  if (!games) return error && tries.current >= 3 ? <div className="ds-empty"><p>{error}</p><button onClick={() => { tries.current = 0; again(); }}>Try again</button></div> : <div className="loading" />;
  return <Grid games={games} {...grid} empty={tab === 'favorites' ? 'No favorites yet. Open a game on a computer or phone and add it to your favorites.' : 'The archive is empty. Upload games from the app on a computer or phone.'} />;
}

/** Your library on the lower screen: the same groups as the full library, as chips above the covers. */
function DsLibrary(grid: GridProps) {
  const { transfers } = useApp();
  useEffect(() => { recheckLocal(); }, []);
  const keep = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private */ } };
  const [f, setF] = useState(() => { try { return localStorage.getItem('alx.dslib') || 'mine'; } catch { return 'mine'; } });
  const [sort, setSort] = useState(() => { try { return localStorage.getItem('alx.dslibsort') || 'recent'; } catch { return 'recent'; } });
  const { data, error, reload } = useGet<LibData>('/library/games?all=true');
  const here = useMemo(() => new Map(transfers.filter((t) => t.dir === 'down' && t.state === 'done' && t.game_id).map((t) => [t.game_id!, t])), [transfers]);
  if (!data) return error ? <div className="ds-empty"><p>{error}</p><button onClick={() => void reload()}>Try again</button></div> : <div className="loading" />;
  const device = native?.platform === 'android' ? 'On this device' : 'On this computer';
  const chips: [string, string][] = [['mine', 'Your games'], ...(native ? [['device', device] as [string, string]] : []), ['favorite', 'Favorites'], ['played', 'Played'], ['downloaded', 'Downloaded'],
    ...data.collections.map((c) => [`c${c.id}`, c.name] as [string, string]), ['all', 'Everything'], ['hidden', 'Not interested']];
  const on = chips.some(([k]) => k === f) ? f : 'mine';
  const when = (g: LibGame) => Math.max(g.downloaded_at ?? 0, g.viewed_at ?? 0, here.get(g.id)?.at ?? 0);
  let l = data.games.filter((g) => (on === 'hidden' ? g.ignored : !g.ignored) && (on !== 'mine' || isMine(g, here)) && (on !== 'device' || here.has(g.id)) && (on !== 'favorite' || g.favorite)
    && (on !== 'played' || g.played) && (on !== 'downloaded' || !!g.downloaded_at) && (!on.startsWith('c') || g.collections.includes(+on.slice(1))));
  if (sort === 'recent') l = [...l].sort((a, b) => when(b) - when(a) || a.title.localeCompare(b.title));
  const empty = on === 'device' ? `Nothing ${device.toLowerCase()} yet. Download a game, or find the ones already here in Settings, This device.` : on === 'mine' ? 'Your library fills up as you download, favorite and play games.' : on === 'all' ? 'The archive is empty.' : 'No games here yet.';
  return <div className="ds-lib">
    <div className="ds-chips" role="tablist" aria-label="Show">{chips.map(([k, n]) => <button key={k} role="tab" aria-selected={k === on} onClick={() => { setF(k); keep('alx.dslib', k); }}>{n}</button>)}
      <button className="ds-sort" onClick={() => { const n = sort === 'recent' ? 'az' : 'recent'; setSort(n); keep('alx.dslibsort', n); }}>{sort === 'recent' ? 'Recent first' : 'A to Z'}</button></div>
    <p className="ds-count">{count(l.length, 'game')}</p>
    <Grid games={l as unknown as Game[]} {...grid} seen={() => {}} here={new Set(here.keys())} empty={empty} />
  </div>;
}

function DsSearch(grid: GridProps) {
  const [q, set] = useState('');
  const [ask, setAsk] = useState('');
  useEffect(() => { const t = setTimeout(() => setAsk(q.trim()), 300); return () => clearTimeout(t); }, [q]);
  const { data } = useGet<Page>(ask ? `/games?q=${encodeURIComponent(ask)}&per_page=60` : null);
  return <div className="ds-search"><input type="search" value={q} placeholder="Search the archive" aria-label="Search the archive" onChange={(e) => set(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.currentTarget.blur(); setAsk(q.trim()); setTimeout(() => focusFirst(document.querySelector('.ds-grid') ?? undefined), 400); } }} />
    {ask ? data ? <Grid games={data.games} {...grid} empty="No games match." /> : <div className="loading" /> : null}</div>;
}

function DsGame({ id, back }: { id: number; back: () => void }) {
  const { data: g, set } = useGet<FullGame>(`/games/${id}`);
  const { transfers } = useApp();
  const [vid, setVid] = useState(0);
  const run = useAction();
  const v = g?.versions.find((x) => x.id === vid) ?? g?.versions[0];
  const t = v && down(transfers, (x) => x.version_id === v.id && x.state !== 'done');
  const here = transfers.filter((x) => x.dir === 'down' && x.state === 'done' && x.game_id === id);
  useEffect(() => { if (g) focus(document.querySelector<HTMLElement>('.ds-open [data-pad-x], .ds-open .act button')); }, [g?.id, !!t]);
  if (!g) return <div className="loading" />;
  const get = () => run.do(async () => { if (native) await startGame(g, v!); else location.href = `/api/v1/versions/${v!.id}/archive.zip`; });
  const has = here.some((x) => x.version_id === v?.id);
  return <div className="ds-open"><Cover g={g} w={220} /><div>
    <h2>{g.title}</h2><p className="soft">{[g.platform, g.release_date.slice(0, 4), v ? bytes(v.size) : ''].filter(Boolean).join(', ')}</p>
    {g.versions.length > 1 && <Field label="Version"><select value={v?.id} onChange={(e) => setVid(+e.target.value)}>{g.versions.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></Field>}
    <CheckBadge c={v?.check} />
    <div className="act">{!v ? <p>This listing has no files.</p>
      : t ? <><div className="prog"><i style={{ width: `${pct(t)}%` }} /></div><button onClick={() => run.do(() => mover.transferAction(t.id, t.state === 'paused' ? 'resume' : 'pause'))}>{t.state === 'paused' ? 'Resume' : `Pause, ${pct(t)}%`}</button></>
      : has ? <p className="ds-done"><Icon n="check" />Downloaded</p>
      : <button className="primary" data-pad-x disabled={run.busy} onClick={get}>{here.length ? 'Download this version' : 'Download'}</button>}
      <button onClick={back}>Back</button></div>
  </div>
    <div className="ds-more">
      <OnHere list={here} />
      <MarkBar g={g} set={(mine) => set({ ...g, mine })} />
      {g.short_description && <p className="soft">{g.short_description}</p>}
      <Achievements g={g} />
      <GameSaves g={g} />
    </div>
  </div>;
}

/** Start on the lower screen: settings that matter on a handheld. B or Start closes it. */
type DsTab = 'screen' | 'device' | 'saves' | 'account' | 'server';
/** Every setting, on the lower screen: its own, this device's, cloud saves, the account and, for admins, the server. */
function DsSettings({ cols, zoom, onClose }: { cols: number; zoom: (d: number) => void; onClose: () => void }) {
  const { me } = useApp();
  const [s, set] = useState<ClientSettings | null>(null);
  const [tab, setTab] = useState<DsTab>('screen');
  const [admin, setAdmin] = useState('overview');
  const mode = usePadMode();
  const run = useAction();
  const r = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const tabs: [DsTab, string][] = [['screen', 'Screens'], ['device', 'This device'], ['saves', 'Cloud saves'], ['account', 'Account'], ...(me.role === 'admin' ? [['server', 'Server'] as [DsTab, string]] : [])];
  useEffect(() => { if (native) void native.settings().then(set); }, [tab]);
  useEffect(() => { const d = r.current; if (!d) return; d.showModal(); setTimeout(() => focusFirst(d), 30); const c = (e: Event) => { e.preventDefault(); onClose(); }; d.addEventListener('cancel', c); return () => d.removeEventListener('cancel', c); }, []);
  const go = (t: DsTab) => { setTab(t); body.current?.scrollTo(0, 0); setTimeout(() => { const b = r.current?.querySelector<HTMLElement>(`.ds-sections [data-tab="${t}"]`); if (b) focus(b); }, 30); };
  const cur = useRef(tab); cur.current = tab;
  useEffect(() => onPad((b) => {
    if (b === 'start') { onClose(); return true; }
    if (b === 'lb' || b === 'rb') { const i = tabs.findIndex(([k]) => k === cur.current); go(tabs[(i + (b === 'rb' ? 1 : tabs.length - 1)) % tabs.length][0]); return true; }
    if ((b === 'lt' || b === 'rt') && cur.current === 'server') { const l = ['overview', 'accounts', 'settings', 'dumps', 'activity']; setAdmin((a) => l[(l.indexOf(a) + (b === 'rt' ? 1 : l.length - 1)) % l.length]); return true; }
    return false;
  }), [me.role]);
  const save = (p: Partial<ClientSettings>) => run.do(async () => set(await native!.setSettings(p)));
  const row = (label: string, on: boolean, act: () => void, note?: string) => <button className={`ds-set${on ? ' on' : ''}`} role="switch" aria-checked={on} onClick={act}><span><b>{label}</b>{note && <small>{note}</small>}</span><i /></button>;
  return <dialog ref={r} className="ds-menu ds-full" aria-label="Settings">
    <header><h2>Settings</h2><div className="ds-sections" role="tablist">{tabs.map(([k, n]) => <button key={k} role="tab" data-tab={k} aria-selected={k === tab} onClick={() => go(k)}>{n}</button>)}</div>
      <small className="soft">LB and RB switch sections{tab === 'server' ? ', LT and RT the server pages' : ''}. Start closes.</small></header>
    <div className="ds-body" ref={body}>
      {tab === 'screen' && <div className="ds-sets">
        <div className="ds-size"><span><b>Cover size</b><small>LT and RT change it too</small></span><button onClick={() => zoom(1)} aria-label="Smaller">−</button><output>{SIZES.length - SIZES.indexOf(cols)} of {SIZES.length}</output><button onClick={() => zoom(-1)} aria-label="Bigger">+</button></div>
        {s && <>
          {row('Use both screens', !!s.dual, () => save({ dual: !s.dual }), 'Off goes back to the full app on one screen')}
          {row('Swap the screens', !!s.swapScreens, () => save({ swapScreens: !s.swapScreens }))}
          {row('Full screen', !!s.fullScreen, () => save({ fullScreen: !s.fullScreen }), 'Hide the status and navigation bars')}
        </>}
        {row('Controller always on', mode !== 'auto' && mode !== 'off', () => setMode(mode === 'on' ? 'auto' : 'on'))}
      </div>}
      {tab === 'device' && native && <Device />}
      {tab === 'saves' && <CloudSaves />}
      {tab === 'account' && <AccountPage part="account" />}
      {tab === 'server' && <AdminPage at={admin} go={setAdmin} />}
    </div>
    <footer><button className="primary" onClick={onClose}>Done</button></footer>
  </dialog>;
}

function DsDownloads() {
  const { transfers } = useApp();
  const run = useAction();
  const r = useRef<HTMLUListElement>(null);
  useEffect(() => { focusFirst(r.current ?? undefined); }, []);
  const l = transfers.filter((t) => t.dir === 'down');
  if (!l.length) return <p className="ds-empty">Nothing downloaded yet.</p>;
  return <ul className="ds-dl" ref={r}>{l.map((t) => <li key={t.id}><div><b>{t.title}</b><small>{t.state === 'done' ? `Done, ${bytes(t.size)}` : t.state === 'error' ? t.error : `${pct(t)}% of ${bytes(t.size)}`}</small>{t.state !== 'done' && <div className="prog"><i style={{ width: `${pct(t)}%` }} /></div>}</div>
    {t.state !== 'done' && <button onClick={() => run.do(() => mover.transferAction(t.id, t.state === 'paused' || t.state === 'error' ? 'resume' : 'pause'))}>{t.state === 'paused' || t.state === 'error' ? 'Resume' : 'Pause'}</button>}</li>)}</ul>;
}
