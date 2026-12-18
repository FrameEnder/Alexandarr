import { useEffect, useState } from 'react';
import { ago, api, img, preview, useGet } from './api';
import { A, Cover, Empty, Field, go, Icon, Loading, useAction, useApp, useRoute, Wide } from './kit';
import type { ArtKind, FullGame, Trailer } from './types';

type Draft = Pick<FullGame, 'title' | 'short_description' | 'description' | 'developer' | 'publisher' | 'release_date' | 'website' | 'requirements' | 'platform' | 'genres' | 'tags' | 'features'>;
const KEYS: (keyof Draft)[] = ['title', 'short_description', 'description', 'developer', 'publisher', 'release_date', 'website', 'requirements', 'platform', 'genres', 'tags', 'features'];
const NAMES: Record<string, string> = { title: 'Title', short_description: 'Short description', description: 'Description', developer: 'Developer', publisher: 'Publisher', release_date: 'Release date', website: 'Website', requirements: 'System requirements', platform: 'Platform', genres: 'Genres', tags: 'Tags', features: 'Features', cover: 'Cover', hero: 'Background', logo: 'Logo', header: 'Banner', screenshots: 'Screenshots', trailers: 'Trailers' };

function Chips({ value, onChange, label }: { value: string[]; onChange: (v: string[]) => void; label: string }) {
  const [t, set] = useState('');
  const add = () => { const n = t.split(',').map((x) => x.trim()).filter((x) => x && !value.some((v) => v.toLowerCase() === x.toLowerCase())); if (n.length) onChange([...value, ...n]); set(''); };
  return <div className="chipbox">{value.map((v) => <button type="button" key={v} onClick={() => onChange(value.filter((x) => x !== v))} aria-label={`Remove ${v}`}>{v}<Icon n="close" s={13} /></button>)}<input value={t} aria-label={`Add to ${label.toLowerCase()}`} placeholder="Type and press Enter" onChange={(e) => set(e.target.value)} onBlur={add} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); } if (e.key === 'Backspace' && !t && value.length) onChange(value.slice(0, -1)); }} /></div>;
}

function Details({ g, set }: { g: FullGame; set: (g: FullGame) => void }) {
  const { server } = useApp();
  const pick = (x: FullGame) => Object.fromEntries(KEYS.map((k) => [k, x[k]])) as unknown as Draft;
  const [d, put] = useState<Draft>(() => pick(g));
  const run = useAction();
  const diff = KEYS.filter((k) => JSON.stringify(d[k]) !== JSON.stringify(g[k]));
  const text = (k: keyof Draft, rows = 0, hint?: string) => <Field label={NAMES[k]} hint={hint}>{rows ? <textarea rows={rows} value={d[k] as string} onChange={(e) => put({ ...d, [k]: e.target.value })} /> : <input value={d[k] as string} onChange={(e) => put({ ...d, [k]: e.target.value })} />}</Field>;
  return <form className="form" onSubmit={(e) => { e.preventDefault(); void run.do(async () => { const n = await api<FullGame>('PATCH', `/games/${g.id}`, Object.fromEntries(diff.map((k) => [k, d[k]]))); set(n); put(pick(n)); }, 'Listing saved'); }}>
    {text('title')}{text('short_description', 3)}{text('description', 14, 'Start a line with ## for a heading or - for a bullet. Put ** around words to make them bold.')}
    <div className="two">{text('developer')}{text('publisher')}{text('release_date', 0, 'YYYY, YYYY-MM or YYYY-MM-DD')}<Field label="Platform"><select value={d.platform} onChange={(e) => put({ ...d, platform: e.target.value })}>{[...new Set([d.platform, ...server.platforms])].map((p) => <option key={p}>{p}</option>)}</select></Field></div>
    {(['genres', 'tags', 'features'] as const).map((k) => <div className="field" key={k}><span>{NAMES[k]}</span><Chips label={NAMES[k]} value={d[k]} onChange={(v) => put((x) => ({ ...x, [k]: v }))} /></div>)}
    {text('website')}{text('requirements', 6)}
    {g.locked.length > 0 && <div className="field"><span>Fields kept as you edited them</span><small>A new lookup leaves these alone. Remove one to let the databases fill it again.</small><div className="chips on">{g.locked.map((l) => <button type="button" key={l} onClick={() => run.do(async () => set(await api('PATCH', `/games/${g.id}`, { locked: g.locked.filter((x) => x !== l) })))}>{NAMES[l] ?? l}<Icon n="close" s={13} /></button>)}</div></div>}
    <footer className="sticky"><button type="button" onClick={() => put(pick(g))} disabled={!diff.length}>Undo changes</button><button className="primary" disabled={!diff.length || run.busy}>Save changes</button></footer>
  </form>;
}

