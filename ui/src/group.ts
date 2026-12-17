/** Decides which of many files belong together as one game. */
export interface Loose { token: string; name: string; size: number; dir: string }
export interface Bundle { name: string; size: number; items: { token: string; path: string }[]; files: Loose[] }

const JUNK = /\.(txt|nfo|diz|jpe?g|png|gif|webp|bmp|pdf|xml|dat|json|html?|url|ini|db|log|sfv|md5|sha1|torrent|part|crdownload|lnk|sav|srm|state\d*|auto|bak)$/i;
/** Files that list the other files of a disc. */
const INDEX = /\.(cue|gdi|ccd|mds|toc|m3u)$/i;
const TRACK = /\.(bin|raw|wav|img|iso|sub|sbi|ape|flac|ogg|mdf)$/i;
/** Parts of one archive: x.7z.001, x.part2.rar, x.r05, x.z01 */
const PART = /(\.(?:7z|zip|rar|tar|iso|xci|nsp))?(?:\.part\d+\.rar|\.\d{2,3}|\.[rz]\d{2})$/i;
const DISC = /\s*[([](?:dis[ck]|cd|dvd|gd-rom|side|track|tape)\s*[\w-]+(?:\s*of\s*\w+)?[)\]]|[\s_-]+(?:dis[ck]|cd|dvd|track)[\s_-]*\d+$/gi;
const SWITCH = /\[(01[0-9a-f]{14})\]/i;

const strip = (s: string) => s.replace(DISC, '').trim();
const base = (s: string) => s.slice(s.lastIndexOf('/') + 1);
const stemOf = (n: string) => { const i = n.lastIndexOf('.'); return i > 0 ? n.slice(0, i) : n; };

/** Leaves out what usually sits beside ROMs but isn't a game: notes, pictures, saves. */
export const isJunk = (f: Loose) => f.name.startsWith('.') || f.size === 0 || JUNK.test(f.name) || /^readme/i.test(f.name) || /(^|\/)(\.[^/]+|__MACOSX)(\/|$)/.test(f.dir);

/** Extensions that many consoles share. For these the folder's name is the best clue. */
const SHARED = /\.(iso|bin|cue|chd|img|mdf|mds|ccd|gdi|m3u|zip|7z|rar|pkg|pbp|cso|rom|dsk|tap)$/i;
const FOLDERS: [RegExp, string][] = [
  [/^(ps5|playstation5)$/, 'PlayStation 5'], [/^(ps4|playstation4)$/, 'PlayStation 4'], [/^(ps3|playstation3)$/, 'PlayStation 3'], [/^(ps2|playstation2)$/, 'PlayStation 2'], [/^(psx|ps1|ps|playstation1?)$/, 'PlayStation'],
  [/^(psp|playstationportable)$/, 'PlayStation Portable'], [/^(psv|psvita|vita|playstationvita)$/, 'PlayStation Vita'],
  [/^(xboxseries\w*|xsx)$/, 'Xbox Series X|S'], [/^(xboxone|xbone|xb1)$/, 'Xbox One'], [/^(xbox360|x360)$/, 'Xbox 360'], [/^(xbox|ogxbox)$/, 'Xbox'],
  [/^(switch2|nintendoswitch2)$/, 'Nintendo Switch 2'], [/^(switch|nintendoswitch|nsw)$/, 'Nintendo Switch'], [/^(wiiu|nintendowiiu)$/, 'Wii U'], [/^(wii|nintendowii)$/, 'Wii'], [/^(gc|ngc|gamecube|nintendogamecube)$/, 'GameCube'], [/^(n64|nintendo64)$/, 'Nintendo 64'],
  [/^(snes|sfc|superfamicom|supernintendo\w*)$/, 'SNES'], [/^(nes|famicom|nintendoentertainmentsystem)$/, 'NES'], [/^(gba|gameboyadvance)$/, 'Game Boy Advance'], [/^(gbc|gameboycolor)$/, 'Game Boy Color'], [/^(gb|gameboy)$/, 'Game Boy'], [/^(nds|ds|nintendods)$/, 'Nintendo DS'], [/^(3ds|n3ds|nintendo3ds)$/, 'Nintendo 3DS'],
  [/^(dc|dreamcast)$/, 'Dreamcast'], [/^(saturn|segasaturn)$/, 'Saturn'], [/^(segacd|megacd\w*)$/, 'Sega CD'], [/^(megadrive\w*|genesis|md|segagenesis)$/, 'Mega Drive / Genesis'], [/^(mastersystem\w*|sms)$/, 'Master System'], [/^(gamegear|gg)$/, 'Game Gear'],
  [/^(arcade|mame\w*|fbneo|fba)$/, 'Arcade'], [/^(neogeocd)$/, 'Neo Geo CD'], [/^(neogeo)$/, 'Neo Geo'], [/^(3do)$/, '3DO'], [/^(dos|msdos|ibmpc)$/, 'DOS'], [/^(pc|windows|pcgames)$/, 'PC (Windows)'], [/^(msx\w*)$/, 'MSX'], [/^(pce|pcengine|tg16|turbografx16|pcenginecd\w*)$/, 'TurboGrafx-16'],
];
/** "Sony - PlayStation 2", "ps2", "PS2 (USA)" all mean the same folder. Empty when there is no clue. */
export function platformOf(b: Bundle): string {
  if (!SHARED.test(b.files.reduce((x, f) => (f.size > x.size ? f : x)).name)) return '';
  for (const part of b.files[0].dir.split('/').reverse()) {
    const p = part.toLowerCase().replace(/[([].*?[)\]]/g, '');
    for (const t of [p, p.slice(p.lastIndexOf(' - ') + 3)]) {
      const k = t.replace(/[^a-z0-9]/g, '').replace(/^(sony|microsoft|sega)(?=\w)/, '').replace(/(roms?|games|isos?)$/, '');
      const hit = FOLDERS.find(([r]) => r.test(k));
      if (hit) return hit[1];
    }
  }
  return '';
}

