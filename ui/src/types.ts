export type Role = 'admin' | 'mod' | 'user';
export interface Me { id: number; username: string; role: Role; created_at: number; session: boolean; ra_user?: string | null; ra_enabled?: boolean }
export interface Art { cover: string | null; hero: string | null; logo: string | null; header: string | null }
export type ArtKind = keyof Art | 'screenshots';
export interface Game {
  id: number; title: string; platform: string; short_description: string; release_date: string; developer: string; publisher: string;
  genres: string[]; tags: string[]; art: Art; screenshots: string[]; rating: number | null; size: number; downloads: number; status: string; meta_state: string; created_at: number;
  /** Present on recommendations: why this game was picked. */
  reason?: { text: string; tags: string[] };
}
export interface Trailer { source: 'steam' | 'youtube'; src: string; title: string; thumb: string | null; play: string }
export interface Mine { favorite: boolean; played: boolean; ignored: boolean; downloaded: boolean; collections: number[] }
export type MarkKind = 'favorite' | 'played' | 'ignored';
export interface Collection { id: number; name: string; count: number; updated_at: number; games: Game[] }
export interface Library { counts: Record<MarkKind | 'downloaded', number>; collections: Collection[] }
export interface Shelf { id: number; title: string; note: string; rule: Record<string, string> | null; games: Game[] }
/** How a version compares with the No-Intro and Redump lists. */
export interface Check { state: 'verified' | 'partial' | 'unmatched' | 'unknown' | 'packed' | 'none' | 'pending'; source?: string; name?: string; matched?: number; total?: number }
export interface Version { id: number; label: string; kind: 'file' | 'folder'; name: string; size: number; file_count: number; uploader: string | null; created_at: number; check?: Check; /** Bytes copied from earlier versions instead of uploaded. */ reused?: number }
export interface FullGame extends Game {
  description: string; website: string; requirements: string; links: [string, string][]; features: string[]; locked: string[]; versions: Version[];
  meta_note: string; provider: string | null; provider_id: string | null; uploader: string | null; can_edit: boolean; open_flags?: number; updated_at: number;
  trailers: Trailer[]; mine: Mine; ra?: { id: number; achievements: number; points: number; how: string } | null;
}
export interface Count { name: string; count: number; art?: string | null }
export interface Home { total: number; featured: Game[]; recent: Game[]; popular: Game[]; top_rated: Game[]; for_you: { because: string[]; games: Game[] }; shelves: Shelf[]; genres: Count[]; tags: Count[]; platforms: Count[] }
export interface Page { total: number; page: number; per_page: number; games: Game[]; facets: { tags: Count[]; genres: Count[]; features: Count[]; platforms: Count[] } }
export interface ServerInfo { name: string; version: string; setup_required: boolean; client_repo: string; edit_policy: string; platforms: string[] }

export type TransferState = 'queued' | 'scanning' | 'running' | 'paused' | 'finishing' | 'done' | 'error';
export interface Transfer {
  id: string; dir: 'up' | 'down'; title: string; size: number; done: number; rate: number; state: TransferState; error?: string;
  game_id?: number; version_id?: number; path?: string; at: number;
  /** Found already on the device by a scan, not downloaded by the app. */
  linked?: boolean;
  /** Files of this game that were deleted or moved by hand, out of parts (loose games) or one. */
  missing?: number;
  parts?: number;
}
export interface Picked { token: string; name: string; kind: 'file' | 'folder'; files: number; size: number; /** Folder it was found in, below the chosen one. */ dir: string }
/** files: any number of files. folder: one game folder. each: a folder whose files are separate games. */
export type PickKind = 'files' | 'folder' | 'each';
/** One game to upload. One item goes up as it is; several become a folder called `name`. */
export interface UploadOptions { items: { token: string; path: string }[]; name: string; size: number; title: string; label: string; platform: string; game_id: number | null }
export interface Saved { id: string; url: string; name: string; username: string; fingerprint: string }
export interface Probe { url: string; name: string; version: string; fingerprint: string; trusted: boolean; setup_required: boolean }
export interface ClientSettings { downloadDir: string; connections: number; updateRepo: string; autoCheck: boolean; dual?: boolean; swapScreens?: boolean; secondScreen?: boolean; fullScreen?: boolean; folders?: import('./folders').Folders | null; saves?: import('./saves').SaveConfig | null; deviceName?: string }
export interface UpdateInfo { current: string; latest: string; available: boolean; notes: string; page: string }

