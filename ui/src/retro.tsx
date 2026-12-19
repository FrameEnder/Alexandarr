// Verified dumps, RetroAchievements, and where this device puts each platform's games.
import { useEffect, useRef, useState } from 'react';
import { api, ago, count, date, native, useGet } from './api';
import { A, Empty, Ext, Icon, Loading, useAction, useApp } from './kit';
import { folderFor, type Folders, isPC, PRESETS, presetFolders } from './folders';
import type { Check, ClientSettings, FullGame, Version } from './types';
import { autoPlatformDirs, foundText } from './platformsetup';

// ---- Verified dumps ----

const SOURCE: Record<string, string> = { 'no-intro': 'No-Intro', redump: 'Redump', custom: 'your own list' };

/** How a version compares with the No-Intro and Redump lists, in a line. */
export function CheckBadge({ c }: { c?: Check }) {
  if (!c) return null;
  const src = SOURCE[c.source ?? ''] ?? c.source;
  switch (c.state) {
    case 'verified': return <p className="check ok" title={c.name}><Icon n="shield" s={16} /><span><b>Verified dump.</b> Matches {src}: {c.name}</span></p>;
    case 'partial': return <p className="check part"><Icon n="shield" s={16} /><span><b>Partly verified.</b> {c.matched} of {c.total} files match {src}{c.name ? ` (${c.name})` : ''}.</span></p>;
    case 'unmatched': return <p className="check off"><Icon n="shield" s={16} /><span><b>Not in the No-Intro or Redump lists.</b> It may be a hack, a translation, another revision, or a bad dump.</span></p>;
    case 'packed': return <p className="check soft"><Icon n="shield" s={16} /><span>Packed formats like CHD and RVZ can’t be checked against the dump lists.</span></p>;
    default: return null;
  }
}

// ---- RetroAchievements ----

const TYPE: Record<string, string> = { progression: 'part of the story', win_condition: 'finishes the game', missable: 'can be missed' };

interface Ach { id: number; title: string; description: string; points: number; type: string | null; badge: string; locked: string; earned: string | null; hardcore: string | null; rarity: number | null }
interface AchData { enabled: boolean; game?: { id: number; title: string; console: string; icon: string | null; total: number; points: number; players: number; url: string } | null; achievements?: Ach[]; user?: { username: string; earned: number; hardcore: number; points: number } | null; username?: string | null }

/** The game's achievements, and this person's progress when they've added their RetroAchievements name. */
export function Achievements({ g }: { g: FullGame }) {
  const { data, error } = useGet<AchData>(g.ra ? `/games/${g.id}/achievements` : null);
  const [all, showAll] = useState(false);
  if (!g.ra) return null;
  if (!data) return <section className="ach"><h2 className="sec">Achievements</h2>{error ? <p className="soft">RetroAchievements didn’t answer. Try again later.</p> : <Loading />}</section>;
  if (!data.enabled || !data.game || !data.achievements) return null;
  const { game: ra, achievements: list, user } = data;
  const pct = user && ra.total ? Math.round((user.earned / ra.total) * 100) : 0;
  const shown = all ? list : list.slice(0, 24);
  return <section className="ach">
    <header><h2 className="sec">Achievements</h2><Ext href={ra.url}>RetroAchievements</Ext></header>
    <div className="ach-head">
      {user ? <><div className="ach-sum"><b>{user.earned} of {ra.total} earned</b><span>{user.points} of {ra.points} points{user.hardcore ? `, ${user.hardcore} in hardcore` : ''}</span></div><div className="prog ach-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Achievements earned"><i style={{ width: `${pct}%` }} /></div></>
        : <div className="ach-sum"><b>{count(ra.total, 'achievement')}</b><span>{ra.points} points. {data.username === null || data.username === undefined ? <>Add your RetroAchievements name under <A to="/account">Account</A> to see your progress.</> : ''}</span></div>}
    </div>
    <p className={`check ${g.ra.how === 'hash' ? 'ok' : 'soft'}`}><Icon n={g.ra.how === 'hash' ? 'check' : 'shield'} s={16} /><span>{g.ra.how === 'hash' ? 'Your copy is one RetroAchievements supports, so achievements will unlock.' : 'Found by title. Achievements unlock only with the exact copy RetroAchievements supports; its page lists them.'}</span></p>
    <ul className="ach-list">{shown.map((a) => <li key={a.id} className={a.earned ? 'got' : ''}>
      <img src={a.earned ? a.badge : a.locked} alt="" loading="lazy" width={56} height={56} />
      <div><b>{a.title}</b><span>{a.description}</span><small>{[`${a.points} points`, a.rarity != null && `${a.rarity}% of players`, a.earned && `earned ${date(a.earned.slice(0, 10))}${a.hardcore ? ' in hardcore' : ''}`, TYPE[a.type ?? '']].filter(Boolean).join(', ')}</small></div>
    </li>)}</ul>
    {list.length > shown.length && <p><button onClick={() => showAll(true)}>Show all {list.length}</button></p>}
  </section>;
}

