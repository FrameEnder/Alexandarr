'use strict';
// Runs the transfer engine on its own thread, so hashing never makes the window stutter.
const { parentPort, workerData } = require('node:worker_threads');
const { Engine } = require('./transfers');

let servers = workerData.servers;
const engine = new Engine({ dir: workerData.dir, connections: workerData.connections, getServer: (id) => { const s = servers[id]; if (!s) throw Object.assign(new Error('This transfer belongs to a server that was removed from the app. Add it again to resume.'), { fatal: true }); return s; } });
engine.on('change', (list) => parentPort.postMessage({ event: 'change', list }));
engine.on('done', (d) => parentPort.postMessage({ event: 'done', ...d }));
// Games deleted or moved by hand drop off the list: checked at start and every few minutes.
const recheck = () => engine.recheck().catch(() => {});
setTimeout(recheck, 3000);
setInterval(recheck, 3 * 60 * 1000).unref?.();
parentPort.on('message', async ({ id, fn, args }) => {
  try {
    let v;
    if (fn === 'servers') servers = args[0];
    else if (fn === 'connections') engine.connections = args[0];
    else if (fn === 'next') engine.next();
    else if (fn === 'stop') for (const j of engine.jobs.values()) { if (j.abort) { j.abort.abort(); } }
    else if (['uploadAll', 'download', 'act', 'list', 'link', 'recheck'].includes(fn)) v = await engine[fn](...args);
    parentPort.postMessage({ id, v });
  } catch (e) { parentPort.postMessage({ id, error: e.message }); }
});
