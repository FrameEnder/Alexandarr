import { useEffect, useMemo, useRef, useState } from 'react';
import { ago, api, bytes, count, date, img, native, useGet } from './api';
import { Achievements, CheckBadge, startGame } from './retro';
import { A, Confirm, Dialog, Empty, Ext, Field, go, Icon, Loading, Md, Menu, mover, searchTo, useAction, useApp, useRoute, Wide } from './kit';
import { DeleteLocal, MarkBar, Player, SaveShelf, TrailerThumb } from './library';
import type { Count, FullGame, Game, Home, Page, Trailer, Version } from './types';

const Tags = ({ list, n = 5 }: { list: string[]; n?: number }) => <span className="tags">{list.slice(0, n).map((t) => <A key={t} to={searchTo({ tags: t })}>{t}</A>)}</span>;
const year = (g: Game) => g.release_date.slice(0, 4);

// ---- Front page ----

function Stage({ games }: { games: Game[] }) {
  const [i, set] = useState(0);
  const [shot, setShot] = useState<string | null>(null);
  const hold = useRef(false);
  const g = games[i % games.length];
  const step = (d: number) => { setShot(null); set((x) => (x + d + games.length) % games.length); };
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const t = setInterval(() => { if (!hold.current && !document.hidden) step(1); }, 7000);
    return () => clearInterval(t);
  }, [games.length]);
  const main = g.art.hero ?? g.screenshots[0];
  const thumbs = g.screenshots.slice(0, 4);
  return <section className="stage" aria-label="Featured" onMouseEnter={() => (hold.current = true)} onMouseLeave={() => (hold.current = false)}>
    {main && <img className="stage-back" key={g.id} src={img(main, 640)} alt="" />}
    <div className="wrap">
      <h1 className="sec">Featured today</h1>
      <div className="stage-row">
        <button className="arrow" tabIndex={-1} onClick={() => step(-1)} aria-label="Previous"><Icon n="left" s={32} /></button>
        <A to={`/game/${g.id}`} className="stage-card">
          <span className="stage-art">{shot ? <img src={img(shot, 900)} alt="" /> : main && g.art.hero ? <><img src={img(main, 900)} alt="" />{g.art.logo ? <img className="over" src={img(g.art.logo, 400)} alt={g.title} /> : null}</> : <Wide g={g} w={900} eager />}</span>
          <span className="stage-info">
            <b>{g.title}</b>
            <span className="stage-thumbs">{thumbs.map((s) => <img key={s} src={img(s, 160)} alt="" onMouseEnter={() => setShot(s)} onMouseLeave={() => setShot(null)} />)}</span>
            <span className="stage-text">{g.short_description}</span>
            <span className="tags">{g.tags.slice(0, 4).map((t) => <i key={t}>{t}</i>)}</span>
            <span className="foot"><span>{g.platform}</span><span>{bytes(g.size)}</span></span>
          </span>
        </A>
        <button className="arrow" tabIndex={-1} onClick={() => step(1)} aria-label="Next"><Icon n="right" s={32} /></button>
      </div>
      <div className="dots">{games.map((x, k) => <button key={x.id} tabIndex={-1} className={k === i ? 'on' : ''} onClick={() => { setShot(null); set(k); }} aria-label={x.title} aria-current={k === i} />)}</div>
    </div>
  </section>;
}