/** What moves files. The web page, the desktop app and the Android app each provide one. */
export interface Mover {
  /** Empty when the person cancels. */
  pick(kind: PickKind): Promise<Picked[]>;
  startUploads(list: UploadOptions[]): Promise<void>;
  transfers(): Promise<Transfer[]>;
  onTransfers(cb: (t: Transfer[]) => void): () => void;
  /** delete: a finished download's files are deleted from this device (apps only). */
  transferAction(id: string | string[], action: 'pause' | 'resume' | 'cancel' | 'remove' | 'open' | 'delete'): Promise<void>;
}

/** The extra things an installed app can do. Absent on the web page. */
export interface Native extends Mover {
  platform: 'linux' | 'windows' | 'android';
  /** Android with two screens: which one this page is on. */
  screen?: 'single' | 'top' | 'bottom';
  dualSend?(msg: string): void;
  onDual?(cb: (msg: unknown) => void): () => void;
  version: string;
  /** Android only: its web view can't see the body of a request it intercepts. */
  request?(method: string, path: string, body: string | null, base64: boolean): Promise<{ status: number; body: string }>;
  servers(): Promise<{ current: string | null; list: Saved[] }>;
  probe(url: string): Promise<Probe>;
  connect(o: { url: string; fingerprint: string; apiKey?: string; username?: string; password?: string }): Promise<void>;
  useServer(id: string | null): Promise<void>;
  forgetServer(id: string): Promise<void>;
  /** folder: a subfolder of the download folder. flat: a one-file game goes straight into it. */
  startDownload(o: { version_id: number; game_id: number; title: string; folder?: string; flat?: boolean; /** A chosen install folder, used instead of the download folder. */ dir?: string }): Promise<string>;
  settings(): Promise<ClientSettings>;
  setSettings(s: Partial<ClientSettings>): Promise<ClientSettings>;
  pickDownloadDir(): Promise<ClientSettings>;
  checkUpdate(): Promise<UpdateInfo>;
  installUpdate(): Promise<void>;
  onUpdateProgress(cb: (fraction: number) => void): () => void;
  openExternal(url: string): void;
  // Cloud saves. Folders are read and written only once chosen in the app.
  pickSaveFolder?(title?: string): Promise<{ root: string; label: string } | null>;
  /** The suggested folders that exist on this computer. */
  saveFolderHints?(paths: string[]): Promise<string[]>;
  /** Desktop: use a suggested folder without the picker. */
  useSaveFolder?(path: string): Promise<{ root: string; label: string }>;
  saveList?(roots: { key: string; root: string; match: string | null }[]): Promise<import('./savesync').LocalFile[]>;
  saveRead?(root: string, rel: string): Promise<string>;
  saveWrite?(root: string, rel: string, data: string): Promise<void>;
  /** A folder for downloads or scanning, which the app may then use. */
  pickFolder?(title?: string): Promise<{ root: string; label: string } | null>;
  /** Looks through folders ('computer' on desktop for the usual places) for files with these sizes and first chunks. */
  scanFiles?(job: { roots: string[] | 'computer' } & import('./scanmatch').Probe): Promise<import('./scanmatch').Found[]>;
  cancelScan?(): Promise<void>;
  /** The folders in the download folder, a few levels down, with file counts by extension. */
  listFolders?(): Promise<import('./platformdirs').Dir[]>;
  onScan?(cb: (p: { files: number; found: number; at: string }) => void): () => void;
  /** Marks found games as installed at their paths. */
  /** Checks that finished games are still there; ones deleted by hand drop off the list. */
  recheckLocal?(): Promise<number>;
  linkLocal?(list: { version_id: number; game_id: number; title: string; size: number; path: string; label: string; /** A game of loose files: exactly which, so deleting it touches nothing else. */ files?: string[] }[]): Promise<string[]>;
  /** Desktop: PC game saves through Ludusavi. */
  ludusavi?(op: 'find' | 'list' | 'backup' | 'restore' | 'done', name?: string, files?: { path: string; data: string }[]): Promise<any>;
}
declare global { interface Window { alexandarr?: Native } }