const ART: [ArtKind, string][] = [['cover', 'The upright box art on the shelf.'], ['header', 'The wide picture in lists and search.'], ['hero', 'The large picture behind the listing.'], ['logo', 'The title as a picture with a clear background.'], ['screenshots', 'The gallery on the listing.']];
interface Option { kind: string; url: string; thumb: string; source: string }

function Artwork({ g, set }: { g: FullGame; set: (g: FullGame) => void }) {
  const [kind, pick] = useState<ArtKind>('cover');
  const { data, error } = useGet<Option[]>(`/games/${g.id}/art`);
  const run = useAction();
  const now = kind === 'screenshots' ? null : g.art[kind];
  const upload = () => { const el = document.createElement('input'); el.type = 'file'; el.accept = 'image/png,image/jpeg,image/webp,image/gif'; el.multiple = kind === 'screenshots'; el.onchange = () => run.do(async () => { for (const f of el.files ?? []) set(await api('PUT', `/games/${g.id}/art/${kind}`, f.slice(0, f.size, f.type))); }, 'Artwork saved'); el.click(); };
  const options = (data ?? []).filter((o) => o.kind === (kind === 'screenshots' ? 'hero' : kind));
  return <div className="artwork">
    <div className="tabs">{ART.map(([k]) => <button key={k} aria-selected={k === kind} onClick={() => pick(k)}>{NAMES[k]}</button>)}</div>
    <p className="soft">{ART.find((a) => a[0] === kind)![1]}</p>
    <h3>In use</h3>
    <div className={`opts k-${kind}`}>
      {kind === 'screenshots' ? g.screenshots.map((s) => <figure key={s}><img src={img(s, 300)} alt="" /><button className="x" aria-label="Remove screenshot" onClick={() => run.do(async () => set(await api('PATCH', `/games/${g.id}`, { screenshots: g.screenshots.filter((x) => x !== s) })))}><Icon n="close" s={16} /></button></figure>)
        : now ? <figure><img src={img(now, 400)} alt="" /><button className="x" aria-label="Remove" onClick={() => run.do(async () => set(await api('PATCH', `/games/${g.id}`, { [kind]: null })))}><Icon n="close" s={16} /></button></figure> : <p className="soft">None yet.</p>}
      <button className="addart" disabled={run.busy} onClick={upload}><Icon n="up" s={26} />Upload an image</button>
    </div>
    <h3>From the game databases</h3>
    {!data ? error ? <p>{error}</p> : <Loading /> : options.length ? <div className={`opts k-${kind}`}>{options.map((o) => <button key={o.url} className="opt" disabled={run.busy} onClick={() => run.do(async () => set(await api('POST', `/games/${g.id}/art`, { kind, url: o.url })), 'Artwork saved')}><img src={preview(o.thumb)} alt="" loading="lazy" /><small>{o.source}</small></button>)}</div>
      : <p className="soft">Nothing found for this kind. An admin can add a free SteamGridDB key in Admin, Settings for far more choice.</p>}
  </div>;
}

function Trailers({ g, set }: { g: FullGame; set: (g: FullGame) => void }) {
  const [link, setLink] = useState('');
  const [title, setTitle] = useState('');
  const run = useAction();
  const save = (list: Trailer[], msg?: string) => run.do(async () => set(await api('PATCH', `/games/${g.id}`, { trailers: list.map((t) => ({ source: t.source, src: t.src, title: t.title, thumb: t.thumb ?? '' })) })), msg);
  const move = (i: number, j: number) => { const n = [...g.trailers]; [n[i], n[j]] = [n[j], n[i]]; return save(n); };
  return <div className="stack">
    <p className="soft">Steam trailers play right on the listing. YouTube trailers show their picture and open on YouTube. The first one is shown first.</p>
    {g.trailers.length ? <div className="trailer-list">{g.trailers.map((t, i) => <div key={t.play} className="trow">{t.thumb ? <img src={img(t.thumb, 300)} alt="" /> : <span className="blank" />}
      <span><b>{t.title || 'Untitled trailer'}</b><small>{t.source === 'steam' ? 'Steam' : 'YouTube'}</small></span>
      <span className="act"><button disabled={!i || run.busy} onClick={() => move(i, i - 1)} aria-label="Move earlier"><Icon n="left" s={18} /></button><button disabled={i === g.trailers.length - 1 || run.busy} onClick={() => move(i, i + 1)} aria-label="Move later"><Icon n="right" s={18} /></button><button disabled={run.busy} onClick={() => save(g.trailers.filter((_, k) => k !== i), 'Trailer removed')}>Remove</button></span></div>)}</div>
      : <p>No trailers yet. Refreshing the match finds them on Steam, or on IGDB when an admin has added an IGDB key.</p>}
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void save([...g.trailers, { source: 'youtube', src: link, title, thumb: null, play: '' }], 'Trailer added').then(() => { setLink(''); setTitle(''); }); }}>
      <h3>Add a YouTube trailer</h3>
      <div className="two"><Field label="YouTube link"><input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://www.youtube.com/watch?v=…" /></Field><Field label="Title"><input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="Launch trailer" /></Field></div>
      <p><button className="primary" disabled={!link.trim() || run.busy}>Add trailer</button></p>
    </form>
  </div>;
}