function Row({ title, games, more, moreText = 'Browse all', note }: { title: string; games: Game[]; more?: string; moreText?: string; note?: string }) {
  const r = useRef<HTMLDivElement>(null);
  const move = (d: number) => r.current?.scrollBy({ left: d * r.current.clientWidth, behavior: 'smooth' });
  if (!games.length) return null;
  return <section className="wrap row">
    <header><h2 className="sec">{title}</h2>{more && <A to={more}>{moreText}</A>}</header>
    {note && <p className="soft rownote">{note}</p>}
    <div className="shelf">
      {games.length > 4 && <button className="arrow l" tabIndex={-1} onClick={() => move(-1)} aria-label="Back"><Icon n="left" s={28} /></button>}
      <div className="track" ref={r}>{games.map((g) => <A key={g.id} to={`/game/${g.id}`} className="card"><Wide g={g} /><span className="under"><b>{g.title}</b><small>{[g.platform, year(g)].filter(Boolean).join(', ')}</small>{g.reason && <small className="why">{g.reason.text}</small>}</span></A>)}</div>
      {games.length > 4 && <button className="arrow r" tabIndex={-1} onClick={() => move(1)} aria-label="More"><Icon n="right" s={28} /></button>}
    </div>
  </section>;
}

function Lists({ h }: { h: Home }) {
  const tabs: [string, Game[], string][] = ([['New arrivals', h.recent, 'added'], ['Most downloaded', h.popular, 'popular'], ['Top rated', h.top_rated, 'rating']] as [string, Game[], string][]).filter((t) => t[1].length);
  const [tab, set] = useState(0);
  const [at, hover] = useState(0);
  if (!tabs.length) return null;
  const [, games, sort] = tabs[Math.min(tab, tabs.length - 1)];
  const g = games[at] ?? games[0];
  return <section className="wrap lists">
    <div className="tabs" role="tablist">{tabs.map((t, i) => <button key={t[0]} role="tab" aria-selected={i === tab} onClick={() => { set(i); hover(0); }}>{t[0]}</button>)}<A to={searchTo({ sort })}>See all</A></div>
    <div className="lists-in">
      <div className="lines">{games.slice(0, 10).map((x, i) => <A key={x.id} to={`/game/${x.id}`} className={`line${i === at ? ' on' : ''}`} onMouseEnter={() => hover(i)} onFocus={() => hover(i)}>
        <Wide g={x} w={184} /><span><b>{x.title}</b><small>{x.platform}</small><small className="soft">{x.tags.slice(0, 4).join(', ')}</small></span><span className="num">{bytes(x.size)}</span></A>)}</div>
      <aside className="peek"><h3>{g.title}</h3>{g.rating != null && <p>Rated {g.rating} of 100</p>}<Tags list={g.tags} />{g.screenshots.map((s) => <img key={s} src={img(s, 300)} alt="" loading="lazy" />)}{!g.screenshots.length && <p className="soft">{g.short_description}</p>}</aside>
    </div>
  </section>;
}

export function HomePage() {
  const { me } = useApp();
  const { data: h, error } = useGet<Home>('/home');
  if (!h) return <Loading error={error} />;
  if (!h.total) return <Empty title="The archive is empty"><p>Upload a game and its box art, description and tags are found for you.</p><p><A to="/upload" className="btn primary">Upload a game</A></p></Empty>;
  return <>
    {h.featured.length > 0 && <Stage games={h.featured} />}
    <Row title="Recommended for you" games={h.for_you.games} more="/discover" moreText="Your discovery queue" note={h.for_you.because.length ? `From what you like: ${h.for_you.because.join(', ')}` : 'Favorite games and mark what you’ve played to sharpen these picks.'} />
    {h.shelves.map((s) => <Row key={s.id} title={s.title} note={s.note} games={s.games} more={`/shelves/${s.id}`} moreText="See the shelf" />)}
    {me.role !== 'user' && <p className="wrap soft">{h.shelves.length ? <A to="/shelves">Arrange the shelves</A> : <>No curated shelves yet. <A to="/shelves">Make one</A>.</>}</p>}
    <Row title="Recently added" games={h.recent} more={searchTo({ sort: 'added' })} />
    {h.genres.length > 0 && <section className="wrap"><h2 className="sec">Browse by genre</h2><div className="tiles">{h.genres.slice(0, 8).map((c) => <A key={c.name} to={searchTo({ genres: c.name })} className="tile">{c.art && <img src={img(c.art, 320)} alt="" loading="lazy" />}<b>{c.name}</b></A>)}</div></section>}
    <Lists h={h} />
    {h.platforms.length > 1 && <section className="wrap"><h2 className="sec">Browse by platform</h2><div className="chips">{h.platforms.map((c) => <A key={c.name} to={searchTo({ platform: c.name })}>{c.name}<small>{c.count}</small></A>)}</div></section>}
  </>;
}

