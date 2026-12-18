// Cloud-save rules shared by the apps. No browser imports, so the tests run in Node.

/** Battery saves and memory paks, by extension. */
export const SAVE_EXT = ['srm', 'sav', 'rtc', 'eep', 'sra', 'fla', 'mpk', 'dsv', 'mcr', 'mcd', 'nv', 'bsv'];
/** Save states: .state, .state1 … .state9, .state.auto. */
export const STATE_EXT = ['state\\d*', 'state\\.auto'];

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A regular expression source for a game's save files: one of its file names, then a save extension. */
export function matcher(names: string[], states: boolean): string | null {
  const n = [...new Set(names.filter(Boolean))];
  if (!n.length) return null;
  return `^(?:${n.map(esc).join('|')})\\.(?:${[...SAVE_EXT, ...(states ? STATE_EXT : [])].join('|')})$`;
}

export interface LocalFile { path: string; size: number; mtime: number; sha: string }
/** The text a set's digest is the SHA-256 of: path and hash per line, sorted. */
export function digestText(files: { path: string; sha: string }[], skip?: (path: string) => boolean): string {
  return files.filter((f) => !skip?.(f.path)).map((f) => `${f.path}\t${f.sha}\n`).sort().join('');
}

export interface Head { rev: number; digest: string }
export interface Seen { rev: number; digest: string }
/**
 * What to do with one set.
 * idle: nothing changed. empty: no saves anywhere. adopt: the files here already match the cloud's.
 * push: only this device changed. pull: only the cloud changed. conflict: both did.
 */
export type Decision = 'idle' | 'empty' | 'adopt' | 'push' | 'pull' | 'conflict';
export function decide(local: { digest: string; count: number }, head: Head | null, last?: Seen): Decision {
  if (!head) return local.count ? 'push' : 'empty';
  if (local.count && local.digest === head.digest) return last?.rev === head.rev && last.digest === local.digest ? 'idle' : 'adopt';
  // Files that disappeared here are never pushed as an empty save.
  if (!local.count) return last?.rev === head.rev ? 'idle' : 'pull';
  if (last?.rev === head.rev) return local.digest === last.digest ? 'idle' : 'push';
  return last && local.digest === last.digest ? 'pull' : 'conflict';
}

/** Splits "key/rest" for game sets, whose files live in several folders. */
export function splitKey(p: string): [string, string] { const i = p.indexOf('/'); return i < 0 ? ['', p] : [p.slice(0, i), p.slice(i + 1)]; }

// ---- Where emulators keep saves ----

export interface Place { id: string; name: string; note: string; paths: string[]; android?: string }
/** Folders that hold one save per game, named after the ROM. */
export const GAME_FOLDERS: Place[] = [
  { id: 'retroarch-saves', name: 'RetroArch saves', note: 'Also what ES-DE, EmuDeck and Batocera use for RetroArch cores.', android: 'RetroArch/saves in internal storage',
    paths: ['~/.config/retroarch/saves', '~/.var/app/org.libretro.RetroArch/config/retroarch/saves', '~/Emulation/saves/retroarch/saves', '~/snap/retroarch/current/.config/retroarch/saves', '%APPDATA%/RetroArch/saves', 'C:/RetroArch-Win64/saves', '/userdata/saves'] },
  { id: 'retroarch-states', name: 'RetroArch save states', note: 'Only synced when save states are turned on.', android: 'RetroArch/states in internal storage',
    paths: ['~/.config/retroarch/states', '~/.var/app/org.libretro.RetroArch/config/retroarch/states', '~/Emulation/saves/retroarch/states', '%APPDATA%/RetroArch/states', 'C:/RetroArch-Win64/states'] },
  { id: 'mgba', name: 'mGBA', note: 'Saves beside the ROM by default; choose the folder if you set one.', paths: [] },
  { id: 'other', name: 'Another folder', note: 'Any folder where save files are named after the game file.', paths: [] },
];
/** Emulators that keep saves their own way: the whole folder is one set. */
export const WHOLE_FOLDERS: Place[] = [
  { id: 'pcsx2', name: 'PCSX2 memory cards', note: 'PlayStation 2', android: 'AetherSX2 or NetherSX2 memcards folder',
    paths: ['~/.config/PCSX2/memcards', '~/.var/app/net.pcsx2.PCSX2/config/PCSX2/memcards', '~/Emulation/saves/pcsx2/saves', '%USERPROFILE%/Documents/PCSX2/memcards'] },
  { id: 'duckstation', name: 'DuckStation memory cards', note: 'PlayStation', android: 'duckstation/memcards in internal storage',
    paths: ['~/.local/share/duckstation/memcards', '~/.var/app/org.duckstation.DuckStation/data/duckstation/memcards', '~/Emulation/saves/duckstation/saves', '%USERPROFILE%/Documents/DuckStation/memcards'] },
  { id: 'dolphin-gc', name: 'Dolphin GameCube saves', note: 'GameCube memory cards and GCI folders', android: 'dolphin-mmjr or Dolphin\u2019s GC folder',
    paths: ['~/.local/share/dolphin-emu/GC', '~/.var/app/org.DolphinEmu.dolphin-emu/data/dolphin-emu/GC', '~/Emulation/saves/dolphin/GC', '%USERPROFILE%/Documents/Dolphin Emulator/GC', '%APPDATA%/Dolphin Emulator/GC'] },
  { id: 'dolphin-wii', name: 'Dolphin Wii saves', note: 'Wii NAND saves', android: 'Dolphin\u2019s Wii/title folder',
    paths: ['~/.local/share/dolphin-emu/Wii/title', '~/.var/app/org.DolphinEmu.dolphin-emu/data/dolphin-emu/Wii/title', '~/Emulation/saves/dolphin/Wii', '%USERPROFILE%/Documents/Dolphin Emulator/Wii/title', '%APPDATA%/Dolphin Emulator/Wii/title'] },
  { id: 'ppsspp', name: 'PPSSPP saves', note: 'PSP', android: 'PSP/SAVEDATA in internal storage',
    paths: ['~/.config/ppsspp/PSP/SAVEDATA', '~/.var/app/org.ppsspp.PPSSPP/config/ppsspp/PSP/SAVEDATA', '~/Emulation/saves/ppsspp/saves', '%USERPROFILE%/Documents/PPSSPP/PSP/SAVEDATA'] },
  { id: 'rpcs3', name: 'RPCS3 saves', note: 'PlayStation 3',
    paths: ['~/.config/rpcs3/dev_hdd0/home/00000001/savedata', '~/.var/app/net.rpcs3.RPCS3/config/rpcs3/dev_hdd0/home/00000001/savedata', '~/Emulation/saves/rpcs3/saves'] },
  { id: 'melonds', name: 'melonDS saves', note: 'Nintendo DS, when it keeps saves in one folder', paths: [] },
  { id: 'other', name: 'Another folder', note: 'Any folder, kept as one set.', paths: [] },
];
