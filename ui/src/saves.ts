import { api, ApiError, native } from './api';
import { decide, digestText, matcher, splitKey, type LocalFile } from './savesync';

/** What this device syncs. Kept in the app's settings. */
export interface SaveConfig {
  /** Sync when the app starts, every 10 minutes, and when it comes back to the front. */
  auto: boolean;
  /** Also sync save states for games. */
  states: boolean;
  /** Folders with one save per game, named after the game's file. key matches the same folder on other devices. */
  folders: { key: string; root: string; label: string }[];
  /** Folders kept whole as a named set, such as a memory card folder. */
  links: { name: string; root: string; label: string }[];
  /** PC games backed up with Ludusavi, by its names. */
  ludusavi: string[];
  /** The revision and files each set had when this device last synced, by server and set. */
  seen: Record<string, { rev: number; digest: string }>;
}
export const blankConfig = (): SaveConfig => ({ auto: true, states: false, folders: [], links: [], ludusavi: [], seen: {} });

export interface SetInfo { id: number; kind: 'game' | 'folder' | 'ludusavi'; game_id: number | null; name: string; title: string; head: number | null; digest: string | null; size: number; files: number; device: string | null; saved_at: number | null; revisions: number }
export interface Status { state: 'synced' | 'saved' | 'restored' | 'conflict' | 'error' | 'none' | 'syncing'; at: number; message?: string; files?: number }

const status = new Map<string, Status>();
const subs = new Set<() => void>();
const resolvers = new Map<string, (choice: 'mine' | 'cloud') => Promise<void>>();
let lastRun = 0;
const tell = () => subs.forEach((f) => f());
const put = (k: string, s: Omit<Status, 'at'>) => { status.set(k, { ...s, at: Date.now() / 1000 }); tell(); };
export const saveStatus = (k: string) => status.get(k);
export const lastSync = () => lastRun;
export function onSaveStatus(f: () => void) { subs.add(f); return () => { subs.delete(f); }; }
/** This app can read and write save folders. */
export const canSync = () => !!native?.saveList;
/** Only one screen syncs on its own. */
const syncsAlone = () => canSync() && native!.screen !== 'bottom';

export async function loadConfig(): Promise<SaveConfig> { return { ...blankConfig(), ...((await native?.settings())?.saves ?? {}) }; }
let saving = Promise.resolve();
/** Changes the stored settings one step at a time, so two changes can't undo each other. */
export function changeConfig(f: (c: SaveConfig) => void): Promise<SaveConfig> {
  const p = saving.then(async () => { const c = await loadConfig(); f(c); await native!.setSettings({ saves: c }); return c; });
  saving = p.then(() => undefined, () => undefined);
  return p;
}

