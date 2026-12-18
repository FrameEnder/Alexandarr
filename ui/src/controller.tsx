import { useEffect, useRef, useState } from 'react';
import { bytes, date, img, native, useGet } from './api';
import { Cover, Field, Icon, Md, mover, useAction, useApp, useRoute, Wide } from './kit';
import { focus, focusFirst, forceOn, onPad, onStick, setMode, usePad, usePadMode, type Mode } from './pad';
import { Player } from './library';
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
    {native && native.platform !== 'android' && s && <label className="check"><input type="checkbox" checked={!!s.fullScreen} onChange={(e) => save({ fullScreen: e.target.checked })} />Full screen (F11)</label>}
  </div></>;
}

// ---- Two screens, such as the AYN Thor: game art above, a store like the DS one below ----
export type Screen = 'single' | 'top' | 'bottom';
const asked = new URLSearchParams(location.search).get('screen');
/** In a browser, ?screen=top and ?screen=bottom in two windows act as the two screens. */
export const screen: Screen = native?.screen ?? (asked === 'top' || asked === 'bottom' ? asked : 'single');
type Msg = { t: 'select' | 'open'; id: number | null } | { t: 'scroll'; dy: number } | { t: 'hello' } | { t: 'reload' };
const chan = !native?.dualSend && screen !== 'single' ? new BroadcastChannel('alexandarr-dual') : null;
export function send(m: Msg) { if (native?.dualSend) native.dualSend(JSON.stringify(m)); else chan?.postMessage(m); }
export function listen(f: (m: Msg) => void): () => void {
  if (native?.onDual) return native.onDual((v) => f((typeof v === 'string' ? JSON.parse(v) : v) as Msg));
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
  const [open, setOpen] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const off = listen((m) => {
      if (m.t === 'select') setId(m.id);
      else if (m.t === 'open') { setOpen(m.id !== null); if (m.id !== null) setId(m.id); }
      else if (m.t === 'scroll') body.current?.scrollBy(0, m.dy);
    });
    send({ t: 'hello' });
    return off;
  }, []);
  useEffect(() => { body.current?.scrollTo(0, 0); }, [id, open]);
  if (id === null) return <div className="duo duo-idle"><img src="./icon.svg" width={96} height={96} alt="" /><h1>{server.name}</h1><p>Choose a game on the lower screen.</p></div>;
  return <Showcase key={id} id={id} open={open} body={body} />;
}

function Showcase({ id, open, body }: { id: number; open: boolean; body: React.RefObject<HTMLDivElement | null> }) {
  // Peek: moving over games on the lower screen isn't the same as looking at them.
  const { data: g } = useGet<FullGame>(`/games/${id}?peek=true`);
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
  const trailer = g.trailers.find((x) => x.source === 'steam');
  const meta = [g.platform, date(g.release_date), g.developer, g.size ? bytes(g.size) : ''].filter(Boolean);
  return <div className="duo">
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

const TABS = [['featured', 'Featured'], ['foryou', 'For you'], ['new', 'New'], ['favorites', 'Favorites'], ['top', 'Top rated'], ['search', 'Search'], ['downloads', 'Downloads']] as const;
type Tab = (typeof TABS)[number][0];

export function DualBottom() {
  const [tab, setTab] = useState<Tab>('featured');
  const [open, setOpen] = useState<number | null>(null);
  const sel = useRef<number | null>(null);
  const openRef = useRef<number | null>(null);
  const pick = (id: number | null) => { if (sel.current !== id) { sel.current = id; send({ t: 'select', id }); } };
  const show = (id: number | null) => {
    const was = openRef.current;
    openRef.current = id; setOpen(id); send({ t: 'open', id });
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
    if (b === 'start') return true;
    return false;
  }), []);
  useEffect(() => onStick((dy) => { send({ t: 'scroll', dy }); return true; }), []);
  const tile = (id: number) => { if (sel.current === id) show(id); else pick(id); };
  return <div className="ds">
    <header className="ds-tabs" role="tablist"><K>LB</K>{TABS.map(([k, n]) => <button key={k} role="tab" tabIndex={-1} aria-selected={k === tab} onClick={() => { show(null); setTab(k); }}>{n}</button>)}<K>RB</K></header>
    <div className="ds-main">{open !== null ? <DsGame id={open} back={() => show(null)} /> : tab === 'downloads' ? <DsDownloads /> : tab === 'search' ? <DsSearch pick={pick} tile={tile} /> : <DsList key={tab} tab={tab} pick={pick} tile={tile} />}</div>
    <footer className="ds-hints"><Hint k={['A']}>{open !== null ? 'Select' : 'Open'}</Hint><Hint k={['B']}>Back</Hint>{open !== null && <Hint k={['X']}>Download</Hint>}<Hint k={['Y']}>Search</Hint><Hint k={['R']}>Scroll above</Hint></footer>
  </div>;
}

