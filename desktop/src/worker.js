'use strict';
// Runs the transfer engine on its own thread, so hashing never makes the window stutter.
const { parentPort, workerData } = require('node:worker_threads');
const { Engine } = require('./transfers');

let servers = workerData.servers;
const engine = new Engine({ dir: workerData.dir, connections: workerData.connections, getServer: (id) => { const s = servers[id]; if (!s) throw Object.assign(new Error('This transfer belongs to a server that was removed from the app. Add it again to resume.'), { fatal: true }); return s; } });
engine.on('change', (list) => parentPort.postMessage({ event: 'change', list }));
engine.on('done', (j) => parentPort.postMessage({ event: 'done', title: j.title, dir: j.dir }));
parentPort.on('message', async ({ id, fn, args }) => {
  try {
    let v;
    if (fn === 'servers') servers = args[0];
    else if (fn === 'connections') engine.connections = args[0];
    else if (fn === 'next') engine.next();
    else if (fn === 'stop') for (const j of engine.jobs.values()) { if (j.abort) { j.abort.abort(); } }
    else if (['upload', 'download', 'act', 'list'].includes(fn)) v = await engine[fn](...args);
    parentPort.postMessage({ id, v });
  } catch (e) { parentPort.postMessage({ id, error: e.message }); }
});
