// Gives the shared interface the same `window.alexandarr` object the desktop app has.
(() => {
  const n = window.AlexNative, wait = new Map(), subs = { transfers: new Set(), progress: new Set(), dual: new Set(), scan: new Set() };
  let seq = 0;
  window.__alx = (id, ok, v) => { const w = wait.get(id); wait.delete(id); if (w) ok ? w[0](v) : w[1](new Error(v)); };
  window.__alxEvent = (ch, v) => subs[ch].forEach((f) => f(v));
  const call = (fn, ...a) => new Promise((ok, no) => { const id = ++seq; wait.set(id, [ok, no, fn === 'request' ? `${a[0]} ${a[1]}` : fn, Date.now()]); n.call(id, fn, JSON.stringify(a)); });
  // What is still waiting for an answer, for diagnosing.
  window.__alxPending = () => [...wait.values()].map((w) => `${w[2]} for ${Math.round((Date.now() - w[3]) / 1000)} s`);
  const on = (ch) => (f) => { subs[ch].add(f); return () => subs[ch].delete(f); };
  const api = { platform: 'android', version: n.version(), onTransfers: on('transfers'), onUpdateProgress: on('progress'), onScan: on('scan'), openExternal: (u) => void call('openExternal', u),
    screen: n.screen(), dualSend: (m) => n.dual(String(m)), onDual: on('dual') };
  for (const f of ['request', 'servers', 'probe', 'connect', 'useServer', 'forgetServer', 'pick', 'startUploads', 'startDownload', 'transfers', 'transferAction', 'settings', 'setSettings', 'pickDownloadDir', 'checkUpdate', 'installUpdate', 'pickSaveFolder', 'saveFolderHints', 'saveList', 'saveRead', 'saveWrite', 'pickFolder', 'scanFiles', 'cancelScan', 'linkLocal', 'listFolders']) api[f] = (...a) => call(f, ...a);
  window.alexandarr = api;
  if (n.insetTop) document.documentElement.style.setProperty('--inset-top', `${n.insetTop()}px`);
})();