export function bundle(name: string, files: Loose[]): Bundle {
  const names = new Set(files.map((f) => f.name.toLowerCase()));
  // Two discs can hold files with the same name. Then their folders are kept.
  const flat = names.size === files.length;
  return { name, size: files.reduce((a, f) => a + f.size, 0), files, items: files.map((f) => ({ token: f.token, path: flat || !f.dir ? f.name : `${f.dir}/${f.name}` })) };
}

export function group(files: Loose[]): Bundle[] {
  const dirs = new Map<string, Loose[]>();
  for (const f of files) { const l = dirs.get(f.dir); if (l) l.push(f); else dirs.set(f.dir, [f]); }
  // A folder holding one disc: a single index file and nothing but tracks.
  const whole = new Map<string, string>();
  for (const [d, l] of dirs) {
    const idx = l.filter((f) => /\.(cue|gdi|ccd|mds|toc)$/i.test(f.name));
    if (d && l.length > 1 && idx.length === 1 && l.every((f) => f === idx[0] || TRACK.test(f.name))) whole.set(d, /^(disc|disk|game|track|image|cd)?\W*\d*$/i.test(stemOf(idx[0].name)) ? base(d) : stemOf(idx[0].name));
  }
  const exes = new Set(files.filter((f) => /\.(exe|sh)$/i.test(f.name)).map((f) => `${f.dir}|${stemOf(f.name).toLowerCase()}`));

  const sets = new Map<string, { name: string; files: Loose[]; linked: boolean }>();
  for (const f of files) {
    let name: string, key: string, linked = false;
    const id = /\.(nsp|xci|nsz|xcz)$/i.test(f.name) ? SWITCH.exec(f.name)?.[1] : undefined;
    const own = whole.get(f.dir);
    if (id) {
      // Switch updates and add-ons have the game's ID with other low digits.
      key = `switch|${(BigInt(`0x${id}`) & ~0x1fffn).toString(16)}`;
      name = stemOf(f.name); linked = true;
    } else if (own !== undefined) {
      name = strip(own); key = `${strip(f.dir)}|${name}`; linked = true;
    } else {
      const part = PART.test(f.name);
      let stem = part ? f.name.replace(PART, '') : stemOf(f.name);
      // GOG's large installers come as setup_x.exe with setup_x-1.bin, setup_x-2.bin
      const gog = /\.bin$/i.test(f.name) && /-\d+[a-z]?$/i.test(stem) ? stem.replace(/-\d+[a-z]?$/i, '') : '';
      if (gog && exes.has(`${f.dir}|${gog.toLowerCase()}`)) { stem = gog; linked = true; }
      name = strip(stem) || stem;
      linked ||= part || name !== stem || INDEX.test(f.name);
      key = `${strip(f.dir)}|${name}`;
    }
    key = key.toLowerCase();
    const s = sets.get(key);
    if (s) { s.files.push(f); s.linked ||= linked; } else sets.set(key, { name, files: [f], linked });
  }
  const out: Bundle[] = [];
  for (const s of sets.values()) {
    if (s.files.length === 1) out.push(bundle(s.files[0].name, s.files));
    // The same name with two extensions is two games, unless something ties them together.
    else if (!s.linked) out.push(...s.files.map((f) => bundle(f.name, [f])));
    else {
      const main = s.files.find((f) => SWITCH.exec(f.name)?.[1].endsWith('000')) ?? s.files.reduce((a, b) => (b.size > a.size ? b : a));
      out.push(bundle(SWITCH.test(main.name) ? stemOf(main.name) : s.name, s.files));
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}