interface Cand { provider: string; id: string; title: string; year: string; thumb: string; score: number }
const PROV: Record<string, string> = { steam: 'Steam', gog: 'GOG', igdb: 'IGDB', rawg: 'RAWG', wikipedia: 'Wikipedia' };

function Identify({ g }: { g: FullGame }) {
  const [q, set] = useState(g.title);
  const [ask, go_] = useState(g.title);
  const [over, setOver] = useState(false);
  const { data, error } = useGet<{ candidates: Cand[]; errors: Record<string, string> }>(`/games/${g.id}/identify?q=${encodeURIComponent(ask)}`);
  const run = useAction();
  return <div className="stack">
    <p>Pick the right game and the listing is filled in from that database.{g.provider && ` Now matched to ${PROV[g.provider] ?? g.provider}.`}</p>
    <form className="inline" onSubmit={(e) => { e.preventDefault(); go_(q); }}><input value={q} onChange={(e) => set(e.target.value)} aria-label="Title to look for" /><button className="primary">Search</button><button type="button" disabled={run.busy} onClick={() => run.do(async () => { await api('POST', `/games/${g.id}/refresh`); go(`/game/${g.id}`); }, 'Looking the game up again')}>Refresh current match</button></form>
    <label className="check"><input type="checkbox" checked={over} onChange={(e) => setOver(e.target.checked)} />Also replace fields that people have edited</label>
    {!data ? error ? <p>{error}</p> : <Loading /> : <>
      <div className="cands">{data.candidates.map((c) => <button key={c.provider + c.id} disabled={run.busy} onClick={() => run.do(async () => { await api('POST', `/games/${g.id}/identify`, { provider: c.provider, id: c.id, replace_edits: over }); go(`/game/${g.id}`); })}>{c.thumb ? <img src={preview(c.thumb)} alt="" loading="lazy" /> : <span className="blank" />}<span><b>{c.title}</b><small>{[PROV[c.provider], c.year].filter(Boolean).join(', ')}</small></span></button>)}</div>
      {!data.candidates.length && <Empty title="No matches"><p>Try the title without its edition or subtitle.</p></Empty>}
      {Object.entries(data.errors).map(([p, e]) => <p className="soft" key={p}>{PROV[p] ?? p} didn't answer: {e}</p>)}</>}
  </div>;
}

function History({ g, set }: { g: FullGame; set: (g: FullGame) => void }) {
  const { data, error, reload } = useGet<{ id: number; at: number; summary: string; by: string | null }[]>(`/games/${g.id}/history`);
  const run = useAction();
  if (!data) return <Loading error={error} />;
  if (!data.length) return <Empty title="No changes yet"><p>Every edit appears here and can be undone.</p></Empty>;
  return <div className="table stack"><table><tbody>{data.map((r) => <tr key={r.id}><td><b>{r.summary}</b></td><td>{r.by ?? 'Deleted account'}</td><td>{ago(r.at)}</td><td className="act"><button disabled={run.busy} onClick={() => run.do(async () => { set(await api('POST', `/games/${g.id}/history/${r.id}/restore`)); await reload(); }, 'Listing restored')}>Go back to before this</button></td></tr>)}</tbody></table></div>;
}

export function EditPage({ id }: { id: string }) {
  const { q } = useRoute();
  const tab = q.get('tab') ?? 'details';
  const { data: g, error, set } = useGet<FullGame>(`/games/${id}`);
  const [seen, mark] = useState(0);
  useEffect(() => { mark((n) => n + 1); }, [tab]);
  if (!g) return <Loading error={error} />;
  const tabs: [string, string][] = [['details', 'Details'], ['artwork', 'Artwork'], ['trailers', 'Trailers'], ['identify', 'Identify'], ['history', 'History']];
  return <div className="wrap edit">
    <nav className="crumbs"><A to={`/game/${g.id}`}>{g.title}</A><span>Edit listing</span></nav>
    <div className="edit-in"><aside><Cover g={g} w={260} /><Wide g={g} w={260} /><A to={`/game/${g.id}`} className="btn">Back to the listing</A></aside>
      <div><div className="tabs main" role="tablist">{tabs.map(([k, n]) => <A key={k} role="tab" aria-selected={k === tab} to={`/game/${g.id}/edit?tab=${k}`}>{n}</A>)}</div>
        {tab === 'details' && <Details key={seen} g={g} set={set} />}{tab === 'artwork' && <Artwork g={g} set={set} />}{tab === 'trailers' && <Trailers g={g} set={set} />}{tab === 'identify' && <Identify g={g} />}{tab === 'history' && <History g={g} set={set} />}</div></div>
  </div>;
}
