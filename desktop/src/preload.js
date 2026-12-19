'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const fns = ['servers', 'probe', 'connect', 'useServer', 'forgetServer', 'pick', 'startUploads', 'startDownload', 'transfers', 'transferAction', 'settings', 'setSettings', 'pickDownloadDir', 'checkUpdate', 'installUpdate', 'pickSaveFolder', 'saveFolderHints', 'useSaveFolder', 'saveList', 'saveRead', 'saveWrite', 'ludusavi', 'pickFolder', 'scanFiles', 'cancelScan', 'linkLocal', 'listFolders', 'recheckLocal'];
const on = (ch) => (cb) => { const f = (_e, v) => cb(v); ipcRenderer.on(ch, f); return () => ipcRenderer.removeListener(ch, f); };
const info = ipcRenderer.sendSync('info');
contextBridge.exposeInMainWorld('alexandarr', {
  platform: info.platform, version: info.version,
  ...Object.fromEntries(fns.map((f) => [f, async (...a) => { const r = await ipcRenderer.invoke('call', f, a); if (r.error) throw new Error(r.error); return r.value; }])),
  onTransfers: on('transfers'), onScan: on('scan'), onUpdateProgress: on('update-progress'),
  openExternal: (u) => void ipcRenderer.invoke('call', 'openExternal', [String(u)]),
});
