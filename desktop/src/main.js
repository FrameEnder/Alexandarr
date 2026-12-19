'use strict';
const { app, BrowserWindow, dialog, ipcMain, net, Notification, protocol, safeStorage, shell } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const http = require('./net');
const update = require('./update');
const saves = require('./saves');
const { scan: scanDisk, folders: listFolders } = require('./scan');
const { scan, subfolder } = require('./transfers');

if (!app.requestSingleInstanceLock()) app.quit();
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

// ---- What the app remembers ----
const file = () => path.join(app.getPath('userData'), 'config.json');
let cfg;
function load() {
  try { cfg = JSON.parse(fs.readFileSync(file())); } catch { cfg = {}; }
  cfg = { servers: {}, current: null, downloadDir: path.join(app.getPath('downloads'), 'Alexandarr'), connections: 6, updateRepo: update.DEFAULT, autoCheck: true, ...cfg };
}
function save() { fs.mkdirSync(path.dirname(file()), { recursive: true }); fs.writeFileSync(`${file()}.tmp`, JSON.stringify(cfg, null, 2), { mode: 0o600 }); fs.renameSync(`${file()}.tmp`, file()); }
// Keys are kept with the system's keychain where there is one.
const lock = (k) => (safeStorage.isEncryptionAvailable() ? { enc: safeStorage.encryptString(k).toString('base64') } : { raw: k });
const unlock = (s) => { try { return s.enc ? safeStorage.decryptString(Buffer.from(s.enc, 'base64')) : s.raw; } catch { return ''; } };
const reach = (id) => { const s = cfg.servers[id]; return s && { url: s.url, fingerprint: s.fingerprint, key: unlock(s.key) }; };
const reachAll = () => Object.fromEntries(Object.keys(cfg.servers).map((id) => [id, reach(id)]));

// ---- The transfer thread ----
let worker, win, transfers = [], seq = 0, quitting = false;
const waiting = new Map();
const engine = (fn, ...args) => new Promise((ok, no) => { const id = ++seq; waiting.set(id, [ok, no]); worker.postMessage({ id, fn, args }); });
// Game pages belong to one server, so links are kept only for the current one.
const view = (l) => l.map(({ server, ...t }) => (server === cfg.current ? t : { ...t, game_id: undefined, version_id: undefined }));
function startWorker() {
  worker = new Worker(path.join(__dirname, 'worker.js'), { workerData: { dir: path.join(app.getPath('userData'), 'transfers'), servers: reachAll(), connections: cfg.connections } });
  worker.on('message', (m) => {
    if (m.event === 'change') { transfers = m.list; win?.webContents.send('transfers', view(transfers)); const live = transfers.filter((t) => t.state === 'running'); win?.setProgressBar(live.length ? live.reduce((a, t) => a + t.done, 0) / Math.max(1, live.reduce((a, t) => a + t.size, 0)) : -1); return; }
    if (m.event === 'done') { if (!win?.isFocused() && Notification.isSupported()) new Notification(m.count > 1 ? { title: 'Alexandarr', body: `${m.count} ${m.dir === 'up' ? 'uploads' : 'downloads'} finished` } : { title: m.title, body: m.dir === 'up' ? 'Upload finished' : 'Download finished' }).show(); return; }
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (w) m.error ? w[0](Promise.reject(new Error(m.error))) : w[0](m.v);
  });
  void engine('list').then((l) => { transfers = l; }).then(() => engine('next'));
}