/** Your RetroAchievements name, on the Account page. */
export function RaAccount() {
  const { me } = useApp();
  const [name, set] = useState(me.ra_user ?? '');
  const [profile, setProfile] = useState<{ points: number; picture: string | null } | null>(null);
  const run = useAction();
  const save = (n: string) => run.do(async () => { const r = await api<{ username: string | null; profile?: { points: number; picture: string | null } }>('PUT', '/me/retroachievements', { username: n }); set(r.username ?? ''); setProfile(r.profile ?? null); me.ra_user = r.username; }, n ? 'RetroAchievements name saved' : 'RetroAchievements name removed');
  return <><h2 className="sec">RetroAchievements</h2><div className="panel stack">
    <p className="soft">With your RetroAchievements username, games show which achievements you’ve earned. {!me.ra_enabled && 'An admin needs to add a RetroAchievements key before any game shows achievements.'}</p>
    <form className="field" onSubmit={(e) => { e.preventDefault(); void save(name.trim()); }}><span>Username</span><div className="inline"><input value={name} onChange={(e) => set(e.target.value)} placeholder="Your RetroAchievements name" aria-label="RetroAchievements username" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
      <button disabled={run.busy || name.trim() === (me.ra_user ?? '')}>Save</button>{me.ra_user && <button type="button" onClick={() => save('')}>Remove</button>}</div></form>
    {profile && <p className="ra-who">{profile.picture && <img src={profile.picture} alt="" width={40} height={40} />}<span><b>{name}</b> has {profile.points?.toLocaleString() ?? 0} points.</span></p>}
  </div></>;
}

// ---- Folders by platform, for the apps ----

