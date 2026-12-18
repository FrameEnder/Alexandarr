import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { img, native } from './api';
import { webMover } from './webmover';
import type { Game, Me, ServerInfo, Transfer } from './types';

export const mover = native ?? webMover;
export interface Ctx { me: Me; server: ServerInfo; transfers: Transfer[]; toast: (m: string, bad?: boolean) => void; signOut: () => void }
export const AppCtx = createContext<Ctx>(null!);
export const useApp = () => useContext(AppCtx);

// ---- Addresses: #/path?query ----
export function parseHash() { const h = location.hash.slice(1) || '/'; const i = h.indexOf('?'); return { path: i < 0 ? h : h.slice(0, i), q: new URLSearchParams(i < 0 ? '' : h.slice(i + 1)) }; }
export function go(to: string, replace = false) { if (replace) { history.replaceState(null, '', `#${to}`); dispatchEvent(new HashChangeEvent('hashchange')); } else location.hash = to; }
export function searchTo(o: Record<string, string>) { return `/search?${new URLSearchParams(o)}`; }
export function useRoute() { const [r, set] = useState(parseHash); useEffect(() => { const f = () => set(parseHash()); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []); return r; }
export function A({ to, ...p }: { to: string } & React.AnchorHTMLAttributes<HTMLAnchorElement>) { return <a href={`#${to}`} {...p} />; }
export function Ext({ href, children }: { href: string; children: ReactNode }) { return <a href={href} target="_blank" rel="noreferrer" onClick={(e) => { if (native) { e.preventDefault(); native.openExternal(href); } }}>{children}</a>; }

const PATHS = {
  search: 'M10 4a6 6 0 1 0 3.9 10.6l4.7 4.7 1.4-1.4-4.7-4.7A6 6 0 0 0 10 4Zm0 2a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z',
  down: 'M11 4h2v8l3-3 1.4 1.4L12 15.8l-5.4-5.4L8 9l3 3V4ZM5 18h14v2H5z',
  up: 'M11 15.8h2v-8l3 3 1.4-1.4L12 4 6.600 9.400 8 10.800l3-3v8ZM5 18h14v2H5z',
  left: 'M15 5.400 13.600 4l-8 8 8 8 1.400-1.400L8.400 12z', right: 'M9 5.400 10.400 4l8 8-8 8L9 18.600 15.600 12z',
  close: 'm6.400 5 5.600 5.600L17.600 5 19 6.400 13.400 12l5.600 5.600-1.400 1.400-5.600-5.600L6.400 19 5 17.600l5.600-5.600L5 6.400z',
  edit: 'M16.500 3.500 20.500 7.500 8.500 19.500H4.500v-4zM6.500 16.300v1.200h1.200l9.900-9.900-1.200-1.200z', flag: 'M5 3h2v1h11l-2 4 2 4H7v9H5z',
  store: 'M4 4h16l1 6a3 3 0 0 1-2 2.800V20H5v-7.200A3 3 0 0 1 3 10zm3 9v5h4v-4h3v4h3v-5a3 3 0 0 1-2.500-1.200 3 3 0 0 1-5 0A3 3 0 0 1 7 13z',
  more: 'M12 4a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm0 6a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm0 6a2 2 0 1 1 0 4 2 2 0 0 1 0-4Z',
  user: 'M12 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8Zm0 10c4.400 0 8 2 8 4.500V20H4v-1.500C4 16 7.600 14 12 14Z',
  shield: 'M12 3 5 6v5c0 4.500 3 8.300 7 10 4-1.700 7-5.500 7-10V6z', dice: 'M5 4h14v16H5zm3.500 3A1.500 1.500 0 1 0 8.500 10 1.500 1.500 0 0 0 8.500 7Zm7 7a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3ZM12 10.500a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3Z',
  grid: 'M4 4h4.500v7H4zm5.800 0h4.500v7H9.800zM15.500 4H20v7h-4.500zM4 13h4.500v7H4zm5.800 0h4.500v7H9.800zm5.700 0H20v7h-4.500z',
  heart: 'M12 20.500S3.500 15.300 3.500 9.300A4.600 4.600 0 0 1 12 6.600a4.600 4.600 0 0 1 8.500 2.700c0 6-8.500 11.200-8.500 11.200Z',
  book: 'M5 3h10a3 3 0 0 1 3 3v15H7a2 2 0 0 1-2-2zm2 14v2h9v-2zm0-12v10h9V6a1 1 0 0 0-1-1z',
  trash: 'M9 3h6l1 2h4v2H4V5h4zM6 8h12l-1 13H7zm3 2v9h2v-9zm4 0v9h2v-9z',
  plus: 'M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z', hide: 'M3.300 2 22 20.700 20.700 22l-3.400-3.400A10.600 10.600 0 0 1 12 20C6 20 2 12 2 12a19 19 0 0 1 4.400-5.300L2 3.300zm5.200 6.100A4 4 0 0 0 14 13.500zM12 4c6 0 10 8 10 8a19 19 0 0 1-2.600 3.700L16 12.300A4 4 0 0 0 11.700 8L9.300 5.600A10 10 0 0 1 12 4Z',
  check: 'm9.500 17.600-5.100-5.100 1.400-1.400 3.700 3.700 8.700-8.700 1.400 1.400z', caret: 'm6 9 6 6 6-6z', pause: 'M7 5h4v14H7zm6 0h4v14h-4z', play: 'M7 4v16l13-8z',
};
export function Icon({ n, s = 20 }: { n: keyof typeof PATHS; s?: number }) { return <svg width={s} height={s} viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d={PATHS[n]} fillRule="evenodd" /></svg>; }

// ---- Artwork, with a fitting stand-in when a kind is missing ----
function NoArt({ g }: { g: Game }) { return <span className="noart" style={{ ['--h' as any]: (g.id * 47) % 60 }}><b>{g.title}</b><i>{g.platform}</i></span>; }
export function Wide({ g, w = 460, eager }: { g: Game; w?: number; eager?: boolean }) {
  const l = eager ? undefined : 'lazy';
  if (g.art.header) return <span className="wide"><img src={img(g.art.header, w)} alt="" loading={l} /></span>;
  const bg = g.art.hero ?? g.screenshots[0];
  if (bg) return <span className="wide"><img src={img(bg, w)} alt="" loading={l} />{g.art.logo ? <img className="over" src={img(g.art.logo, w / 2)} alt="" loading={l} /> : <b className="name">{g.title}</b>}</span>;
  if (g.art.cover) return <span className="wide"><img className="blur" src={img(g.art.cover, 160)} alt="" loading={l} /><img className="fit" src={img(g.art.cover, w / 2)} alt="" loading={l} /></span>;
  return <span className="wide"><NoArt g={g} /></span>;
}
export function Cover({ g, w = 200 }: { g: Game; w?: number }) {
  const u = g.art.cover;
  return <span className="cover">{u ? <img src={img(u, w)} alt="" loading="lazy" /> : g.art.header ? <><img className="blur" src={img(g.art.header, 160)} alt="" /><img className="fit" src={img(g.art.header, w)} alt="" loading="lazy" /></> : <NoArt g={g} />}</span>;
}

export function Md({ text }: { text: string }) {
  const bold = (s: string) => s.split(/\*\*(.+?)\*\*/g).map((x, i) => (i % 2 ? <b key={i}>{x}</b> : x));
  const out: ReactNode[] = [];
  let list: string[] = [], para: string[] = [];
  const flush = () => {
    if (list.length) out.push(<ul key={out.length}>{list.map((l, i) => <li key={i}>{bold(l)}</li>)}</ul>);
    if (para.length) out.push(<p key={out.length}>{para.map((l, i) => <span key={i}>{i > 0 && <br />}{bold(l)}</span>)}</p>);
    list = []; para = [];
  };
  for (const l of text.split('\n')) {
    if (l.startsWith('## ')) { flush(); out.push(<h3 key={out.length}>{l.slice(3)}</h3>); }
    else if (l.startsWith('- ')) { if (para.length) flush(); list.push(l.slice(2)); }
    else if (!l.trim()) flush();
    else { if (list.length) flush(); para.push(l); }
  }
  flush();
  return <div className="md">{out}</div>;
}

export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const r = useRef<HTMLDialogElement>(null);
  useEffect(() => { r.current?.showModal(); }, []);
  return <dialog ref={r} className={wide ? 'dlg big' : 'dlg'} aria-label={title} onCancel={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); onClose(); } }} onMouseDown={(e) => { if (e.target === r.current) onClose(); }}>
    <div className="dlg-in"><header><h2>{title}</h2><button className="ghost" onClick={onClose} aria-label="Close"><Icon n="close" /></button></header>{children}</div>
  </dialog>;
}

