import { native } from './api';
import { folderFor, presetFolders } from './folders';
import { detect, type Pick } from './platformdirs';
import type { ClientSettings } from './types';

const join = (base: string, rel: string) => {
  const sep = base.includes('\\') && !base.includes('/') ? '\\' : '/';
  return base ? `${base.replace(/[\\/]+$/, '')}${sep}${rel.replace(/\//g, sep)}` : rel;
};

/**
 * Looks at the download folder for platform folders (gba, “Nintendo - GameCube”, a folder full of .nsp files)
 * and makes them the install folders of platforms that have none. Runs once per download folder unless forced;
 * when the download folder changes, the folders it set up from the old one go first.
 */
export async function autoPlatformDirs(platforms: string[], force = false): Promise<{ added: Pick[]; s: ClientSettings } | null> {
  if (!native?.listFolders || native.screen === 'bottom') return null;
  const s = await native.settings();
  if (!s.downloadDir) return null;
  const plats = platforms.filter((p) => p !== 'Other');
  const f = s.folders ?? presetFolders('none', plats);
  if (!force && f.dirsFrom === s.downloadDir) return null;
  const moved = f.dirsFrom !== undefined && f.dirsFrom !== s.downloadDir;
  const dirs = Object.fromEntries(Object.entries(f.dirs ?? {}).filter(([, d]) => !(d.auto && moved)));
  const added: Pick[] = [];
  for (const p of detect(await native.listFolders(), plats)) {
    if (dirs[p.platform]) continue;
    // The folder setting above already sends this platform's games there.
    if (folderFor(f, p.platform).toLowerCase() === p.rel.toLowerCase()) continue;
    dirs[p.platform] = { root: p.root, label: join(s.downloadDir, p.rel), auto: true };
    added.push(p);
  }
  return { added, s: await native.setSettings({ folders: { ...f, dirs, dirsFrom: s.downloadDir } }) };
}

export const foundText = (added: Pick[]) => added.length === 1 ? `${added[0].platform} games go to its folder ${added[0].rel} from now on` : `Found folders for ${added.length} platforms in the download folder: ${added.map((p) => p.platform).join(', ')}`;
