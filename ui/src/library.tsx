import { useEffect, useRef, useState } from 'react';
import { api, count, img, useGet } from './api';
import { A, Confirm, Cover, Dialog, Empty, Ext, Field, go, Icon, Loading, Menu, searchTo, useAction, useApp, Wide } from './kit';
import type { Collection, FullGame, Game, Library, MarkKind, Mine, Page, Shelf, Trailer } from './types';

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

// ---- Library ----

const SECTIONS: [string, string, keyof Library['counts'] | ''][] = [['favorite', 'Favorites', 'favorite'], ['played', 'Played', 'played'], ['downloaded', 'Downloaded', 'downloaded'], ['collections', 'Collections', ''], ['ignored', 'Not interested', 'ignored'], ['all', 'All games', '']];
const EMPTY: Record<string, [string, string]> = {
  favorite: ['No favorites yet', 'Open a game and choose Add to favorites. Favorites count the most toward what you’re recommended.'],
  played: ['Nothing marked as played', 'Mark the games you’ve played, here or on their page, to keep track and get better picks.'],
  downloaded: ['Nothing downloaded yet', 'Games you download from this server show up here.'],
  ignored: ['Nothing hidden', 'Games you mark Not interested stay out of your recommendations and show up here.'],
};

function CoverWall({ games, onRemove }: { games: Game[]; onRemove?: (g: Game) => void }) {
  return <div className="covers">{games.map((g) => <span key={g.id} className="cov"><A to={`/game/${g.id}`} title={g.title}><Cover g={g} /></A>{onRemove && <button className="x" tabIndex={-1} aria-label={`Remove ${g.title}`} onClick={() => onRemove(g)}><Icon n="close" s={16} /></button>}</span>)}</div>;
}

/** Everything in the archive as a wall of covers. */
function Everything() {
  const [p, set] = useState(1);
  const [all, put] = useState<Game[]>([]);
  const { data } = useGet<Page>(`/games?sort=title&per_page=100&page=${p}`);
  useEffect(() => { if (data) put((a) => { const m = new Map(a.map((g) => [g.id, g])); data.games.forEach((g) => m.set(g.id, g)); return [...m.values()]; }); }, [data]);
  return <><p className="soft">{data ? count(data.total, 'game') : ''}</p><CoverWall games={all} />{data && all.length < data.total && <p className="center"><button onClick={() => set(p + 1)}>Load more</button></p>}</>;
}

function Section({ name }: { name: string }) {
  const [p, set] = useState(1);
  const [all, put] = useState<Game[]>([]);
  const { data, error } = useGet<Page>(`/library/${name}?page=${p}`);
  useEffect(() => { if (data) put((a) => p === 1 ? data.games : [...a, ...data.games.filter((g) => !a.some((x) => x.id === g.id))]); }, [data]);
  if (!data) return <Loading error={error} />;
  if (!data.total) return <Empty title={EMPTY[name][0]}><p>{EMPTY[name][1]}</p></Empty>;
  return <><CoverWall games={all} />{all.length < data.total && <p className="center"><button onClick={() => set(p + 1)}>Load more</button></p>}</>;
}

function Collections({ lib, reload }: { lib: Library; reload: () => void }) {
  const [making, make] = useState(false);
  return <>
    <p><button onClick={() => make(true)}><Icon n="plus" s={18} />New collection</button></p>
    {!lib.collections.length ? <Empty title="No collections yet"><p>Group games your own way, like Couch co-op or Finish this year. Make one here, or from any game’s page.</p></Empty>
      : <div className="colgrid">{lib.collections.map((c) => <A key={c.id} to={`/library/collection/${c.id}`} className="coltile"><span className="stack4">{[0, 1, 2, 3].map((i) => c.games[i] ? <Cover key={i} g={c.games[i]} w={120} /> : <span key={i} className="blank" />)}</span><b>{c.name}</b><small>{count(c.count, 'game')}</small></A>)}</div>}
    {making && <NewCollection onClose={() => make(false)} done={(id) => { reload(); go(`/library/collection/${id}`); }} />}
  </>;
}

export function LibraryPage({ section }: { section: string }) {
  const { data: lib, error, reload } = useGet<Library>('/library');
  const tab = SECTIONS.some((s) => s[0] === section) ? section : 'favorite';
  return <div className="wrap library">
    <h1>Your library</h1>
    <div className="tabs main" role="tablist">{SECTIONS.map(([k, n, c]) => <A key={k} role="tab" aria-selected={k === tab} to={`/library/${k}`}>{n}{lib && (c ? <small>{lib.counts[c]}</small> : k === 'collections' ? <small>{lib.collections.length}</small> : null)}</A>)}</div>
    {tab === 'collections' ? lib ? <Collections lib={lib} reload={reload} /> : <Loading error={error} />
      : tab === 'all' ? <Everything /> : <Section key={tab} name={tab} />}
  </div>;
}

export function CollectionPage({ id }: { id: string }) {
  const { data: c, error, set, reload } = useGet<{ id: number; name: string; games: Game[] }>(`/collections/${id}`);
  const [dlg, open] = useState<'' | 'rename' | 'delete'>('');
  const [name, setName] = useState('');
  const run = useAction();
  if (!c) return <Loading error={error} />;
  return <div className="wrap library">
    <nav className="crumbs"><A to="/library/collections">Collections</A><span>{c.name}</span></nav>
    <header className="game-head"><h1>{c.name}</h1><div><button onClick={() => { setName(c.name); open('rename'); }}><Icon n="edit" s={18} />Rename</button><button onClick={() => open('delete')}>Delete</button></div></header>
    <p className="soft">{count(c.games.length, 'game')}. Add games from their pages.</p>
    {c.games.length ? <CoverWall games={c.games} onRemove={(g) => run.do(async () => { await api('DELETE', `/collections/${c.id}/games/${g.id}`); await reload(); }, `Took ${g.title} out`)} /> : <Empty title="This collection is empty"><p>Open a game and choose Add to a collection.</p></Empty>}
    {dlg === 'rename' && <Dialog title="Rename collection" onClose={() => open('')}><form id="ren" className="stack" onSubmit={(e) => { e.preventDefault(); void run.do(async () => { set({ ...c, ...(await api('PATCH', `/collections/${c.id}`, { name })) }); open(''); }); }}><Field label="Name"><input autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></Field></form>
      <footer><button onClick={() => open('')}>Cancel</button><button className="primary" form="ren" disabled={!name.trim() || run.busy}>Save</button></footer></Dialog>}
    {dlg === 'delete' && <Confirm title={`Delete ${c.name}?`} yes="Delete collection" danger onClose={() => open('')} onYes={async () => { await api('DELETE', `/collections/${c.id}`); go('/library/collections', true); }}><p>The games stay in the archive and in the rest of your library.</p></Confirm>}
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