/** The bar under the header on every store page. */
export function StoreBar() {
  const route = useRoute();
  const [q, set] = useState('');
  const [open, setOpen] = useState(false);
  const [hit, setHit] = useState<{ games: Game[]; tags: Count[] }>({ games: [], tags: [] });
  const [at, move] = useState(-1);
  const { data: h } = useGet<Home>('/home');
  const run = useAction();
  useEffect(() => { set(route.path === '/search' ? route.q.get('q') ?? '' : ''); setOpen(false); }, [route.path, route.q]);
  useEffect(() => {
    if (!open || !q.trim()) { setHit({ games: [], tags: [] }); return; }
    let live = true;
    const t = setTimeout(() => api('GET', `/games/suggest?q=${encodeURIComponent(q)}`).then((v) => { if (live) { setHit(v); move(-1); } }).catch(() => {}), 120);
    return () => { live = false; clearTimeout(t); };
  }, [q, open]);
  const items = [...hit.games.map((g) => `/game/${g.id}`), ...hit.tags.map((t) => searchTo({ tags: t.name }))];
  const submit = () => { setOpen(false); go(at >= 0 ? items[at] : searchTo(q.trim() ? { q: q.trim() } : {})); };
  const col = (title: string, list: Count[], key: string) => list.length > 0 && <div><h4>{title}</h4>{list.map((c) => <A key={c.name} to={searchTo({ [key]: c.name })}>{c.name}<small>{c.count}</small></A>)}</div>;
  return <div className="storebar"><div className="wrap">
    <A to="/">Your store</A>
    <Menu label="New and popular"><A to="/discover">Your discovery queue</A><A to={searchTo({ sort: 'added' })}>Recently added</A><A to={searchTo({ sort: 'popular' })}>Most downloaded</A><A to={searchTo({ sort: 'rating' })}>Top rated</A><A to={searchTo({ sort: 'release' })}>Newest releases</A><A to={searchTo({ sort: 'size' })}>Largest</A></Menu>
    <Menu label="Categories" className="mega">{h && <>{col('Genres', h.genres, 'genres')}{col('Popular tags', h.tags.slice(0, 16), 'tags')}{col('Platforms', h.platforms, 'platform')}</>}</Menu>
    <button className="link" onClick={() => run.do(async () => go(`/game/${(await api<Game>('GET', '/games/random')).id}`))}>Surprise me</button>
    <form role="search" onSubmit={(e) => { e.preventDefault(); submit(); }} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <input type="search" value={q} placeholder="Search the archive" aria-label="Search the archive" onFocus={() => setOpen(true)} onChange={(e) => { set(e.target.value); setOpen(true); }}
        onKeyDown={(e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move((x) => Math.max(-1, Math.min(items.length - 1, x + (e.key === 'ArrowDown' ? 1 : -1)))); } if (e.key === 'Escape') setOpen(false); }} />
      <button aria-label="Search"><Icon n="search" /></button>
      {open && items.length > 0 && <div className="suggest">
        {hit.games.map((g, i) => <A key={g.id} to={`/game/${g.id}`} className={i === at ? 'on' : ''}><Wide g={g} w={120} eager /><span><b>{g.title}</b><small>{[g.platform, year(g)].filter(Boolean).join(', ')}</small></span></A>)}
        {hit.tags.map((t, i) => <A key={t.name} to={searchTo({ tags: t.name })} className={i + hit.games.length === at ? 'on tag' : 'tag'}>Games tagged {t.name}<small>{t.count}</small></A>)}
      </div>}
    </form>
  </div></div>;
}

// ---- Search ----