async function sha256(text: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** One thing to sync: a game's saves, a whole folder, or a Ludusavi game. */
interface Item {
  key: string; kind: SetInfo['kind']; name: string; game_id?: number; set: SetInfo | null;
  list(): Promise<{ root?: string; files: LocalFile[] }>;
  read(root: string | undefined, path: string): Promise<string>;
  write(files: { path: string; data: string }[]): Promise<void>;
  done?(root?: string): Promise<void>;
  skip?: (p: string) => boolean;
}

async function syncItem(it: Item, c: SaveConfig, server: string, device: string, force?: 'mine' | 'cloud') {
  put(it.key, { state: 'syncing' });
  const { root, files } = await it.list();
  try {
    const digest = await sha256(digestText(files, it.skip));
    const seenKey = (s: SetInfo) => `${server}:${s.id}`;
    const head = it.set?.head ? { rev: it.set.head, digest: it.set.digest ?? '' } : null;
    const last = it.set ? c.seen[seenKey(it.set)] : undefined;
    let d = decide({ digest, count: files.length }, head, last);
    if (force === 'mine') d = 'push';
    if (force === 'cloud') d = 'pull';
    const remember = (s: SetInfo, rev: number, dg: string) => { c.seen[seenKey(s)] = { rev, digest: dg }; };
    if (d === 'empty') return put(it.key, { state: 'none' });
    if (d === 'idle') return put(it.key, { state: 'synced', files: files.length });
    if (d === 'adopt') { remember(it.set!, head!.rev, digest); return put(it.key, { state: 'synced', files: files.length }); }
    const send = async (mode: string) => {
      const set = it.set ?? (it.set = await api<SetInfo>('POST', '/saves', { kind: it.kind, name: it.name, game_id: it.game_id }));
      const data = await Promise.all(files.map(async (f) => ({ path: f.path, data: await it.read(root, f.path) })));
      return api<{ rev: number; set: SetInfo }>('POST', `/saves/${set.id}/revisions`, { base: mode === 'normal' ? set.head : null, digest, device, mode, files: data });
    };
    if (d === 'push') {
      try {
        const r = await send(force === 'mine' ? 'force' : 'normal');
        it.set = r.set; remember(r.set, r.rev, digest);
        resolvers.delete(it.key);
        return put(it.key, { state: 'saved', files: files.length });
      } catch (e) { if (!(e instanceof ApiError && e.code === 'save_conflict')) throw e; d = 'conflict'; }
    }
    if (d === 'conflict') {
      resolvers.set(it.key, (choice) => syncOne(it.key, choice));
      return put(it.key, { state: 'conflict', files: files.length, message: 'This device and the cloud both have newer saves.' });
    }
    // pull: when this device's files would be replaced, they are kept in the cloud first, beside the head.
    if (force === 'cloud' && files.length) await send('aside');
    const set = it.set!;
    const got = await api<{ rev: number; files: { path: string; data: string }[] }>('GET', `/saves/revisions/${set.head}/files`);
    await it.write(got.files);
    const after = await it.list();
    remember(set, got.rev, await sha256(digestText(after.files, it.skip)));
    await it.done?.(after.root);
    resolvers.delete(it.key);
    put(it.key, { state: 'restored', files: got.files.length });
  } finally { await it.done?.(root); }
}

/** The things this device can sync right now, for the current server. */
async function items(c: SaveConfig): Promise<Item[]> {
  const n = native!;
  const games = [...new Set((await n.transfers()).filter((t) => t.dir === 'down' && t.state === 'done' && t.game_id).map((t) => t.game_id!))];
  const plan = await api<{ games: Record<string, { title: string; names: string[]; set: SetInfo | null }>; sets: SetInfo[] }>('POST', '/saves/plan', { games });
  const out: Item[] = [];
  const folders = c.folders.filter((f) => c.states || !f.key.endsWith('-states'));
  for (const [id, g] of Object.entries(plan.games)) {
    const match = matcher(g.names, c.states);
    if (!match || !folders.length) continue;
    out.push({
      key: `g:${id}`, kind: 'game', name: g.title, game_id: +id, set: g.set,
      list: async () => ({ files: await n.saveList!(folders.map((f) => ({ key: f.key, root: f.root, match }))) }),
      read: (_r, p) => { const [k, rel] = splitKey(p); return n.saveRead!(c.folders.find((f) => f.key === k)!.root, rel); },
      // Files for a folder this device doesn't have are left in the cloud.
      write: async (files) => { for (const f of files) { const [k, rel] = splitKey(f.path); const at = c.folders.find((x) => x.key === k); if (at) await n.saveWrite!(at.root, rel, f.data); } },
    });
  }
  for (const l of c.links) {
    out.push({
      key: `f:${l.name.toLowerCase()}`, kind: 'folder', name: l.name, set: plan.sets.find((s) => s.kind === 'folder' && s.name.toLowerCase() === l.name.toLowerCase()) ?? null,
      list: async () => ({ files: await n.saveList!([{ key: '', root: l.root, match: null }]) }),
      read: (_r, p) => n.saveRead!(l.root, p),
      write: async (files) => { for (const f of files) await n.saveWrite!(l.root, f.path, f.data); },
    });
  }
  if (c.ludusavi.length && n.ludusavi) {
    for (const name of c.ludusavi) {
      out.push({
        key: `l:${name.toLowerCase()}`, kind: 'ludusavi', name, set: plan.sets.find((s) => s.kind === 'ludusavi' && s.name.toLowerCase() === name.toLowerCase()) ?? null,
        // Ludusavi writes the time of each backup into mapping.yaml, so it doesn't count as a change.
        skip: (p) => /(^|\/)mapping\.yaml$/i.test(p),
        list: async () => { const { root } = await n.ludusavi!('backup', name); return { root, files: await n.saveList!([{ key: '', root, match: null }]) }; },
        read: (root, p) => n.saveRead!(root!, p),
        write: (files) => n.ludusavi!('restore', name, files),
        done: async (root) => { if (root) await n.ludusavi!('done', root).catch(() => {}); },
      });
    }
  }
  return out;
}

let running: Promise<void> | null = null;
/** Syncs everything this device has set up. Only one pass runs at a time. */
export function syncAll(only?: string): Promise<void> {
  if (running) return running;
  running = (async () => {
    if (!canSync()) return;
    const c = await loadConfig();
    const s = await native!.settings();
    const server = (await native!.servers()).current ?? '';
    for (const it of await items(c)) {
      if (only && it.key !== only) continue;
      try { await syncItem(it, c, server, s.deviceName ?? native!.platform); }
      catch (e) { put(it.key, { state: 'error', message: (e as Error).message }); }
    }
    await changeConfig((x) => { x.seen = { ...x.seen, ...c.seen }; });
    lastRun = Date.now() / 1000; tell();
  })().finally(() => { running = null; });
  return running;
}

async function syncOne(key: string, choice: 'mine' | 'cloud') {
  await running;
  const c = await loadConfig();
  const it = (await items(c)).find((x) => x.key === key);
  if (!it) return;
  const s = await native!.settings();
  try { await syncItem(it, c, (await native!.servers()).current ?? '', s.deviceName ?? native!.platform, choice); }
  catch (e) { put(key, { state: 'error', message: (e as Error).message }); throw e; }
  await changeConfig((x) => { x.seen = { ...x.seen, ...c.seen }; });
}
/** Settles a conflict: keep this device's saves, or take the cloud's (this device's copy is kept in the cloud too). */
export async function resolve(key: string, choice: 'mine' | 'cloud') { const r = resolvers.get(key); if (r) await r(choice); else await syncOne(key, choice); }

let timer = 0;
/** Starts syncing on its own, if the person wants that. */
export function startSaveSync() {
  if (!syncsAlone() || timer) return;
  const tick = () => void loadConfig().then((c) => { if (c.auto && (c.folders.length || c.links.length || c.ludusavi.length)) return syncAll(); }).catch(() => {});
  tick();
  timer = window.setInterval(tick, 10 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() / 1000 - lastRun > 60) tick(); });
}