// ---- What the page may ask for ----
const picks = new Map();
let scanning = null;
// Save folders are read and written only once the person has chosen them.
const ludDir = () => path.join(app.getPath('userData'), 'ludusavi');
const allow = (root) => { const r = path.resolve(String(root)); cfg.saveRoots = [...new Set([...(cfg.saveRoots ?? []), r])]; save(); return { root: r, label: r }; };
const allowed = (root) => {
  const r = path.resolve(String(root));
  const inDownloads = cfg.downloadDir && r.startsWith(path.resolve(cfg.downloadDir) + path.sep);
  if (!(cfg.saveRoots ?? []).includes(r) && !inDownloads && !r.startsWith(ludDir() + path.sep)) throw new Error('Choose that folder again.');
  return r;
};
let release;
const api = {
  servers: () => ({ current: cfg.current, list: Object.entries(cfg.servers).map(([id, s]) => ({ id, url: s.url, name: s.name, username: s.username, fingerprint: s.fingerprint })) }),
  probe: (url) => http.probe(String(url)),
  async connect({ url, fingerprint, apiKey, username, password }) {
    const origin = new URL(url).origin, fp = String(fingerprint ?? '');
    const at = { url: origin, fingerprint: fp };
    const key = apiKey ? String(apiKey) : (await http.call(at, 'POST', '/auth/login', { username, password, want: 'key', device: os.hostname() })).api_key;
    const me = await http.call({ ...at, key }, 'GET', '/me');
    const info = await http.call(at, 'GET', '/server');
    const id = Object.keys(cfg.servers).find((k) => cfg.servers[k].url === origin && cfg.servers[k].username === me.username) ?? crypto.randomUUID();
    cfg.servers[id] = { url: origin, fingerprint: fp, name: info.name, username: me.username, key: lock(key) };
    cfg.current = id; save();
    await engine('servers', reachAll()); await engine('next');
  },
  async useServer(id) { cfg.current = id && cfg.servers[id] ? id : null; save(); win.webContents.send('transfers', view(transfers)); },
  async forgetServer(id) { delete cfg.servers[id]; if (cfg.current === id) cfg.current = null; save(); await engine('servers', reachAll()); },
  /** 'files': any number of files. 'folder': one game folder. 'each': a folder whose files are separate games. */
  async pick(kind) {
    const dir = kind !== 'files';
    const r = await dialog.showOpenDialog(win, { title: kind === 'files' ? 'Choose files' : kind === 'each' ? 'Choose a folder of ROMs' : 'Choose a game folder', properties: dir ? ['openDirectory', 'showHiddenFiles'] : ['openFile', 'multiSelections', 'showHiddenFiles'] });
    if (r.canceled || !r.filePaths[0]) return [];
    const keep = (source, o) => { const token = crypto.randomUUID(); picks.set(token, source); return { token, ...o }; };
    if (kind === 'folder') { const s = await scan(r.filePaths[0]); return [keep(r.filePaths[0], { name: s.name, kind: 'folder', files: s.files.length, size: s.size, dir: '' })]; }
    const list = dir ? (await scan(r.filePaths[0])).files.map((f) => ({ from: path.join(r.filePaths[0], f.path), rel: f.path, size: f.size })) : await Promise.all(r.filePaths.map(async (p) => ({ from: p, rel: path.basename(p), size: (await fs.promises.stat(p)).size })));
    return list.map((f) => { const i = f.rel.lastIndexOf('/'); return keep(f.from, { name: f.rel.slice(i + 1), kind: 'file', files: 1, size: f.size, dir: i < 0 ? '' : f.rel.slice(0, i) }); });
  },
  async startUploads(list) {
    const from = (t) => { const p = picks.get(t); if (!p) throw new Error('Choose the files or the folder again.'); return p; };
    const jobs = list.map((o) => ({
      server: cfg.current, size: Number(o.size) || 0, title: String(o.title || ''), label: String(o.label || ''), platform: String(o.platform || ''), game_id: o.game_id ?? null,
      source: o.items.length === 1 ? from(o.items[0].token) : { name: String(o.name), items: o.items.map((i) => ({ path: String(i.path), from: from(i.token) })) },
    }));
    picks.clear();
    await engine('uploadAll', jobs);
  },
  // folder: a subfolder of the download folder, such as the platform's folder for ES-DE. flat: a single-file
  // game goes straight into it instead of into a folder of its own.
  startDownload: (o) => engine('download', { server: cfg.current, version_id: Number(o.version_id), game_id: Number(o.game_id), title: String(o.title),
    target: o.dir ? allowed(o.dir) : subfolder(cfg.downloadDir, o.folder), flat: !!o.flat }),
  transfers: () => view(transfers),
  async transferAction(id, action) {
    if (action !== 'open') return engine('act', id, action);
    const t = transfers.find((x) => x.id === id);
    if (!t?.path || !fs.existsSync(t.path)) throw new Error('That folder has been moved or deleted.');
    const e = await shell.openPath(t.path);
    if (e) throw new Error(e);
  },
  settings: () => ({ downloadDir: cfg.downloadDir, connections: cfg.connections, updateRepo: cfg.updateRepo, autoCheck: cfg.autoCheck, fullScreen: !!cfg.fullScreen, folders: cfg.folders ?? null, saves: cfg.saves ?? null, deviceName: os.hostname() }),
  async setSettings(s) {
    if (s.connections !== undefined) { cfg.connections = Math.max(1, Math.min(16, Number(s.connections) || 6)); await engine('connections', cfg.connections); }
    if (s.updateRepo !== undefined) { cfg.updateRepo = update.repoUrl(update.parseRepo(s.updateRepo)); release = undefined; }
    if (s.autoCheck !== undefined) cfg.autoCheck = !!s.autoCheck;
    if (s.fullScreen !== undefined) { cfg.fullScreen = !!s.fullScreen; win?.setFullScreen(cfg.fullScreen); }
    if (s.saves !== undefined) cfg.saves = s.saves && typeof s.saves === 'object' ? JSON.parse(JSON.stringify(s.saves)) : null;
    if (s.folders !== undefined) cfg.folders = s.folders && typeof s.folders === 'object' ? JSON.parse(JSON.stringify(s.folders)) : null;
    save(); return api.settings();
  },
  async pickDownloadDir() { const r = await dialog.showOpenDialog(win, { title: 'Choose where downloads go', defaultPath: cfg.downloadDir, properties: ['openDirectory', 'createDirectory'] }); if (!r.canceled && r.filePaths[0]) { cfg.downloadDir = r.filePaths[0]; save(); } return api.settings(); },
  async checkUpdate() { release = await update.latest(cfg.updateRepo, net.fetch); return { current: app.getVersion(), latest: release.version, available: update.newer(release.version, app.getVersion()), notes: release.notes, page: release.page }; },
  async installUpdate() {
    if (!release) await api.checkUpdate();
    const can = app.isPackaged && (process.platform === 'win32' || process.env.APPIMAGE);
    if (!can) { await shell.openExternal(release.page); return; }
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = false; autoUpdater.autoInstallOnAppQuit = false; autoUpdater.logger = null;
    autoUpdater.setFeedURL({ provider: 'generic', url: release.files });
    autoUpdater.removeAllListeners('download-progress'); autoUpdater.removeAllListeners('error');
    autoUpdater.on('error', () => {}); // the calls below report it
    autoUpdater.on('download-progress', (p) => win?.webContents.send('update-progress', p.percent / 100));
    const r = await autoUpdater.checkForUpdates();
    if (!r?.isUpdateAvailable) throw new Error("That release has no newer version for this system.");
    await autoUpdater.downloadUpdate();
    quitting = true;
    await engine('stop');
    setImmediate(() => autoUpdater.quitAndInstall(false, true));
  },
  async pickSaveFolder(title) {
    const r = await dialog.showOpenDialog(win, { title: String(title || 'Choose a save folder'), properties: ['openDirectory', 'createDirectory', 'showHiddenFiles'] });
    return r.canceled || !r.filePaths[0] ? null : allow(r.filePaths[0]);
  },
  pickFolder(title) { return api.pickSaveFolder(title); },
  async scanFiles(job) {
    scanning?.abort();
    const a = (scanning = new AbortController());
    try {
      const roots = job.roots === 'computer' ? 'computer' : (job.roots ?? []).map(allowed);
      return await scanDisk({ roots, chunk: Number(job.chunk), sizes: job.sizes ?? [], inner: job.inner ?? [] }, (p) => win?.webContents.send('scan', p), a.signal);
    } finally { if (scanning === a) scanning = null; }
  },
  cancelScan() { scanning?.abort(); },
  listFolders: () => listFolders(path.resolve(cfg.downloadDir)),
  recheckLocal: () => engine('recheck'),
  linkLocal: (list) => engine('link', list.map((o) => ({ ...o, server: cfg.current }))),
  saveFolderHints: (paths) => saves.existing((paths ?? []).map(String)),
  useSaveFolder(p) { const [r] = saves.existing([String(p)]); if (!r) throw new Error("That folder isn't on this computer."); return allow(r); },
  saveList: (roots) => saves.list(roots.map((x) => ({ key: String(x.key ?? ''), root: allowed(x.root), match: x.match ? String(x.match) : null }))),
  saveRead: (root, rel) => saves.read(allowed(root), String(rel)),
  saveWrite: (root, rel, data) => saves.write(allowed(root), String(rel), String(data)),
  async ludusavi(op, name, files) {
    if (op === 'find') return { found: !!(await saves.ludusavi()) };
    if (op === 'list') return saves.ludusaviGames();
    if (op === 'backup') return { root: await saves.ludusaviBackup(ludDir(), String(name)) };
    if (op === 'restore') return saves.ludusaviRestore(ludDir(), String(name), files);
    if (op === 'done') { await fs.promises.rm(allowed(name), { recursive: true, force: true }); return; }
    throw new Error('Not allowed.');
  },
  openExternal(u) { if (/^https?:\/\//i.test(u)) return shell.openExternal(u); },
};

const ours = (e) => e.senderFrame && e.senderFrame === win?.webContents.mainFrame && e.senderFrame.url.startsWith('app://ui/');
ipcMain.on('info', (e) => { e.returnValue = { platform: process.platform === 'win32' ? 'windows' : 'linux', version: app.getVersion() }; });
ipcMain.handle('call', async (e, fn, args) => {
  if (!ours(e) || !Object.hasOwn(api, fn)) return { error: 'Not allowed.' };
  try { return { value: await api[fn](...args) }; } catch (x) { return { error: x.message }; }
});

// ---- The page. Its /api requests go to the current server, with the key added here and never in the page. ----
const UI = path.join(__dirname, '..', 'ui');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const CSP = "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
async function serve(req) {
  const u = new URL(req.url);
  if (u.host !== 'ui') return new Response(null, { status: 404 });
  if (u.pathname.startsWith('/api/')) {
    const fail = (status, code, message) => Response.json({ error: { code, message } }, { status });
    const s = reach(cfg.current);
    if (!s) return fail(502, 'no_server', 'No server is chosen.');
    try {
      const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.from(await req.arrayBuffer());
      const r = await http.request(s, req.method, u.pathname + u.search, { body, headers: body?.length ? { 'content-type': req.headers.get('content-type') ?? 'application/octet-stream' } : {}, sockets: 12, timeout: 3600000 });
      const data = await http.readAll(r, 256 << 20);
      const h = { 'content-type': r.headers['content-type'] ?? 'application/octet-stream', 'x-content-type-options': 'nosniff' };
      if (r.headers['cache-control']) h['cache-control'] = r.headers['cache-control'];
      return new Response(data.length ? data : null, { status: r.statusCode, headers: h });
    } catch (e) { return fail(502, e.code === 'PIN' ? 'certificate' : 'offline', e.code === 'PIN' ? e.message : "The server isn't answering. Check that it's running and that this computer can reach it."); }
  }
  const rel = path.normalize(decodeURIComponent(u.pathname)).replace(/^[/\\]+/, '') || 'index.html', full = path.join(UI, rel);
  if (!full.startsWith(UI + path.sep)) return new Response(null, { status: 404 });
  try { return new Response(await fs.promises.readFile(full), { headers: { 'content-type': TYPES[path.extname(full)] ?? 'application/octet-stream', 'content-security-policy': CSP } }); } catch { return new Response(null, { status: 404 }); }
}

function open() {
  win = new BrowserWindow({ width: cfg.width ?? 1320, height: cfg.height ?? 860, minWidth: 380, minHeight: 500, backgroundColor: '#131a2a', title: 'Alexandarr', icon: path.join(__dirname, '..', 'build', 'icon.png'), autoHideMenuBar: true, webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false } });
  win.setMenuBarVisibility(false);
  if (cfg.fullScreen) win.setFullScreen(true);
  win.webContents.on('before-input-event', (e, i) => {
    if (i.type !== 'keyDown' || (i.key !== 'F11' && !(i.key === 'Escape' && win.isFullScreen() && !cfg.fullScreen))) return;
    e.preventDefault();
    win.setFullScreen(i.key === 'F11' ? !win.isFullScreen() : false);
  });
  // Back from a file manager: check that games deleted there drop off the list.
  let checked = 0;
  win.on('focus', () => { if (Date.now() - checked > 10000) { checked = Date.now(); void engine('recheck').catch(() => {}); } });
  win.on('enter-full-screen', () => { cfg.fullScreen = true; save(); });
  win.on('leave-full-screen', () => { cfg.fullScreen = false; save(); });
  win.webContents.setWindowOpenHandler(({ url }) => { api.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://ui/')) { e.preventDefault(); api.openExternal(url); } });
  win.on('close', (e) => {
    const [w, h] = win.getContentSize(); cfg.width = w; cfg.height = h; save();
    const live = transfers.filter((t) => ['queued', 'scanning', 'running', 'finishing'].includes(t.state)).length;
    if (!live || quitting) return;
    if (dialog.showMessageBoxSync(win, { type: 'question', buttons: ['Keep going', 'Quit'], defaultId: 0, cancelId: 0, message: `${live === 1 ? 'A transfer is' : `${live} transfers are`} still running.`, detail: 'If you quit now, it carries on from the same place next time.' }) === 0) e.preventDefault(); else quitting = true;
  });
  win.on('closed', () => { win = null; });
  // ALX_SMOKE: start, check the interface drew something, say so and quit. CI uses it on the built app.
  if (process.env.ALX_SMOKE) win.webContents.once('did-finish-load', () => setTimeout(() => void win.webContents.executeJavaScript('document.getElementById("root")?.children.length ?? 0').then((n) => { console.log(n ? 'ALEXANDARR STARTED' : 'ALEXANDARR EMPTY PAGE'); app.exit(n ? 0 : 1); }), 4000));
  void win.loadURL('app://ui/');
}

if (process.env.ALX_SMOKE) process.on('uncaughtException', (e) => { console.error(e); app.exit(1); });
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
app.on('web-contents-created', (_e, c) => c.session.setPermissionRequestHandler((_w, p, ok) => ok(p === 'clipboard-sanitized-write')));
void app.whenReady().then(() => {
  if (process.platform === 'win32') app.setAppUserModelId('io.github.frameender.alexandarr');
  load();
  fs.rmSync(ludDir(), { recursive: true, force: true });
  protocol.handle('app', serve);
  startWorker();
  open();
});