const SORTS: [string, string][] = [['', 'Relevance'], ['added', 'Recently added'], ['title', 'Name'], ['release', 'Release date'], ['popular', 'Most downloaded'], ['rating', 'Rating'], ['size', 'Size']];

function Facet({ title, list, on, toggle, find }: { title: string; list: Count[]; on: string[]; toggle: (n: string) => void; find?: boolean }) {
  const [q, set] = useState('');
  const [all, more] = useState(false);
  const lc = on.map((x) => x.toLowerCase());
  const missing = on.filter((o) => !list.some((l) => l.name.toLowerCase() === o.toLowerCase())).map((name) => ({ name, count: 0 }));
  const shown = [...missing, ...list].filter((c) => c.name.toLowerCase().includes(q.toLowerCase())).sort((a, b) => +lc.includes(b.name.toLowerCase()) - +lc.includes(a.name.toLowerCase()));
  if (!shown.length && !q) return null;
  return <fieldset className="facet"><legend>{title}</legend>
    {shown.slice(0, all || q ? 60 : 8).map((c) => <label key={c.name}><input type="checkbox" checked={lc.includes(c.name.toLowerCase())} onChange={() => toggle(c.name)} /><span>{c.name}</span><small>{c.count}</small></label>)}
    {find && list.length > 8 && <input type="search" placeholder={`Find ${title.toLowerCase()}`} aria-label={`Find ${title.toLowerCase()}`} value={q} onChange={(e) => set(e.target.value)} />}
    {!q && shown.length > 8 && <button className="link" onClick={() => more(!all)}>{all ? 'Show fewer' : `Show all ${shown.length}`}</button>}
  </fieldset>;
}