export function Confirm({ title, children, yes, danger, onYes, onClose }: { title: string; children: ReactNode; yes: string; danger?: boolean; onYes: () => Promise<unknown> | void; onClose: () => void }) {
  const run = useAction();
  return <Dialog title={title} onClose={onClose}><div className="stack">{children}</div><footer><button onClick={onClose}>Cancel</button><button className={danger ? 'danger' : 'primary'} disabled={run.busy} onClick={() => run.do(async () => { await onYes(); onClose(); })}>{yes}</button></footer></Dialog>;
}

/** Runs something, shows its error as a message, and reports while it is busy. */
export function useAction() {
  const { toast } = useApp();
  const [busy, set] = useState(false);
  return { busy, do: async (f: () => Promise<unknown>, done?: string) => { set(true); try { await f(); if (done) toast(done); } catch (e) { toast((e as Error).message, true); } finally { set(false); } } };
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) { return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>; }
export function Empty({ title, children }: { title: string; children?: ReactNode }) { return <div className="empty"><h2>{title}</h2>{children}</div>; }
export function Loading({ error }: { error?: string }) { return error ? <Empty title="This page couldn't load"><p>{error}</p></Empty> : <div className="loading" role="status" aria-label="Loading" />; }

export function Copy({ text }: { text: string }) {
  const [ok, set] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); } catch { const t = document.createElement('textarea'); t.value = text; document.body.append(t); t.select(); document.execCommand('copy'); t.remove(); }
    set(true); setTimeout(() => set(false), 1500);
  };
  return <div className="copy"><code>{text}</code><button onClick={copy}>{ok ? 'Copied' : 'Copy'}</button></div>;
}

export function Menu({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  const r = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const f = (e: Event) => { if (r.current?.open && !(e.type === 'pointerdown' && r.current.contains(e.target as Node))) r.current.open = false; };
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') f(e); };
    addEventListener('pointerdown', f); addEventListener('hashchange', f); addEventListener('keydown', k);
    return () => { removeEventListener('pointerdown', f); removeEventListener('hashchange', f); removeEventListener('keydown', k); };
  }, []);
  return <details ref={r} className={`menu ${className ?? ''}`}><summary>{label}</summary><div className="pop" onClick={(e) => { if ((e.target as HTMLElement).closest('a,button')) r.current!.open = false; }}>{children}</div></details>;
}