export function FolderSettings({ s, set }: { s: ClientSettings; set: (s: ClientSettings) => void }) {
  const { server } = useApp();
  const platforms = server.platforms.filter((p) => p !== 'Other');
  const f: Folders = s.folders ?? presetFolders('none', platforms);
  const run = useAction();
  const save = (n: Folders, msg?: string) => run.do(async () => set(await native!.setSettings({ folders: n })), msg);
  const [open, setOpen] = useState(false);
  const ex = folderFor(f, 'Game Boy Advance');
  const where = s.downloadDir || 'the download folder';
  return <div className="field folders"><span>Folders by platform</span>
    <select value={f.preset} onChange={(e) => save(e.target.value === 'custom' ? { ...f, preset: 'custom' } : { ...presetFolders(e.target.value, platforms), dirs: f.dirs, scan: f.scan }, 'Folders saved')} aria-label="How games are sorted into folders">
      {PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}{f.preset === 'custom' && <option value="custom">Your own folders</option>}
    </select>
    <small>{PRESETS.find((p) => p.id === f.preset)?.note ?? 'Folders you set for each platform.'} A Game Boy Advance game goes to <code>{ex ? `${where}/${ex}/` : `${where}/`}</code>{ex && f.flat ? ' as its ROM file.' : ' in a folder of its own.'}{f.flat && ' PC games always get a folder of their own.'}</small>
    {f.preset !== 'none' && <>
      <label className="check"><input type="checkbox" checked={f.flat} onChange={(e) => save({ ...f, flat: e.target.checked }, 'Saved')} />ROMs go straight into their platform folder, loose, for front ends that don’t look inside folders</label>
      <small>A disc game’s .cue, tracks and discs go in side by side, and Delete removes exactly those files. PC games, folder dumps (PS3, Wii U) and games whose file names are already there keep a folder of their own. Readme and checksum files are left out.</small>
      <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}><Icon n={open ? 'up' : 'down'} s={16} />{open ? 'Hide' : 'Change'} the folder for each platform</button>
      {open && <div className="plat-folders">{platforms.map((p) => <label key={p}><span>{p}</span><input defaultValue={folderFor(f, p)} placeholder="Download folder" onBlur={(e) => { const v = e.target.value.trim(); if (v !== folderFor(f, p)) void save({ ...f, preset: 'custom', map: { ...f.map, [p]: v } }); }} /></label>)}</div>}
    </>}
    {native?.pickFolder && <InstallDirs s={s} set={set} f={f} platforms={platforms} save={save} />}
  </div>;
}

/** A folder of its own for any platform, anywhere on the device, such as another drive or an SD card. */
function InstallDirs({ s, set, f, platforms, save }: { s: ClientSettings; set: (s: ClientSettings) => void; f: Folders; platforms: string[]; save: (n: Folders, msg?: string) => Promise<unknown> }) {
  const { toast } = useApp();
  const dirs = f.dirs ?? {};
  const free = platforms.filter((p) => !dirs[p]);
  const [pick, setPick] = useState('');
  const run = useAction();
  // A new download folder: see which platform folders it already has.
  useEffect(() => {
    if (f.dirsFrom === s.downloadDir) return;
    void autoPlatformDirs(platforms).then((r) => { if (r) { set(r.s); if (r.added.length) toast(foundText(r.added)); } }).catch(() => {});
  }, [s.downloadDir]);
  const again = () => run.do(async () => { const r = await autoPlatformDirs(platforms, true); if (r) { set(r.s); toast(r.added.length ? foundText(r.added) : 'No other platform folders in the download folder'); } });
  const choose = (p: string) => run.do(async () => { const r = await native!.pickFolder!(`Choose where ${p} games go`); if (r) { await save({ ...f, dirs: { ...dirs, [p]: { ...r } } }, `${p} games go to ${r.label} now`); setPick(''); } });
  return <div className="field installdirs"><span>Install folders by platform</span>
    <small>Games for these platforms go straight to the folder you choose, instead of the download folder. {f.preset !== 'none' && 'The platform folder name above isn’t added.'}</small>
    {Object.entries(dirs).sort(([a], [b]) => a.localeCompare(b)).map(([p, d]) => <div key={p} className="picked"><span><b>{p}</b><code>{d.label}</code>{d.auto && <small className="soft">Found in the download folder</small>}</span>
      <span className="btns"><button disabled={run.busy} onClick={() => choose(p)}>Change</button><button disabled={run.busy} onClick={() => { const n = { ...dirs }; delete n[p]; void save({ ...f, dirs: n }, `${p} games go to the download folder again`); }}>Remove</button></span></div>)}
    {free.length > 0 && <div className="inline"><select value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Platform"><option value="">Choose a platform</option>{free.map((p) => <option key={p}>{p}</option>)}</select>
      <button disabled={!pick || run.busy} onClick={() => choose(pick)}>Choose its folder</button></div>}
    {native?.listFolders && <div className="btns"><button disabled={run.busy} onClick={again}>Look for platform folders in the download folder</button></div>}
  </div>;
}