export function SearchPage() {
  const { q } = useRoute();
  const { me } = useApp();
  const [side, setSide] = useState(false);
  const { data, error } = useGet<Page>(`/games?${q}`);
  const last = useRef<Page>(undefined);
  if (data) last.current = data;
  const p = data ?? last.current;
  const put = (k: string, v: string) => { const n = new URLSearchParams(q); if (v) n.set(k, v); else n.delete(k); if (k !== 'page') n.delete('page'); go(`/search?${n}`); };
  const on = (k: string) => (q.get(k) ?? '').split(',').filter(Boolean);
  const toggle = (k: string) => (name: string) => { const c = on(k); put(k, (c.some((x) => x.toLowerCase() === name.toLowerCase()) ? c.filter((x) => x.toLowerCase() !== name.toLowerCase()) : [...c, name]).join(',')); };
  if (!p) return <Loading error={error} />;
  const pages = Math.ceil(p.total / p.per_page);
  const chips = ['tags', 'genres', 'features', 'platform'].flatMap((k) => on(k).map((v) => [k, v]));
  const status = q.get('status') ?? '';
  return <div className="wrap search">
    <h1>{q.get('q') ? <>Results for “{q.get('q')}”</> : 'All games'}</h1>
    <div className="search-in">
      <div>
        <div className="bar"><span>{count(p.total, 'game')}</span><button className="only-small" onClick={() => setSide(!side)}>{side ? 'Hide filters' : 'Filters'}</button>
          {me.role !== 'user' && <SaveShelf q={q} />}
          <label>Sort by <select value={q.get('sort') ?? ''} onChange={(e) => put('sort', e.target.value)}>{SORTS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></label></div>
        {chips.length > 0 && <div className="chips on">{chips.map(([k, v]) => <button key={k + v} onClick={() => toggle(k)(v)}>{v}<Icon n="close" s={14} /></button>)}<button className="link" onClick={() => go(`/search${q.get('q') ? `?q=${encodeURIComponent(q.get('q')!)}` : ''}`)}>Clear</button></div>}
        <div className="results">{p.games.map((g) => <A key={g.id} to={`/game/${g.id}`} className="res"><Wide g={g} w={184} /><span className="what"><b>{g.title}</b><small>{g.tags.slice(0, 4).join(', ') || g.genres.join(', ')}</small></span><span className="plat">{g.platform}</span><span className="when">{date(g.release_date)}</span><span className="rate">{g.rating != null ? g.rating : ''}</span><span className="num">{bytes(g.size)}</span></A>)}</div>
        {!p.games.length && <Empty title="No games match"><p>Try fewer filters or another spelling.</p></Empty>}
        {pages > 1 && <nav className="pages" aria-label="Pages"><button disabled={p.page <= 1} onClick={() => { put('page', String(p.page - 1)); scrollTo(0, 0); }}>Previous</button><span>Page {p.page} of {pages}</span><button disabled={p.page >= pages} onClick={() => { put('page', String(p.page + 1)); scrollTo(0, 0); }}>Next</button></nav>}
      </div>
      <aside className={side ? 'open' : ''}>
        <Facet title="Platforms" list={p.facets.platforms} on={on('platform')} toggle={toggle('platform')} />
        <Facet title="Genres" list={p.facets.genres} on={on('genres')} toggle={toggle('genres')} />
        <Facet title="Tags" list={p.facets.tags} on={on('tags')} toggle={toggle('tags')} find />
        <Facet title="Players and features" list={p.facets.features} on={on('features')} toggle={toggle('features')} />
        <fieldset className="facet"><legend>Release year</legend><div className="years"><input inputMode="numeric" aria-label="From year" placeholder="From" defaultValue={q.get('from') ?? ''} key={`f${q.get('from')}`} onBlur={(e) => { if (e.target.value !== (q.get('from') ?? '')) put('from', e.target.value.replace(/\D/g, '').slice(0, 4)); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} /><input inputMode="numeric" aria-label="To year" placeholder="To" defaultValue={q.get('to') ?? ''} key={`t${q.get('to')}`} onBlur={(e) => { if (e.target.value !== (q.get('to') ?? '')) put('to', e.target.value.replace(/\D/g, '').slice(0, 4)); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} /></div></fieldset>
        <fieldset className="facet"><legend>Listing</legend><label><input type="checkbox" checked={!!q.get('meta')} onChange={(e) => put('meta', e.target.checked ? 'review,unmatched,error' : '')} /><span>Needs a match</span></label>
          {me.role === 'admin' && <label><input type="checkbox" checked={status === 'hidden'} onChange={(e) => put('status', e.target.checked ? 'hidden' : '')} /><span>Hidden games</span></label>}</fieldset>
      </aside>
    </div>
  </div>;
}

// ---- A listing ----

/** Trailers first, then screenshots, like a store page. */
function Gallery({ g }: { g: FullGame }) {
  const shots = g.screenshots.length ? g.screenshots : g.art.hero ? [g.art.hero] : [];
  const items: (Trailer | string)[] = [...g.trailers, ...shots];
  const [i, set] = useState(0);
  const [big, zoom] = useState(false);
  // Which item is playing, so moving to another stops it in the same render.
  const [playing, play] = useState(-1);
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => { set(0); }, [g.id]);
  const n = shots.length, t0 = g.trailers.length;
  useEffect(() => {
    if (!big) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'ArrowRight') set((x) => t0 + ((x - t0 + 1) % n)); if (e.key === 'ArrowLeft') set((x) => t0 + ((x - t0 - 1 + n) % n)); };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, [big, n, t0]);
  useEffect(() => { const s = strip.current, c = s?.children[i] as HTMLElement | undefined; if (s && c) s.scrollTo({ left: c.offsetLeft - s.clientWidth / 2 + c.clientWidth / 2, behavior: 'smooth' }); }, [i]);
  if (!items.length) return <div className="gallery"><div className="frame"><Wide g={g} w={900} /></div></div>;
  const it = items[Math.min(i, items.length - 1)];
  return <div className="gallery">
    {typeof it === 'string' ? <button className="frame" onClick={() => zoom(true)} aria-label="Enlarge screenshot"><img src={img(it, 900)} alt={`${g.title}, screenshot ${i - t0 + 1}`} /></button>
      : playing === i && it.source === 'steam' ? <div className="frame"><Player key={it.play} t={it} /></div> : <TrailerThumb t={it} onPlay={() => play(i)} />}
    {items.length > 1 && <div className="strip" ref={strip}>{items.map((x, k) => typeof x === 'string'
      ? <button key={x} className={k === i ? 'on' : ''} onClick={() => set(k)} aria-label={`Screenshot ${k - t0 + 1}`}><img src={img(x, 160)} alt="" loading="lazy" /></button>
      : <button key={x.play} className={`vid${k === i ? ' on' : ''}`} onClick={() => set(k)} aria-label={`Trailer: ${x.title || k + 1}`}>{x.thumb ? <img src={img(x.thumb, 160)} alt="" loading="lazy" /> : <span className="blank" />}<Icon n="play" s={22} /></button>)}</div>}
    {big && typeof it === 'string' && <Dialog title={`${i - t0 + 1} of ${n}`} wide onClose={() => zoom(false)}><img className="zoom" src={it} alt="" onClick={() => set(t0 + ((i - t0 + 1) % n))} /></Dialog>}
  </div>;
}

function Get({ g }: { g: FullGame }) {
  const { transfers } = useApp();
  const [vid, set] = useState(0);
  const [web, setWeb] = useState(false);
  const run = useAction();
  const v: Version | undefined = g.versions.find((x) => x.id === vid) ?? g.versions[0];
  if (!v) return <section className="get"><div><h2>{g.title}</h2><p>This listing has no files.</p></div></section>;
  const t = transfers.find((x) => x.dir === 'down' && x.version_id === v.id && x.state !== 'error');
  const start = () => native ? run.do(() => startGame(g, v)) : v.file_count === 1 && v.kind === 'file' ? (location.href = `/api/v1/versions/${v.id}/files/0`) : setWeb(true);
  return <section className="get">
    <div><h2>Download {g.title}</h2>
      <CheckBadge c={v?.check} />
      {t?.state === 'done' && native && <p className="onhere"><Icon n="check" s={16} />On this {native.platform === 'android' ? 'device' : 'computer'}{t.path && `, in ${t.path}`}. <DeleteLocal t={t} className="link" /></p>}
      {g.versions.length > 1 ? <label>Version <select value={v.id} onChange={(e) => set(+e.target.value)}>{g.versions.map((x) => <option key={x.id} value={x.id}>{x.label} ({bytes(x.size)})</option>)}</select></label> : <p>{v.label}</p>}
      <p className="soft">{v.kind === 'folder' ? `Folder with ${count(v.file_count, 'file')}` : v.name}. Uploaded {ago(v.created_at).toLowerCase()}{v.uploader && ` by ${v.uploader}`}.</p></div>
    <div className="buy"><span>{bytes(v.size)}</span>
      {t?.state === 'done' ? <button className="done" onClick={() => mover.transferAction(t.id, 'open')}>{native?.platform === 'android' ? 'Downloaded' : 'Open folder'}</button>
        : t ? <A to="/transfers" className="btn">{t.state === 'paused' ? 'Paused' : `${Math.floor((t.done / Math.max(1, t.size)) * 100)}% downloaded`}</A>
          : <button className="primary" data-pad-x disabled={run.busy} onClick={start}>Download</button>}</div>
    {web && <Dialog title="Download in the browser" onClose={() => setWeb(false)}><div className="stack"><p>The browser gets the whole folder as one ZIP. It can't resume if the connection drops, so for large games the app is faster and safer.</p></div><footer><A to="/apps" className="btn" onClick={() => setWeb(false)}>Get the app</A><a className="btn primary" href={`/api/v1/versions/${v.id}/archive.zip`} onClick={() => setWeb(false)}>Download ZIP</a></footer></Dialog>}
  </section>;
}

const REASONS: [string, string][] = [['not_owned', "Not the uploader's to share"], ['malware', 'Suspicious or infected files'], ['broken', 'Broken or incomplete'], ['wrong_listing', 'Wrong game or details'], ['duplicate', 'Duplicate'], ['inappropriate', 'Inappropriate'], ['other', 'Something else']];
export const reasonName = (r: string) => REASONS.find((x) => x[0] === r)?.[1] ?? r;

function FlagDialog({ g, onClose }: { g: FullGame; onClose: () => void }) {
  const [reason, set] = useState('broken');
  const [note, setNote] = useState('');
  const run = useAction();
  return <Dialog title={`Flag ${g.title}`} onClose={onClose}><div className="stack"><p>Admins see this and decide what happens to the upload.</p><Field label="Reason"><select value={reason} onChange={(e) => set(e.target.value)}>{REASONS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></Field><Field label="What did you notice?"><textarea rows={4} value={note} onChange={(e) => setNote(e.target.value)} /></Field></div>
    <footer><button onClick={onClose}>Cancel</button><button className="primary" disabled={run.busy} onClick={() => run.do(async () => { await api('POST', `/games/${g.id}/flags`, { reason, note }); onClose(); }, 'Flag sent to the admins')}>Send flag</button></footer></Dialog>;
}

export function GamePage({ id }: { id: string }) {
  const { me } = useApp();
  const { data: g, error, reload, set } = useGet<FullGame>(`/games/${id}`);
  const { data: rel } = useGet<Game[]>(`/games/${id}/related`);
  const [dlg, open] = useState<'' | 'flag' | 'delete' | number>('');
  const run = useAction();
  const pending = g?.meta_state === 'pending';
  useEffect(() => { if (!pending) return; const t = setInterval(reload, 2500); return () => clearInterval(t); }, [pending, reload]);
  const back = useMemo(() => g && (g.art.hero ?? g.screenshots[0]), [g]);
  if (!g) return <Loading error={error} />;
  const facts: [string, React.ReactNode][] = [['Release date', date(g.release_date)], ['Developer', g.developer], ['Publisher', g.publisher], ['Platform', <A to={searchTo({ platform: g.platform })}>{g.platform}</A>]];
  return <article className="game">
    {back && <div className="game-back"><img src={img(back, 960)} alt="" /></div>}
    <div className="wrap">
      <nav className="crumbs" aria-label="Breadcrumb"><A to="/search">All games</A>{g.genres[0] && <A to={searchTo({ genres: g.genres[0] })}>{g.genres[0]}</A>}<span>{g.title}</span></nav>
      <header className="game-head"><h1>{g.title}</h1><div>
        {g.can_edit && <A to={`/game/${g.id}/edit`} className="btn"><Icon n="edit" s={18} />Edit listing</A>}
        {me.role !== 'user' && <button onClick={() => open('flag')}><Icon n="flag" s={18} />Flag</button>}
        {me.role === 'admin' && <Menu label={<Icon n="more" />} className="right dots3"><button onClick={() => run.do(async () => { await api('PUT', `/games/${g.id}/status`, { status: g.status === 'hidden' ? 'active' : 'hidden' }); await reload(); }, g.status === 'hidden' ? 'Listing is visible again' : 'Listing hidden')}>{g.status === 'hidden' ? 'Show to everyone' : 'Hide from everyone'}</button><button onClick={() => open('delete')}>Delete game and files</button></Menu>}
      </div></header>
      {g.status === 'hidden' && <p className="note warn">This listing is hidden. Only admins can see it.</p>}
      {!!g.open_flags && <p className="note warn">{count(g.open_flags, 'open flag')} on this listing. <A to="/moderation">Review</A></p>}
      {pending ? <p className="note">Looking up artwork and details…</p> : ['review', 'unmatched', 'error'].includes(g.meta_state) && <p className="note">{g.meta_note} {g.can_edit && g.meta_state !== 'error' && <A to={`/game/${g.id}/edit?tab=identify`}>Find the right match</A>}</p>}
      <div className="top"><Gallery g={g} /><div className="glance"><Wide g={g} w={460} eager /><p>{g.short_description}</p>
        <dl>{g.rating != null && <div><dt>Rating</dt><dd><b className={g.rating >= 70 ? 'good' : g.rating >= 45 ? 'mid' : 'bad'}>{g.rating}</b> of 100</dd></div>}{facts.filter((f) => f[1]).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}<div><dt>Downloads</dt><dd>{g.downloads.toLocaleString()}</dd></div></dl>
        {g.tags.length > 0 && <><h4>Popular tags for this game</h4><Tags list={g.tags} n={12} /></>}</div></div>
      <MarkBar g={g} set={(mine) => set({ ...g, mine })} />
      <div className="cols"><div>
        <Get g={g} />
        {g.description && <section><h2 className="sec">About this game</h2><Md text={g.description} /></section>}
        <Achievements g={g} />
        {g.requirements && <section><h2 className="sec">System requirements</h2><Md text={g.requirements} /></section>}
        {g.versions.length > 0 && (g.versions.length > 1 || me.role === 'admin') && <section><h2 className="sec">Versions</h2><div className="table stack"><table><tbody>{g.versions.map((v) => <tr key={v.id}><td><b>{v.label}</b><small>{v.name}</small></td><td>{bytes(v.size)}{v.reused ? <small>{bytes(v.reused)} shared with earlier versions</small> : null}</td><td>{ago(v.created_at)}</td><td>{v.uploader}</td>{me.role === 'admin' && <td className="act"><button disabled={run.busy} onClick={() => run.do(async () => { const r = await api('POST', `/versions/${v.id}/verify`); if (!r.ok) throw new Error(`Damaged: ${r.damaged.slice(0, 3).join(', ')}${r.damaged.length > 3 ? ` and ${r.damaged.length - 3} more` : ''}`); }, 'Every file is intact')}>Check files</button><button onClick={() => open(v.id)}>Delete</button></td>}</tr>)}</tbody></table></div></section>}
        <p><A to={`/upload?game=${g.id}`}>Upload another version</A></p>
      </div><aside>
        {g.features.length > 0 && <ul className="feat">{g.features.map((f) => <li key={f}><A to={searchTo({ features: f })}>{f}</A></li>)}</ul>}
        {g.genres.length > 0 && <div className="panel"><h4>Genres</h4><Tags list={g.genres} n={9} /></div>}
        {(g.website || g.links.length > 0) && <div className="panel links"><h4>Links</h4>{g.website && <Ext href={g.website}>Official website</Ext>}{g.links.map(([n, u]) => <Ext key={u} href={u}>{n}</Ext>)}</div>}
        {g.uploader && <p className="soft">Added by {g.uploader}, {ago(g.created_at).toLowerCase()}</p>}
      </aside></div>
      {rel && rel.length > 0 && <section><h2 className="sec">More like this</h2><div className="grid4">{rel.slice(0, 4).map((x) => <A key={x.id} to={`/game/${x.id}`} className="card"><Wide g={x} /><span className="under"><b>{x.title}</b><small>{x.platform}</small></span></A>)}</div></section>}
    </div>
    {dlg === 'flag' && <FlagDialog g={g} onClose={() => { open(''); void reload(); }} />}
    {dlg === 'delete' && <Confirm title={`Delete ${g.title}?`} yes="Delete game and files" danger onClose={() => open('')} onYes={async () => { await api('DELETE', `/games/${g.id}`); go('/', true); }}><p>This removes the listing and {bytes(g.size)} of files from the server for good.</p></Confirm>}
    {typeof dlg === 'number' && <Confirm title="Delete this version?" yes="Delete version" danger onClose={() => open('')} onYes={async () => { await api('DELETE', `/versions/${dlg}`); await reload(); }}><p>Its files are removed from the server for good. The listing stays.</p></Confirm>}
  </article>;
}
