// Recognising platform folders that already exist in the download folder, by their names and by the
// files inside them. No browser imports, so the tests run in Node.
import { BATOCERA, ESDE } from './folders.ts';

/** A folder under the download folder: its path inside it, where it is, and file counts by extension. */
export interface Dir { rel: string; root: string; exts: Record<string, number>; files: number }
export interface Pick { platform: string; rel: string; root: string; why: 'name' | 'files' | 'both' }

// Other names people and tools give platform folders. ES-DE's and Batocera's are added below.
const NAMES: Record<string, string[]> = {
  PlayStation: ['ps1', 'psx', 'psone', 'playstation1', 'duckstation'], 'PlayStation 2': ['ps2', 'pcsx2'], 'PlayStation 3': ['ps3', 'rpcs3'], 'PlayStation 4': ['ps4', 'orbis', 'shadps4'], 'PlayStation 5': ['ps5'],
  'PlayStation Portable': ['psp', 'ppsspp'], 'PlayStation Vita': ['vita', 'psvita', 'psv', 'vita3k'],
  NES: ['famicom', 'fc', 'nintendoentertainmentsystem'], SNES: ['sfc', 'superfamicom', 'supernintendo', 'supernintendoentertainmentsystem'], 'Nintendo 64': ['n64', 'ultra64'],
  GameCube: ['gc', 'gamecube', 'ngc', 'dolphin'], Wii: ['wii'], 'Wii U': ['wiiu', 'cemu'], 'Nintendo Switch': ['switch', 'nsw', 'yuzu', 'ryujinx', 'eden', 'citron', 'sudachi'],
  'Game Boy': ['gb', 'gameboy'], 'Game Boy Color': ['gbc', 'gameboycolor'], 'Game Boy Advance': ['gba', 'gameboyadvance', 'mgba'], 'Nintendo DS': ['nds', 'ds', 'melonds', 'desmume'], 'Nintendo 3DS': ['3ds', 'n3ds', 'citra', 'azahar', 'lime3ds'],
  'Mega Drive / Genesis': ['genesis', 'megadrive', 'md', 'megadrivegenesis', 'genesismegadrive'], 'Master System': ['sms', 'mastersystem'], 'Game Gear': ['gg', 'gamegear'], 'Sega CD': ['segacd', 'megacd'], 'Sega 32X': ['32x', 'sega32x'],
  Saturn: ['saturn'], Dreamcast: ['dreamcast', 'dc', 'flycast'], 'TurboGrafx-16': ['tg16', 'pce', 'pcengine', 'turbografx16', 'turbografx'],
  'PC (Windows)': ['windows', 'pc', 'pcgames', 'win'], DOS: ['dos', 'msdos', 'dosbox'], Arcade: ['arcade', 'mame', 'fbneo', 'fba', 'finalburn'], 'Neo Geo': ['neogeo'],
  'Atari 2600': ['atari2600', 'a2600', '2600'], 'Atari 7800': ['atari7800', '7800'], 'Atari Lynx': ['lynx', 'atarilynx'], Xbox: ['xbox', 'xemu'], 'Xbox 360': ['xbox360', 'x360', 'xenia'],
};
// Extensions that belong to one platform. Disc images (iso, chd, cue, bin) and packages could be anything.
const EXTS: Record<string, string> = {
  gba: 'Game Boy Advance', gb: 'Game Boy', gbc: 'Game Boy Color', nes: 'NES', fds: 'Famicom Disk System', sfc: 'SNES', smc: 'SNES', n64: 'Nintendo 64', z64: 'Nintendo 64', v64: 'Nintendo 64',
  nds: 'Nintendo DS', '3ds': 'Nintendo 3DS', cci: 'Nintendo 3DS', cia: 'Nintendo 3DS', nsp: 'Nintendo Switch', xci: 'Nintendo Switch', nsz: 'Nintendo Switch', wbfs: 'Wii', wad: 'Wii', wua: 'Wii U', wux: 'Wii U',
  md: 'Mega Drive / Genesis', gen: 'Mega Drive / Genesis', smd: 'Mega Drive / Genesis', sms: 'Master System', gg: 'Game Gear', '32x': 'Sega 32X', pce: 'TurboGrafx-16',
  lnx: 'Atari Lynx', a26: 'Atari 2600', a78: 'Atari 7800', ngp: 'Neo Geo Pocket', ngc: 'Neo Geo Pocket Color', ws: 'WonderSwan', wsc: 'WonderSwan Color', vb: 'Virtual Boy', cso: 'PlayStation Portable', vpk: 'PlayStation Vita',
};
const MAKERS = /^(nintendo|sony|sega|microsoft|snk|nec|bandai|atari(?=lynx|jaguar|st))/;
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

/** Folder name (as a slug) to platform, for the platforms the server has. */
function names(platforms: string[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const p of platforms) for (const n of [slug(p), ESDE[p], BATOCERA[p], ...(NAMES[p] ?? [])]) if (n && !m.has(slug(n))) m.set(slug(n), p);
  return m;
}
/** The platform a folder name means, also for No-Intro style names like “Nintendo - Game Boy Advance”. */
export function byName(name: string, m: Map<string, string>): string | undefined {
  const s = slug(name.replace(/\(.*?\)|\[.*?\]/g, ''));
  return m.get(s) ?? m.get(s.replace(MAKERS, '')) ?? m.get(s.replace(/^(roms?|games?)/, '')) ?? m.get(s.replace(/(roms?|games?)$/, ''));
}
/** The platform most of a folder's files belong to, if it's clear. */
export function byFiles(exts: Record<string, number>, platforms: Set<string>): string | undefined {
  const n: Record<string, number> = {};
  let all = 0;
  for (const [e, c] of Object.entries(exts)) { const p = EXTS[e]; if (p) { n[p] = (n[p] ?? 0) + c; all += c; } }
  const [p, c] = Object.entries(n).sort((a, b) => b[1] - a[1])[0] ?? [];
  return p && c >= 2 && c / all >= 0.6 && platforms.has(p) ? p : undefined;
}

/**
 * The best folder for each platform. A folder counts if its name or most of its files say which platform it's
 * for; both together beat either alone, and a shallower folder beats a deeper one. A folder whose name says one
 * platform and whose files say another is left alone.
 */
export function detect(dirs: Dir[], platforms: string[]): Pick[] {
  const m = names(platforms), has = new Set(platforms);
  const best = new Map<string, { pick: Pick; score: number }>();
  for (const d of dirs) {
    const n = byName(d.rel.split('/').pop()!, m), f = byFiles(d.exts, has);
    if (n && f && n !== f) continue;
    const platform = n ?? f;
    if (!platform) continue;
    const why: Pick['why'] = n && f ? 'both' : n ? 'name' : 'files';
    const score = (why === 'both' ? 3 : why === 'name' ? 2 : 1) * 10 - d.rel.split('/').length;
    const was = best.get(platform);
    if (!was || score > was.score) best.set(platform, { pick: { platform, rel: d.rel, root: d.root, why }, score });
  }
  // One folder serves one platform: when two claim it, the stronger keeps it.
  const byRoot = new Map<string, { pick: Pick; score: number }>();
  for (const b of best.values()) { const was = byRoot.get(b.pick.root); if (!was || b.score > was.score) byRoot.set(b.pick.root, b); }
  return [...byRoot.values()].map((b) => b.pick).sort((a, b) => a.platform.localeCompare(b.platform));
}