function Grid({ games, pick, tile, empty }: { games: Game[]; pick: (id: number) => void; tile: (id: number) => void; empty: string }) {
  const r = useRef<HTMLDivElement>(null);
  useEffect(() => { const a = document.activeElement; if (!a || a === document.body || !document.contains(a)) focusFirst(r.current ?? undefined); }, [games]);
  if (!games.length) return <p className="ds-empty">{empty}</p>;
  return <div className="ds-grid" ref={r}>{games.map((g) => <button key={g.id} className="ds-tile" data-id={g.id} onFocus={() => pick(g.id)} onClick={() => tile(g.id)}><Cover g={g} w={160} /><span>{g.title}</span></button>)}</div>;
}

function DsList({ tab, pick, tile }: { tab: Tab; pick: (id: number) => void; tile: (id: number) => void }) {
  const { data: h } = useGet<Home>(tab === 'featured' ? '/home' : null);
  const { data: p } = useGet<Page | { games: Game[] }>(tab === 'new' ? '/games?sort=added&per_page=60' : tab === 'top' ? '/games?sort=rating&per_page=60' : tab === 'foryou' ? '/recommendations?limit=36' : tab === 'favorites' ? '/library/favorite?per_page=60' : null);
  const games = tab === 'featured' ? (h ? [...new Map([...h.featured, ...h.recent, ...h.popular].map((g) => [g.id, g])).values()] : null) : p?.games;
  if (!games) return <div className="loading" />;
  return <Grid games={games} pick={pick} tile={tile} empty={tab === 'favorites' ? 'No favorites yet. Open a game on a computer or phone and add it to your favorites.' : 'The archive is empty. Upload games from the app on a computer or phone.'} />;
}

function DsSearch({ pick, tile }: { pick: (id: number) => void; tile: (id: number) => void }) {
  const [q, set] = useState('');
  const [ask, setAsk] = useState('');
  useEffect(() => { const t = setTimeout(() => setAsk(q.trim()), 300); return () => clearTimeout(t); }, [q]);
  const { data } = useGet<Page>(ask ? `/games?q=${encodeURIComponent(ask)}&per_page=60` : null);
  return <div className="ds-search"><input type="search" value={q} placeholder="Search the archive" aria-label="Search the archive" onChange={(e) => set(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.currentTarget.blur(); setAsk(q.trim()); setTimeout(() => focusFirst(document.querySelector('.ds-grid') ?? undefined), 400); } }} />
    {ask ? data ? <Grid games={data.games} pick={pick} tile={tile} empty="No games match." /> : <div className="loading" /> : null}</div>;
}

function DsGame({ id, back }: { id: number; back: () => void }) {
  const { data: g } = useGet<FullGame>(`/games/${id}`);
  const { transfers } = useApp();
  const [vid, setVid] = useState(0);
  const run = useAction();
  const v = g?.versions.find((x) => x.id === vid) ?? g?.versions[0];
  const t = v && down(transfers, (x) => x.version_id === v.id);
  useEffect(() => { if (g) focus(document.querySelector<HTMLElement>('.ds-open [data-pad-x], .ds-open .act button')); }, [g?.id, !!t]);
  if (!g) return <div className="loading" />;
  const get = () => run.do(async () => { if (native) await native.startDownload({ version_id: v!.id, game_id: g.id, title: g.title }); else location.href = `/api/v1/versions/${v!.id}/archive.zip`; });
  return <div className="ds-open"><Cover g={g} w={220} /><div>
    <h2>{g.title}</h2><p className="soft">{[g.platform, g.release_date.slice(0, 4), v ? bytes(v.size) : ''].filter(Boolean).join(', ')}</p>
    {g.versions.length > 1 && <Field label="Version"><select value={v?.id} onChange={(e) => setVid(+e.target.value)}>{g.versions.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></Field>}
    <div className="act">{!v ? <p>This listing has no files.</p>
      : t?.state === 'done' ? <p className="ds-done"><Icon n="check" />Downloaded</p>
      : t ? <><div className="prog"><i style={{ width: `${pct(t)}%` }} /></div><button onClick={() => run.do(() => mover.transferAction(t.id, t.state === 'paused' ? 'resume' : 'pause'))}>{t.state === 'paused' ? 'Resume' : `Pause, ${pct(t)}%`}</button></>
      : <button className="primary" data-pad-x disabled={run.busy} onClick={get}>Download</button>}
      <button onClick={back}>Back</button></div>
  </div></div>;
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
