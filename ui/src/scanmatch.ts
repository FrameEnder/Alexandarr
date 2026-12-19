// Finding games that are already on a device, from the server's fingerprints. No browser imports.

export interface Fingerprints {
  chunk: number;
  versions: Record<string, { game_id: number; title: string; label: string; kind: string; platform: string; files: number }>;
  /** Stored files: version, index, path, size, first chunk hash, hash of all chunk hashes. */
  files: { v: number; i: number; p: string; s: number; f: string; w: string }[];
  /** ROMs inside archives: version, index, name, size, SHA-1. */
  inner: { v: number; i: number; p: string; s: number; h: string }[];
}
/** What the app needs to look for: sizes with their first-chunk hashes, and sizes to SHA-1. */
export interface Probe { chunk: number; sizes: [number, string[]][]; inner: number[] }
/** A file on the device whose size and first chunk matched, with its full fingerprint. */
export interface Found { path: string; size: number; whole?: string; sha1?: string }
export interface Match { version_id: number; game_id: number; title: string; label: string; platform: string; path: string; size: number; how: 'file' | 'folder' | 'archive' }

export function probe(x: Fingerprints): Probe {
  const by = new Map<number, Set<string>>();
  for (const f of x.files) { if (!by.has(f.s)) by.set(f.s, new Set()); by.get(f.s)!.add(f.f); }
  return { chunk: x.chunk, sizes: [...by].map(([s, h]) => [s, [...h]]), inner: [...new Set(x.inner.map((i) => i.s))] };
}

const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase();

/** Versions found complete on the device. A game can be found in more than one place. */
export function matchFound(x: Fingerprints, found: Found[]): Match[] {
  const byWhole = new Map<string, Fingerprints['files']>();
  for (const f of x.files) byWhole.set(f.w, [...(byWhole.get(f.w) ?? []), f]);
  const need = new Map<number, number>(), size = new Map<number, number>();
  for (const f of x.files) { need.set(f.v, (need.get(f.v) ?? 0) + 1); size.set(f.v, (size.get(f.v) ?? 0) + f.s); }
  const out = new Map<string, Match>();
  const add = (v: number, path: string, how: Match['how'], bytes?: number) => {
    const ver = x.versions[v];
    if (!ver) return;
    out.set(`${v}\n${norm(path)}`, { version_id: v, game_id: ver.game_id, title: ver.title, label: ver.label, platform: ver.platform, path, size: bytes ?? size.get(v) ?? 0, how });
  };
  // Folders: every file of the version, each at its own place under one folder.
  const parts = new Map<string, Set<number>>();
  for (const l of found) {
    if (!l.whole) continue;
    for (const f of byWhole.get(l.whole) ?? []) {
      if (f.s !== l.size) continue;
      if (need.get(f.v) === 1) { add(f.v, l.path, 'file'); continue; }
      const rel = norm(f.p), local = norm(l.path);
      if (!local.endsWith(`/${rel}`)) continue;
      const root = l.path.slice(0, l.path.length - rel.length - 1);
      const k = `${f.v}\n${root}`;
      if (!parts.has(k)) parts.set(k, new Set());
      parts.get(k)!.add(f.i);
    }
  }
  for (const [k, got] of parts) { const [v, root] = k.split('\n'); if (got.size === need.get(+v)) add(+v, root, 'folder'); }
  // A ROM that the server keeps inside an archive.
  for (const l of found) {
    if (!l.sha1) continue;
    for (const i of x.inner) if (i.s === l.size && i.h === l.sha1.toLowerCase() && x.versions[i.v]?.files === 1) add(i.v, l.path, 'archive', l.size);
  }
  return [...out.values()].sort((a, b) => a.title.localeCompare(b.title) || a.path.localeCompare(b.path));
}
