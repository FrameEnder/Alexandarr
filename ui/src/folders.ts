// Where downloads go on this device: one folder per platform, named the way a front end or emulator
// setup expects, so a finished download is ready to play.

export interface Folders {
  /** A preset's id, or 'custom' once someone changes a folder. */
  preset: string;
  /** Platform name to its folder, relative to the download folder. Empty means the download folder itself. */
  map: Record<string, string>;
  /** A game that is one file goes straight into its platform folder, not into a folder of its own. */
  flat: boolean;
  /** Platform name to a folder chosen on this device, used instead of the download folder. */
  dirs?: Record<string, { root: string; label: string; /** Set up from a folder found in the download folder. */ auto?: boolean }>;
  /** The download folder that install folders were last looked for in. */
  dirsFrom?: string;
  /** Folders looked through for games that are already here. */
  scan?: { folders: { root: string; label: string }[]; auto: boolean };
}

// ES-DE's system folders. EmuDeck and RetroDECK use the same names.
export const ESDE: Record<string, string> = {
  'PC (Windows)': 'windows', Linux: 'linux', macOS: 'macintosh', DOS: 'dos', Android: 'android',
  PlayStation: 'psx', 'PlayStation 2': 'ps2', 'PlayStation 3': 'ps3', 'PlayStation 4': 'ps4', 'PlayStation 5': 'ps5', 'PlayStation Portable': 'psp', 'PlayStation Vita': 'psvita',
  Xbox: 'xbox', 'Xbox 360': 'xbox360', 'Xbox One': 'xboxone', 'Xbox Series X|S': 'xboxseries',
  NES: 'nes', 'Famicom Disk System': 'fds', SNES: 'snes', 'Nintendo 64': 'n64', GameCube: 'gc', Wii: 'wii', 'Wii U': 'wiiu', 'Nintendo Switch': 'switch', 'Nintendo Switch 2': 'switch2',
  'Game Boy': 'gb', 'Game Boy Color': 'gbc', 'Game Boy Advance': 'gba', 'Nintendo DS': 'nds', 'Nintendo 3DS': 'n3ds', 'Virtual Boy': 'virtualboy',
  'SG-1000': 'sg-1000', 'Master System': 'mastersystem', 'Mega Drive / Genesis': 'megadrive', 'Sega CD': 'segacd', 'Sega 32X': 'sega32x', Saturn: 'saturn', Dreamcast: 'dreamcast', 'Game Gear': 'gamegear',
  'Atari 2600': 'atari2600', 'Atari 5200': 'atari5200', 'Atari 7800': 'atari7800', 'Atari Lynx': 'atarilynx', 'Atari Jaguar': 'atarijaguar', 'Atari ST': 'atarist',
  Arcade: 'arcade', 'Neo Geo': 'neogeo', 'Neo Geo CD': 'neogeocd', 'Neo Geo Pocket': 'ngp', 'Neo Geo Pocket Color': 'ngpc', 'TurboGrafx-16': 'tg16', '3DO': '3do',
  WonderSwan: 'wonderswan', 'WonderSwan Color': 'wonderswancolor', Intellivision: 'intellivision', ColecoVision: 'colecovision', Vectrex: 'vectrex',
  Amiga: 'amiga', 'Amstrad CPC': 'amstradcpc', 'Commodore 64': 'c64', MSX: 'msx', 'ZX Spectrum': 'zxspectrum',
};

// Batocera's folders, also used by Knulli and close to ROCKNIX.
export const BATOCERA: Record<string, string> = {
  ...ESDE, GameCube: 'gamecube', 'Nintendo 3DS': '3ds', 'SG-1000': 'sg1000', 'TurboGrafx-16': 'pcengine', 'Atari Lynx': 'lynx', 'Atari Jaguar': 'jaguar',
  WonderSwan: 'wswan', 'WonderSwan Color': 'wswanc', macOS: 'macos', 'PC (Windows)': 'windows', 'Nintendo Switch 2': 'switch',
};

export const PRESETS: { id: string; name: string; note: string; map: (p: string) => string; flat: boolean }[] = [
  { id: 'none', name: 'One folder for everything', note: 'Each game in its own folder, all in the download folder.', map: () => '', flat: false },
  { id: 'esde', name: 'ES-DE, EmuDeck or RetroDECK', note: 'Folders like gba, snes and psx, the names ES-DE looks for. Point ES-DE’s ROM directory at the download folder.', map: (p) => ESDE[p] ?? slug(p), flat: true },
  { id: 'batocera', name: 'Batocera, Knulli or ROCKNIX', note: 'Their folder names, such as gamecube, pcengine and lynx.', map: (p) => BATOCERA[p] ?? slug(p), flat: true },
  { id: 'names', name: 'Platform names', note: 'Folders named in full, such as “Game Boy Advance”. Handy for standalone emulators and Steam.', map: (p) => p.replace(/[<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim(), flat: false },
];

function slug(p: string) { return p.toLowerCase().replace(/[^a-z0-9]+/g, ''); }

export function presetFolders(id: string, platforms: string[]): Folders {
  const p = PRESETS.find((x) => x.id === id) ?? PRESETS[0];
  return { preset: p.id, map: Object.fromEntries(platforms.map((x) => [x, p.map(x)])), flat: p.flat };
}

/** The folder a platform's games go to under these settings. */
/** Platforms whose games are programs with their own folders, never loose files: PC, DOS, ScummVM and the like. */
export const isPC = (platform: string) => /\b(pc(?![\s-]*(engine|fx|\d))|windows|win32|win64|dos|ms-dos|linux|mac|macos|os x|steam|gog|scummvm|flash)\b/i.test(platform);

export function folderFor(f: Folders | null | undefined, platform: string): string {
  if (!f || f.preset === 'none') return '';
  if (platform in f.map) return f.map[platform];
  return PRESETS.find((x) => x.id === f.preset)?.map(platform) ?? '';
}
