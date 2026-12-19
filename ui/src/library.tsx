import { useEffect, useMemo, useRef, useState } from 'react';
import { api, bytes, count, date, img, native, useGet } from './api';
import { GameSaves } from './cloud';
import { Achievements, CheckBadge, startGame } from './retro';
import { A, Confirm, Cover, Dialog, Empty, Ext, Field, go, Icon, Loading, Menu, mover, searchTo, useAction, useApp, Wide } from './kit';
import type { Art, Collection, FullGame, Game, MarkKind, Mine, Shelf, Trailer, Transfer } from './types';

// ---- Games on this device ----

/** The finished download of a game on this device, if the app has one. */
export function useLocal(gameId: number | undefined): Transfer | undefined { return useLocalAll(gameId)[0]; }
/** Every place a game is on this device: downloads, and copies found by a search. */
let lastCheck = 0;
/** Asks the app to check that downloaded games are still there, at most every 15 seconds. */
export function recheckLocal() { if (native?.recheckLocal && Date.now() - lastCheck > 15000) { lastCheck = Date.now(); void native.recheckLocal().catch(() => {}); } }

export function useLocalAll(gameId: number | undefined, versionId?: number): Transfer[] {
  const { transfers } = useApp();
  useEffect(() => { if (gameId) recheckLocal(); }, [gameId]);
  return native && gameId ? transfers.filter((t) => t.dir === 'down' && t.state === 'done' && t.game_id === gameId && (versionId === undefined || t.version_id === versionId)) : [];
}

/** Where a game is on this device. Copies found by a search can be forgotten without deleting them. */
export function OnHere({ list }: { list: Transfer[] }) {
  const run = useAction();
  if (!list.length) return null;
  const here = native?.platform === 'android' ? 'device' : 'computer';
  const gone = (t: Transfer) => t.missing ? <span className="warn-text"> {t.parts ? `${t.missing} of its ${t.parts} files are` : 'Some of its files are'} missing, deleted or moved outside the app.</span> : null;
  const acts = (t: Transfer) => <>{' '}<DeleteLocal t={t} className="link" />{t.linked && <button className="link" disabled={run.busy} onClick={() => run.do(() => mover.transferAction(t.id, 'remove'), 'Forgotten. The files are still there.')}>Forget</button>}</>;
  if (list.length === 1) return <p className="onhere"><Icon n="check" s={16} />On this {here}{list[0].path ? `, in ${list[0].path}` : ''}.{gone(list[0])}{acts(list[0])}</p>;
  return <div className="onhere"><p><Icon n="check" s={16} />On this {here} in {list.length} places:</p>
    <ul>{list.map((t) => <li key={t.id}><code>{t.path ?? t.title}</code>{gone(t)}{acts(t)}</li>)}</ul></div>;
}

/** Deletes a downloaded game's files from this device. The game stays on the server. */
export function DeleteLocal({ t, className }: { t: Transfer; className?: string }) {
  const [ask, set] = useState(false);
  return <>
    <button className={className} onClick={() => set(true)}><Icon n="trash" s={18} />Delete from this device</button>
    {ask && <Confirm title={`Delete ${t.title} from this device?`} yes="Delete files" danger onClose={() => set(false)} onYes={() => mover.transferAction(t.id, 'delete')}>
      <p>This deletes {bytes(t.size)} of files{t.path ? <> in <b>{t.path}</b></> : ''} from this {native?.platform === 'android' ? 'device' : 'computer'}. The game stays on the server, so you can download it again.</p></Confirm>}
  </>;
}

// ---- Trailers ----