// ---- Admin: dump lists ----

interface Dumps { sets: { system: string; source: string; version: string; entries: number; fetched_at: number }[]; counts: Record<string, number>; unmatched: { game_id: number; title: string; platform: string; version_id: number; label: string; state: string }[] }

export function DumpsAdmin() {
  const { data, error, reload } = useGet<Dumps>('/admin/dumps');
  const run = useAction();
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => { const t = setInterval(() => void reload(), 15000); return () => clearInterval(t); }, []);
  if (!data) return <Loading error={error} />;
  const c = data.counts;
  const n = (k: string) => c[k] ?? 0;
  return <div className="stack dumps">
    <p className="lede">Every cartridge and disc game is checked against the No-Intro and Redump lists, which name each known good dump by its checksums. The lists come from the libretro database for the systems in the archive and are fetched again every two weeks.</p>
    <div className="stats">{[['verified', 'Verified'], ['partial', 'Partly verified'], ['unmatched', 'Not in the lists'], ['unknown', 'No list for the system'], ['packed', 'Packed (CHD, RVZ)'], ['pending', 'Still to read']].map(([k, l]) => <div key={k}><span>{l}</span><b>{n(k).toLocaleString()}</b></div>)}</div>
    <div className="btns">
      <button disabled={run.busy} onClick={() => run.do(async () => { await api('POST', '/admin/dumps/refresh'); }, 'Fetching the lists again. Checks follow in the background.')}>Fetch the lists again</button>
      <button disabled={run.busy} onClick={() => file.current?.click()}><Icon n="up" s={18} />Add official lists</button>
      <input ref={file} type="file" hidden accept=".dat,.xml,.zip" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void run.do(async () => { const r = await api<{ added: { system: string; entries: number }[] }>('POST', '/admin/dumps/lists', f); await reload(); return r; }, 'Lists added. Checks follow in the background.'); }} />
    </div>
    <p className="soft">Official lists from No-Intro’s DAT-o-MATIC or redump.org can be added as .dat files or a ZIP of them. They’re used beside the libretro ones.</p>
    {data.unmatched.length > 0 && <><h3>Not in the lists</h3><div className="table stack"><table><tbody>{data.unmatched.map((u) => <tr key={u.version_id}><td><A to={`/game/${u.game_id}`}>{u.title}</A></td><td>{u.platform}{u.label ? `, ${u.label}` : ''}</td><td>{u.state === 'partial' ? 'Some files match' : 'No match'}</td></tr>)}</tbody></table></div></>}
    <h3>Lists</h3>
    {!data.sets.length ? <Empty title="No lists yet"><p>They’re fetched as cartridge and disc games are checked.</p></Empty>
      : <div className="table stack"><table><tbody>{data.sets.map((s) => <tr key={s.system + s.source}><td>{s.system}</td><td>{SOURCE[s.source] ?? s.source}{s.version ? `, ${s.version}` : ''}</td><td>{count(s.entries, 'file')}</td><td>{ago(s.fetched_at)}</td></tr>)}</tbody></table></div>}
  </div>;
}

/** Starts a download in the app, into the platform's folder. */
export async function startGame(g: { id: number; title: string; platform: string }, v: Version) {
  if (!native) return;
  const s = await native.settings().catch(() => null);
  const f = s?.folders ?? null;
  const dir = f?.dirs?.[g.platform]?.root;
  const folder = dir ? '' : folderFor(f, g.platform);
  // ROMs go loose into their platform folder, since many front ends don't look inside folders. The app still
  // keeps a game's folder when its files need it (a .exe, a PS3 or Wii U folder dump, clashing names). PC games
  // always keep theirs, and so does a game with no platform folder to go into.
  const flat = !!f?.flat && !!(dir || folder) && !isPC(g.platform);
  return native.startDownload({ version_id: v.id, game_id: g.id, title: g.title, dir, folder, flat });
}