/** Plays a Steam trailer, which streams in parts through the server. */
export function Player({ t, autoPlay = true, muted }: { t: Trailer; autoPlay?: boolean; muted?: boolean }) {
  const v = useRef<HTMLVideoElement>(null);
  const [failed, fail] = useState(false);
  useEffect(() => {
    const el = v.current!;
    let hls: { destroy(): void } | undefined;
    let dead = false;
    fail(false);
    if (!t.play.endsWith('.m3u8')) { el.src = t.play; return; }
    void import('hls.js/light').then(({ default: Hls }) => {
      if (dead) return;
      if (!Hls.isSupported()) { el.src = t.play; return; }
      const h = new Hls({ enableWorker: false, capLevelToPlayerSize: true, startLevel: -1 });
      h.on(Hls.Events.ERROR, (_e, d) => { if (d.fatal) fail(true); });
      h.loadSource(t.play);
      h.attachMedia(el);
      hls = h;
    }).catch(() => { el.src = t.play; });
    return () => { dead = true; hls?.destroy(); el.removeAttribute('src'); };
  }, [t.play]);
  return <div className="player">
    <video ref={v} controls={!muted} muted={muted} loop={muted} autoPlay={autoPlay} playsInline poster={t.thumb ? img(t.thumb, 900) : undefined} onError={() => fail(true)} aria-label={t.title || 'Trailer'} />
    {failed && <p className="note warn">This trailer couldn't be played. The server may not be able to reach Steam.</p>}
  </div>;
}

/** A trailer's picture with a play mark. YouTube trailers open on YouTube. */
export function TrailerThumb({ t, onPlay }: { t: Trailer; onPlay: () => void }) {
  const inner = <>{t.thumb ? <img src={img(t.thumb, 900)} alt="" /> : <span className="blank" />}<span className="playmark"><Icon n="play" s={34} /></span><span className="tcap">{t.source === 'youtube' ? `${t.title || 'Trailer'}, opens YouTube` : t.title}</span></>;
  return t.source === 'youtube' ? <span className="frame tframe"><Ext href={t.play}>{inner}</Ext></span> : <button className="frame tframe" onClick={onPlay} aria-label={`Play ${t.title || 'trailer'}`}>{inner}</button>;
}

// ---- What you've done with a game ----

function NewCollection({ game, onClose, done }: { game?: number; onClose: () => void; done: (id: number) => void }) {
  const [name, set] = useState('');
  const run = useAction();
  return <Dialog title="New collection" onClose={onClose}><form id="newcol" className="stack" onSubmit={(e) => { e.preventDefault(); void run.do(async () => { const c = await api<{ id: number }>('POST', '/collections', { name, game_id: game }); done(c.id); onClose(); }, 'Collection made'); }}>
    <Field label="Name" hint="Only you see your collections."><input autoFocus value={name} maxLength={80} onChange={(e) => set(e.target.value)} placeholder="Couch co-op" /></Field></form>
    <footer><button onClick={onClose}>Cancel</button><button className="primary" form="newcol" disabled={!name.trim() || run.busy}>Make collection</button></footer></Dialog>;
}

/** Favorite, played, collections, not interested, and for moderators the shelves. */
export function MarkBar({ g, set }: { g: FullGame; set: (m: Mine) => void }) {
  const { me } = useApp();
  const { data: cols, reload } = useGet<Collection[]>('/collections');
  const { data: shelves } = useGet<Shelf[]>(me.role !== 'user' ? '/shelves' : null);
  const [making, make] = useState(false);
  const run = useAction();
  const m = g.mine;
  const mark = (k: MarkKind, on: boolean, msg?: string) => run.do(async () => set(await api(on ? 'PUT' : 'DELETE', `/games/${g.id}/marks/${k}`)), msg);
  const col = (c: Collection, on: boolean) => run.do(async () => { set(await api(on ? 'PUT' : 'DELETE', `/collections/${c.id}/games/${g.id}`)); await reload(); }, on ? `Added to ${c.name}` : `Taken out of ${c.name}`);
  const picked = (shelves ?? []).filter((s) => !s.rule);
  return <div className="mine-bar">
    <button className={m.favorite ? 'on' : ''} aria-pressed={m.favorite} disabled={run.busy} onClick={() => mark('favorite', !m.favorite)}><Icon n="heart" s={18} />{m.favorite ? 'Favorite' : 'Add to favorites'}</button>
    <button className={m.played ? 'on' : ''} aria-pressed={m.played} disabled={run.busy} onClick={() => mark('played', !m.played)}><Icon n="check" s={18} />{m.played ? 'Played' : 'Mark as played'}</button>
    <Menu label={<><Icon n="book" s={18} />{m.collections.length ? `In ${count(m.collections.length, 'collection')}` : 'Add to a collection'}</>} className="pickcol">
      {(cols ?? []).map((c) => { const on = m.collections.includes(c.id); return <button key={c.id} role="menuitemcheckbox" aria-checked={on} onClick={() => col(c, !on)}><span className="tick">{on && <Icon n="check" s={16} />}</span>{c.name}</button>; })}
      <button onClick={() => make(true)}><span className="tick"><Icon n="plus" s={16} /></span>New collection</button>
    </Menu>
    {me.role !== 'user' && picked.length > 0 && <Menu label={<><Icon n="grid" s={18} />Add to a shelf</>}>{picked.map((s) => { const on = s.games.some((x) => x.id === g.id); return <button key={s.id} disabled={on} onClick={() => run.do(() => api('PUT', `/shelves/${s.id}/games/${g.id}`), `Added to ${s.title}`)}><span className="tick">{on && <Icon n="check" s={16} />}</span>{s.title}</button>; })}</Menu>}
    <button className={`quiet${m.ignored ? ' on' : ''}`} aria-pressed={m.ignored} disabled={run.busy} onClick={() => mark('ignored', !m.ignored, m.ignored ? undefined : 'You won’t be recommended this game')}><Icon n="hide" s={18} />{m.ignored ? 'Marked not interested' : 'Not interested'}</button>
    {making && <NewCollection game={g.id} onClose={() => make(false)} done={async () => { await reload(); set((await api<FullGame>('GET', `/games/${g.id}`)).mine); }} />}
  </div>;
}

// ---- Library, laid out like Steam's: a list of your games on the left, the chosen one on the right ----

/** In your library: marked, downloaded, in a collection, or on this device. */
export const isMine = (g: LibGame, here: Map<number, unknown>) => g.favorite || g.played || g.ignored || !!g.downloaded_at || g.collections.length > 0 || here.has(g.id);
export interface LibGame { id: number; title: string; platform: string; art: Art; favorite: boolean; played: boolean; ignored: boolean; downloaded_at: number | null; collections: number[]; viewed_at: number | null; size: number }
export interface LibData { games: LibGame[]; collections: { id: number; name: string }[] }
type Filter = 'mine' | 'all' | 'device' | 'downloaded' | 'favorite' | 'played' | 'hidden';
const FILTERS: [Filter, string][] = [['mine', 'Your games'], ['all', 'Everything in the archive'], ['device', 'On this device'], ['downloaded', 'Downloaded'], ['favorite', 'Favorites'], ['played', 'Played'], ['hidden', 'Not interested']];

function stored<T>(key: string, start: T): [T, (v: T) => void] {
  const [v, set] = useState<T>(() => { try { const s = localStorage.getItem(key); return s ? JSON.parse(s) as T : start; } catch { return start; } });
  return [v, (x: T) => { set(x); try { localStorage.setItem(key, JSON.stringify(x)); } catch { /* private window */ } }];
}

function CoverWall({ games, onRemove }: { games: Game[]; onRemove?: (g: Game) => void }) {
  return <div className="covers">{games.map((g) => <span key={g.id} className="cov"><A to={`/library/game/${g.id}`} title={g.title}><Cover g={g} /></A>{onRemove && <button className="x" tabIndex={-1} aria-label={`Remove ${g.title}`} onClick={() => onRemove(g)}><Icon n="close" s={16} /></button>}</span>)}</div>;
}

/** The game list down the left. */
function Side({ data, at, local, reload, filter, setFilter, q, setQ }: { data: LibData; at: number | null; local: Map<number, Transfer>; reload: () => void; filter: Filter; setFilter: (f: Filter) => void; q: string; setQ: (q: string) => void }) {
  const [shut, setShut] = stored<string[]>('alx.libshut', []);
  const [making, make] = useState(false);
  const has = (g: LibGame) => (native ? local.has(g.id) : !!g.downloaded_at);
  const words = q.trim().toLowerCase();
  const shown = data.games.filter((g) => (filter === 'hidden' ? g.ignored : !g.ignored) && (filter !== 'mine' || isMine(g, local))
    && (filter !== 'device' || local.has(g.id)) && (filter !== 'downloaded' || !!g.downloaded_at) && (filter !== 'favorite' || g.favorite) && (filter !== 'played' || g.played)
    && (!words || g.title.toLowerCase().includes(words)));
  const groups: [string, string, LibGame[]][] = [['fav', 'Favorites', shown.filter((g) => g.favorite)],
    ...data.collections.map((c) => [`c${c.id}`, c.name, shown.filter((g) => g.collections.includes(c.id))] as [string, string, LibGame[]]),
    ['rest', filter === 'all' ? 'Everything else' : 'Uncategorized', shown.filter((g) => !g.favorite && !g.collections.length)]];
  const filters = FILTERS.filter(([k]) => k !== 'device' || native);
  const where = native?.platform === 'android' ? 'On this device' : 'On this computer';
  const toggle = (k: string) => setShut(shut.includes(k) ? shut.filter((x) => x !== k) : [...shut, k]);
  return <aside className="lib-side" aria-label="Your games">
    <A to="/library" className={`lib-home${at === null ? ' on' : ''}`}><Icon n="grid" s={18} />Home</A>
    <div className="lib-find">
      {/* On a phone: a heading with the new-collection button, and filter chips in place of the list. */}
      <div className="lib-mhead"><h1>Library</h1><button className="ghost" onClick={() => make(true)} aria-label="New collection" title="New collection"><Icon n="plus" s={22} /></button></div>
      <select value={filter} onChange={(e) => setFilter(e.target.value as Filter)} aria-label="Show">{filters.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select>
      <label className="lib-search"><Icon n="search" s={18} /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search your games" aria-label="Search your games" /></label>
      <div className="lib-chips" role="radiogroup" aria-label="Show">{filters.map(([k, n]) => <button key={k} role="radio" aria-checked={filter === k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{n}</button>)}</div>
    </div>
    <div className="lib-list">
      {groups.filter(([k, , l]) => l.length || (k.startsWith('c') && !words && filter === 'mine')).map(([k, name, l]) => <section key={k}>
        <div className="lib-ghead"><button className="lib-group" aria-expanded={!shut.includes(k)} onClick={() => toggle(k)}><Icon n="caret" s={16} />{name}<small>({l.length})</small></button>
          {k.startsWith('c') && <A to={`/library/collection/${k.slice(1)}`} className="lib-all">See all</A>}</div>
        {!shut.includes(k) && l.map((g) => <A key={g.id} to={`/library/game/${g.id}`} className={`lib-row${g.id === at ? ' on' : ''}${has(g) ? '' : ' dim'}`} title={g.title}>
          {g.art.cover ? <img src={img(g.art.cover, 120)} alt="" loading="lazy" /> : <span className="blank" />}
          <span className="lib-name"><span>{g.title}</span><small>{g.platform}{local.has(g.id) ? `, ${where.toLowerCase()}` : g.played ? ', played' : ''}</small></span>
          {local.has(g.id) && <i className="here" aria-label={where} />}</A>)}
      </section>)}
      {!shown.length && <p className="soft lib-none">{words ? 'No games by that name.' : filter === 'mine' ? 'Favorite, download or collect games and they show up here.' : 'Nothing here yet.'}</p>}
    </div>
    <button className="lib-new" onClick={() => make(true)}><Icon n="plus" s={18} />New collection</button>
    {making && <NewCollection onClose={() => make(false)} done={(id) => { reload(); go(`/library/collection/${id}`); }} />}
  </aside>;
}

function Shelf({ title, to, games, big, wide }: { title: string; to?: string; games: LibGame[]; big?: boolean; wide?: boolean }) {
  if (!games.length) return null;
  // Wide-only shelves repeat what the list below them shows on a phone, so phones skip them.
  return <section className={`lib-shelf${wide ? ' wide-only' : ''}`}>
    <header><h2>{to ? <A to={to}>{title}</A> : title}</h2><small>({games.length})</small></header>
    <div className={`lib-track${big ? ' big' : ''}`}>{games.map((g) => <A key={g.id} to={`/library/game/${g.id}`} className="lib-cap" title={g.title}><Cover g={g as unknown as Game} w={big ? 260 : 200} /><span>{g.title}</span></A>)}</div>
  </section>;
}

function Home({ data, local }: { data: LibData; local: Map<number, Transfer> }) {
  const live = data.games.filter((g) => !g.ignored);
  const when = (g: LibGame) => Math.max(g.downloaded_at ?? 0, g.viewed_at ?? 0, local.get(g.id)?.at ?? 0);
  const recent = [...live].filter((g) => when(g) > 0).sort((a, b) => when(b) - when(a)).slice(0, 12);
  if (!live.length) return <Empty title="Your library is empty"><p>Games you favorite, mark as played, download or put in a collection gather here. Find something in the store, or show everything in the archive with the list on the left.</p><p><A to="/" className="btn primary">Go to the store</A></p></Empty>;
  return <div className="lib-homepage">
    <Shelf title="Recent games" games={recent} big />
    <Shelf title="Favorites" games={live.filter((g) => g.favorite)} wide />
    {data.collections.map((c) => <Shelf key={c.id} title={c.name} to={`/library/collection/${c.id}`} games={live.filter((g) => g.collections.includes(c.id))} wide />)}
    {native && <Shelf title={`On this ${native.platform === 'android' ? 'device' : 'computer'}`} games={live.filter((g) => local.has(g.id))} />}
  </div>;
}

/** Download, its progress, or what's on this device: the big button under the banner. */
function PlayBar({ g }: { g: FullGame }) {
  const { transfers } = useApp();
  const [web, setWeb] = useState(false);
  const run = useAction();
  const v = g.versions[0];
  const t = transfers.find((x) => x.dir === 'down' && x.game_id === g.id && x.state !== 'error' && (x.state === 'done' || x.version_id === v?.id));
  const start = () => native ? run.do(() => startGame(g, v), 'Download started') : v.file_count === 1 && v.kind === 'file' ? (location.href = `/api/v1/versions/${v.id}/files/0`) : setWeb(true);
  const pct = t ? Math.floor((t.done / Math.max(1, t.size)) * 100) : 0;
  return <>
    {!v ? <button disabled className="lib-go">No files</button>
      : t?.state === 'done' ? (native?.platform === 'android' ? <span className="lib-go ready"><Icon n="check" s={22} />On this device</span> : <button className="lib-go ready" onClick={() => run.do(() => mover.transferAction(t.id, 'open'))}><Icon n="check" s={22} />Open folder</button>)
      : t ? <A to="/transfers" className="btn lib-go busy" style={{ ['--p' as string]: `${pct}%` }}>{t.state === 'paused' ? 'Paused' : `${pct}%`}</A>
      : <button className="lib-go" data-pad-x disabled={run.busy} onClick={start}><Icon n="down" s={22} />Download</button>}
    {web && <Dialog title="Download in the browser" onClose={() => setWeb(false)}><div className="stack"><p>The browser gets the whole folder as one ZIP. It can't resume if the connection drops, so for large games the app is faster and safer.</p></div><footer><A to="/apps" className="btn" onClick={() => setWeb(false)}>Get the app</A><a className="btn primary" href={`/api/v1/versions/${v.id}/archive.zip`} onClick={() => setWeb(false)}>Download ZIP</a></footer></Dialog>}
  </>;
}

function GameView({ id, reload }: { id: number; reload: () => void }) {
  const { data: g, error, set } = useGet<FullGame>(`/games/${id}`);
  const local = useLocal(id);
  const allHere = useLocalAll(id);
  const { data: cols, reload: reCols } = useGet<Collection[]>('/collections');
  const [making, make] = useState(false);
  const run = useAction();
  if (!g) return <Loading error={error} />;
  const mine = (m: Mine) => { set({ ...g, mine: m }); reload(); };
  const mark = (k: MarkKind, on: boolean, msg?: string) => run.do(async () => mine(await api(on ? 'PUT' : 'DELETE', `/games/${g.id}/marks/${k}`)), msg);
  const back = g.art.hero ?? g.screenshots[0] ?? g.art.header;
  const v = g.versions[0];
  return <article className="lib-game">
    <div className="lib-hero">{back ? <img src={img(back, 1600)} alt="" /> : <span className="blank" />}
      <div className="lib-title">{g.art.logo ? <img src={img(g.art.logo, 640)} alt={g.title} /> : <h1>{g.title}</h1>}</div></div>
    <div className="lib-bar">
      <PlayBar g={g} />
      <dl>{local ? <div><dt>On this {native?.platform === 'android' ? 'device' : 'computer'}</dt><dd>{bytes(local.size)}</dd></div> : v && <div><dt>Size</dt><dd>{bytes(v.size)}</dd></div>}
        <div><dt>Platform</dt><dd>{g.platform}</dd></div>{g.release_date && <div><dt>Released</dt><dd>{date(g.release_date)}</dd></div>}</dl>
      <span className="lib-tools">
        <button className={`ghost${g.mine.favorite ? ' on' : ''}`} aria-pressed={g.mine.favorite} aria-label={g.mine.favorite ? 'Remove from favorites' : 'Add to favorites'} title={g.mine.favorite ? 'Favorite' : 'Add to favorites'} disabled={run.busy} onClick={() => mark('favorite', !g.mine.favorite)}><Icon n="heart" s={22} /></button>
        <A to={`/game/${g.id}`} className="btn ghost" title="Store page" aria-label="Store page"><Icon n="store" s={22} /></A>
        <Menu label={<Icon n="more" s={22} />} className="right dots3">
          <button onClick={() => mark('played', !g.mine.played)}><span className="tick">{g.mine.played && <Icon n="check" s={16} />}</span>Played</button>
          {(cols ?? []).map((c) => { const on = g.mine.collections.includes(c.id); return <button key={c.id} onClick={() => run.do(async () => { mine(await api(on ? 'DELETE' : 'PUT', `/collections/${c.id}/games/${g.id}`)); await reCols(); })}><span className="tick">{on && <Icon n="check" s={16} />}</span>In {c.name}</button>; })}
          <button onClick={() => make(true)}><span className="tick"><Icon n="plus" s={16} /></span>New collection</button>
          <button onClick={() => mark('ignored', !g.mine.ignored)}><span className="tick">{g.mine.ignored && <Icon n="check" s={16} />}</span>Not interested</button>
        </Menu>
      </span>
    </div>
    <div className="lib-check"><CheckBadge c={v?.check} /></div>
    <OnHere list={allHere} />
    <div className="lib-cols">
      <div>
        {g.short_description && <section><h2 className="sec">About</h2><p>{g.short_description}</p><p><A to={`/game/${g.id}`}>Store page, trailers and full description</A></p></section>}
        <Achievements g={g} />
        <GameSaves g={g} />
        {g.screenshots.length > 0 && <section><h2 className="sec">Screenshots</h2><div className="lib-shots">{g.screenshots.slice(0, 6).map((s) => <A key={s} to={`/game/${g.id}`}><img src={img(s, 400)} alt="" loading="lazy" /></A>)}</div></section>}
      </div>
      <aside>
        {g.mine.collections.length > 0 && <div className="panel"><h4>Your collections</h4>{(cols ?? []).filter((c) => g.mine.collections.includes(c.id)).map((c) => <A key={c.id} to={`/library/collection/${c.id}`}>{c.name}</A>)}</div>}
        <div className="panel"><dl>{[['Developer', g.developer], ['Publisher', g.publisher], ['Downloads', g.downloads.toLocaleString()]].filter((x) => x[1]).map(([k, x]) => <div key={k}><dt>{k}</dt><dd>{x}</dd></div>)}</dl>{g.tags.length > 0 && <span className="tags">{g.tags.slice(0, 8).map((t) => <A key={t} to={searchTo({ tags: t })}>{t}</A>)}</span>}</div>
      </aside>
    </div>
    {making && <NewCollection game={g.id} onClose={() => make(false)} done={async () => { await reCols(); mine((await api<FullGame>('GET', `/games/${g.id}?peek=true`)).mine); }} />}
  </article>;
}

function CollectionView({ id, reload }: { id: number; reload: () => void }) {
  const { data: c, error, set, reload: again } = useGet<{ id: number; name: string; games: Game[] }>(`/collections/${id}`);
  const [dlg, open] = useState<'' | 'rename' | 'delete'>('');
  const [name, setName] = useState('');
  const run = useAction();
  if (!c) return <Loading error={error} />;
  return <div className="lib-coll">
    <header className="game-head"><h1>{c.name}</h1><div><button onClick={() => { setName(c.name); open('rename'); }}><Icon n="edit" s={18} />Rename</button><button onClick={() => open('delete')}>Delete</button></div></header>
    <p className="soft">{count(c.games.length, 'game')}. Add games from the list’s menu on a game, or from its store page.</p>
    {c.games.length ? <CoverWall games={c.games} onRemove={(g) => run.do(async () => { await api('DELETE', `/collections/${c.id}/games/${g.id}`); await again(); reload(); }, `Took ${g.title} out`)} /> : <Empty title="This collection is empty"><p>Open a game and add it from the menu next to the heart.</p></Empty>}
    {dlg === 'rename' && <Dialog title="Rename collection" onClose={() => open('')}><form id="ren" className="stack" onSubmit={(e) => { e.preventDefault(); void run.do(async () => { set({ ...c, ...(await api('PATCH', `/collections/${c.id}`, { name })) }); open(''); reload(); }); }}><Field label="Name"><input autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></Field></form>
      <footer><button onClick={() => open('')}>Cancel</button><button className="primary" form="ren" disabled={!name.trim() || run.busy}>Save</button></footer></Dialog>}
    {dlg === 'delete' && <Confirm title={`Delete ${c.name}?`} yes="Delete collection" danger onClose={() => open('')} onYes={async () => { await api('DELETE', `/collections/${c.id}`); reload(); go('/library', true); }}><p>The games stay in the archive and in the rest of your library.</p></Confirm>}
  </div>;
}

/** /library, /library/game/:id and /library/collection/:id. */
export function LibraryPage({ seg }: { seg: string[] }) {
  const { transfers } = useApp();
  useEffect(() => { recheckLocal(); }, []);
  const [filter, setFilter] = stored<Filter>('alx.libfilter', 'mine');
  const [q, setQ] = useState('');
  // The apps load everything, since games found on the device count as yours even if never downloaded here.
  const { data, error, reload } = useGet<LibData>(`/library/games${filter === 'all' || native ? '?all=true' : ''}`);
  const local = useMemo(() => new Map(native ? transfers.filter((t) => t.dir === 'down' && t.state === 'done' && t.game_id).map((t) => [t.game_id!, t]) : []), [transfers]);
  const game = seg[0] === 'game' ? Number(seg[1]) : null;
  const coll = seg[0] === 'collection' ? Number(seg[1]) : null;
  const main = useRef<HTMLDivElement>(null);
  useEffect(() => { main.current?.scrollTo(0, 0); }, [game, coll]);
  if (!data) return <Loading error={error} />;
  return <div className={`lib${game || coll ? ' lib-picked' : ''}${q.trim() || filter !== 'mine' ? ' lib-narrow' : ''}`}>
    <Side data={data} at={game} local={local} reload={reload} filter={filter} setFilter={setFilter} q={q} setQ={setQ} />
    <div className="lib-main" ref={main}>
      {(game || coll) && <A to="/library" className="lib-back"><Icon n="left" s={18} />Library</A>}
      {game ? <GameView key={game} id={game} reload={reload} /> : coll ? <CollectionView key={coll} id={coll} reload={reload} /> : <Home data={data} local={local} />}
    </div>
  </div>;
}


// ---- Shelves ----

const RULE: [string, string][] = [['q', 'Search text'], ['tags', 'Tags'], ['genres', 'Genres'], ['features', 'Players and features'], ['platform', 'Platforms'], ['from', 'Released from'], ['to', 'Released up to']];
const RULE_SORTS: [string, string][] = [['added', 'Recently added'], ['rating', 'Rating'], ['popular', 'Most downloaded'], ['release', 'Release date'], ['title', 'Name'], ['random', 'Shuffled daily']];

/** Title, note, and for a shelf that fills itself, its search. */
function ShelfForm({ s, rule: start, onClose, done }: { s?: Shelf; rule?: Record<string, string>; onClose: () => void; done: (s: Shelf) => void }) {
  const [title, setTitle] = useState(s?.title ?? '');
  const [note, setNote] = useState(s?.note ?? '');
  const [auto, setAuto] = useState(!!(s?.rule ?? start));
  const [rule, setRule] = useState<Record<string, string>>(s?.rule ?? start ?? { sort: 'rating' });
  const run = useAction();
  const body = { title, note, rule: auto ? Object.fromEntries(Object.entries(rule).filter(([, v]) => v.trim())) : null };
  return <Dialog title={s ? 'Change shelf' : 'New shelf'} onClose={onClose}><form id="shelf" className="stack" onSubmit={(e) => { e.preventDefault(); void run.do(async () => { done(await api(s ? 'PATCH' : 'POST', s ? `/shelves/${s.id}` : '/shelves', body)); onClose(); }, 'Shelf saved'); }}>
    <Field label="Title"><input autoFocus value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} placeholder="Couch classics" /></Field>
    <Field label="Note" hint="Optional. Shown under the title."><input value={note} maxLength={400} onChange={(e) => setNote(e.target.value)} /></Field>
    <fieldset className="facet"><legend>Games on it</legend>
      <label><input type="radio" checked={!auto} onChange={() => setAuto(false)} /><span>Picked by hand, from each game’s page</span></label>
      <label><input type="radio" checked={auto} onChange={() => setAuto(true)} /><span>Filled from a search, and kept up to date</span></label></fieldset>
    {auto && <div className="two">{RULE.map(([k, n]) => <Field key={k} label={n} hint={['tags', 'genres', 'features'].includes(k) ? 'Separate with commas. Games need all of them.' : k === 'platform' ? 'Separate with commas. Any of them.' : undefined}><input value={rule[k] ?? ''} onChange={(e) => setRule({ ...rule, [k]: e.target.value })} /></Field>)}
      <Field label="Order"><select value={rule.sort ?? 'added'} onChange={(e) => setRule({ ...rule, sort: e.target.value })}>{RULE_SORTS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></Field></div>}
  </form><footer><button onClick={onClose}>Cancel</button><button className="primary" form="shelf" disabled={!title.trim() || run.busy}>{s ? 'Save shelf' : 'Make shelf'}</button></footer></Dialog>;
}

export function ShelfView({ id }: { id: string }) {
  const { me } = useApp();
  const { data: s, error, set } = useGet<Shelf>(`/shelves/${id}`);
  const [dlg, open] = useState<'' | 'edit' | 'delete'>('');
  const run = useAction();
  if (!s) return <Loading error={error} />;
  const mod = me.role !== 'user';
  const order = (ids: number[]) => run.do(async () => set(await api('PATCH', `/shelves/${s.id}`, { games: ids })));
  const ids = s.games.map((g) => g.id);
  const swap = (i: number, j: number) => { const n = [...ids]; [n[i], n[j]] = [n[j], n[i]]; return order(n); };
  return <div className="wrap shelfview">
    <nav className="crumbs"><A to="/">Your store</A>{mod && <A to="/shelves">Shelves</A>}<span>{s.title}</span></nav>
    <header className="game-head"><h1>{s.title}</h1>{mod && <div><button onClick={() => open('edit')}><Icon n="edit" s={18} />Change shelf</button><button onClick={() => open('delete')}>Delete</button></div>}</header>
    {s.note && <p className="lede">{s.note}</p>}
    {s.rule && <p className="soft">Filled from <A to={searchTo(Object.fromEntries(Object.entries(s.rule).filter(([k]) => k !== 'sort' || s.rule!.sort !== 'random')))}>a search</A>, so new games that match join it.</p>}
    {!s.games.length ? <Empty title="Nothing on this shelf yet"><p>{s.rule ? 'No games match its search.' : 'Moderators add games from each game’s page, with Add to a shelf.'}</p></Empty>
      : <div className="grid4">{s.games.map((g, i) => <div key={g.id} className="card shelfcard"><A to={`/game/${g.id}`}><Wide g={g} /><span className="under"><b>{g.title}</b><small>{g.platform}</small></span></A>
        {mod && !s.rule && <span className="tools"><button tabIndex={-1} disabled={!i || run.busy} onClick={() => swap(i, i - 1)} aria-label="Move earlier"><Icon n="left" s={18} /></button><button tabIndex={-1} disabled={i === ids.length - 1 || run.busy} onClick={() => swap(i, i + 1)} aria-label="Move later"><Icon n="right" s={18} /></button><button tabIndex={-1} disabled={run.busy} onClick={() => order(ids.filter((x) => x !== g.id))} aria-label={`Take ${g.title} off`}><Icon n="close" s={18} /></button></span>}</div>)}</div>}
    {dlg === 'edit' && <ShelfForm s={s} onClose={() => open('')} done={set} />}
    {dlg === 'delete' && <Confirm title={`Delete ${s.title}?`} yes="Delete shelf" danger onClose={() => open('')} onYes={async () => { await api('DELETE', `/shelves/${s.id}`); go('/shelves', true); }}><p>The shelf leaves everyone’s front page. Its games stay in the archive.</p></Confirm>}
  </div>;
}

/** Moderators set up and order the front-page shelves here. */
export function ShelvesPage() {
  const { me } = useApp();
  const { data, error, reload, set } = useGet<Shelf[]>('/shelves');
  const [making, make] = useState(false);
  const run = useAction();
  if (!data) return <Loading error={error} />;
  const move = (i: number, j: number) => { const n = [...data]; [n[i], n[j]] = [n[j], n[i]]; set(n); return run.do(() => api('POST', '/shelves/order', { ids: n.map((s) => s.id) })); };
  return <div className="wrap shelves">
    <h1>Shelves</h1>
    <p className="lede">Shelves are rows on everyone’s front page, in this order, under Recommended for you.</p>
    {me.role !== 'user' && <p><button className="primary" onClick={() => make(true)}><Icon n="plus" s={18} />New shelf</button></p>}
    {!data.length ? <Empty title="No shelves yet"><p>Make one by hand, or from any search with Save as a shelf.</p></Empty>
      : <ol className="shelf-list">{data.map((s, i) => <li key={s.id}><A to={`/shelves/${s.id}`}><b>{s.title}</b><small>{s.rule ? 'Filled from a search' : 'Picked by hand'}, {count(s.games.length, 'game')}{s.games.length >= 12 ? ' or more' : ''}</small></A>
        {me.role !== 'user' && <span className="act"><button disabled={!i || run.busy} onClick={() => move(i, i - 1)}>Move up</button><button disabled={i === data.length - 1 || run.busy} onClick={() => move(i, i + 1)}>Move down</button></span>}</li>)}</ol>}
    {making && <ShelfForm onClose={() => make(false)} done={(s) => { void reload(); go(`/shelves/${s.id}`); }} />}
  </div>;
}

/** Moderators can keep any search as a shelf. */
export function SaveShelf({ q }: { q: URLSearchParams }) {
  const [open, set] = useState(false);
  const rule = Object.fromEntries(['q', 'tags', 'genres', 'features', 'platform', 'from', 'to', 'sort'].filter((k) => q.get(k)).map((k) => [k, q.get(k)!]));
  return <>{<button onClick={() => set(true)}><Icon n="grid" s={18} />Save as a shelf</button>}{open && <ShelfForm rule={{ sort: 'rating', ...rule }} onClose={() => set(false)} done={(s) => go(`/shelves/${s.id}`)} />}</>;
}

// ---- Discovery queue ----

export function DiscoverPage() {
  const [n, again] = useState(0);
  const { data, error } = useGet<{ games: Game[] }>(`/recommendations?queue=true&limit=12&n=${n}`);
  const [i, set] = useState(0);
  const [full, setFull] = useState<FullGame | null>(null);
  const [playing, play] = useState(false);
  const run = useAction();
  const g = data?.games[i];
  useEffect(() => { set(0); }, [data]);
  useEffect(() => { setFull(null); play(false); if (g) void api<FullGame>('GET', `/games/${g.id}`).then(setFull).catch(() => {}); }, [g?.id]);
  if (!data) return <Loading error={error} />;
  if (!g) return <div className="wrap"><Empty title={data.games.length ? 'You’ve reached the end of your queue' : 'Nothing new to show'}><p>{data.games.length ? 'Each queue holds games you haven’t looked at lately, picked from what you like.' : 'You’ve looked at everything recently. Come back when more games are added.'}</p><p><button className="primary" onClick={() => again(n + 1)}>Start another queue</button> <A to="/" className="btn">Back to the store</A></p></Empty></div>;
  const mark = (k: MarkKind) => run.do(async () => { await api('PUT', `/games/${g.id}/marks/${k}`); set(i + 1); }, k === 'favorite' ? `${g.title} added to favorites` : k === 'ignored' ? 'You won’t be recommended that game' : undefined);
  const trailer = full?.trailers.find((t) => t.source === 'steam');
  const back = g.art.hero ?? g.screenshots[0];
  return <div className="discover">
    {back && <div className="game-back"><img src={img(back, 960)} alt="" /></div>}
    <div className="wrap">
      <header className="dq-head"><h1>Your discovery queue</h1><span className="soft">{i + 1} of {data.games.length}</span></header>
      <div className="dq">
        <div className="dq-media">{playing && trailer ? <Player t={trailer} /> : trailer ? <TrailerThumb t={trailer} onPlay={() => play(true)} /> : <A to={`/game/${g.id}`} className="frame"><Wide g={g} w={900} eager /></A>}</div>
        <div className="dq-info">
          <h2><A to={`/game/${g.id}`}>{g.title}</A></h2>
          {g.reason && <p className="why"><b>{g.reason.text}</b></p>}
          <p>{g.short_description}</p>
          <span className="tags">{g.tags.slice(0, 6).map((t) => <A key={t} to={searchTo({ tags: t })}>{t}</A>)}</span>
          <p className="soft">{[g.platform, g.release_date.slice(0, 4), g.rating != null && `Rated ${g.rating}`].filter(Boolean).join(', ')}</p>
          <div className="dq-act">
            <button className="primary" data-pad-x disabled={run.busy} onClick={() => set(i + 1)}>Next in queue<Icon n="right" s={18} /></button>
            <button disabled={run.busy} onClick={() => mark('favorite')}><Icon n="heart" s={18} />Favorite</button>
            <button disabled={run.busy} onClick={() => mark('ignored')}><Icon n="hide" s={18} />Not interested</button>
            <A to={`/game/${g.id}`} className="btn">Open listing</A>
          </div>
        </div>
      </div>
      <div className="dq-strip">{data.games.map((x, k) => <button key={x.id} tabIndex={-1} className={k === i ? 'on' : k < i ? 'seen' : ''} onClick={() => set(k)} aria-label={x.title}><Wide g={x} w={184} /></button>)}</div>
    </div>
  </div>;
}
