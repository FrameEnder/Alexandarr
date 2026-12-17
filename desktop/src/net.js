'use strict';
// HTTPS with a pinned certificate. A server that made its own certificate is trusted only by its
// fingerprint, which the person confirmed when they added it.
const http = require('node:http');
const https = require('node:https');
const tls = require('node:tls');
const { Readable } = require('node:stream');

const clean = (f) => f.replace(/[^0-9a-f]/gi, '').toUpperCase();
const agents = new Map();

function agentFor(url, fingerprint, sockets = 16) {
  const key = `${new URL(url).origin}|${fingerprint}|${sockets}`;
  let a = agents.get(key);
  if (a) return a;
  if (url.startsWith('http:')) a = new http.Agent({ keepAlive: true, maxSockets: sockets });
  else {
    a = new https.Agent({ keepAlive: true, maxSockets: sockets, rejectUnauthorized: !fingerprint, minVersion: 'TLSv1.2', maxCachedSessions: fingerprint ? 0 : 100 });
    if (fingerprint) {
      // Check on the raw handshake, before a single byte of the request (and its key) is sent.
      a.createConnection = (o, cb) => {
        const s = tls.connect({ ...o, rejectUnauthorized: false, servername: require('node:net').isIP(o.host) ? '' : o.host });
        s.setNoDelay(true);
        s.once('secureConnect', () => {
          if (clean(s.getPeerCertificate().fingerprint256 || '') === clean(fingerprint)) return cb(null, s);
          s.destroy();
          cb(Object.assign(new Error("The server's certificate has changed. If you didn't replace it, someone may be intercepting the connection. To accept a new certificate, disconnect and add the server again."), { code: 'PIN' }));
        });
        s.once('error', cb);
      };
    }
  }
  agents.set(key, a);
  return a;
}

/** Sends a request and resolves with the response stream. `server` is {url, fingerprint, key}. */
function request(server, method, path, { headers = {}, body, signal, sockets, timeout = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(path, server.url);
    if (u.origin !== new URL(server.url).origin) return reject(new Error('Wrong server address.'));
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, { method, agent: agentFor(server.url, server.fingerprint, sockets), signal, headers: { ...(server.key ? { authorization: `Bearer ${server.key}` } : {}), ...headers, ...(Buffer.isBuffer(body) ? { 'content-length': body.length } : {}) } }, resolve);
    req.setTimeout(timeout, () => req.destroy(Object.assign(new Error('The server stopped answering.'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    if (body instanceof Readable) body.on('error', (e) => req.destroy(e)).pipe(req);
    else req.end(body);
  });
}

async function readAll(res, max = 1 << 30) {
  const parts = [];
  let n = 0;
  for await (const c of res) { n += c.length; if (n > max) { res.destroy(); throw new Error('The answer is too large.'); } parts.push(c); }
  return Buffer.concat(parts);
}

/** A JSON call. Errors carry `status` and `code`. */
async function call(server, method, path, body, opts = {}) {
  const raw = Buffer.isBuffer(body);
  const data = body === undefined ? undefined : raw ? body : Buffer.from(JSON.stringify(body));
  const res = await request(server, method, `/api/v1${path}`, { ...opts, body: data, headers: data ? { 'content-type': raw ? 'application/octet-stream' : 'application/json' } : {} });
  const text = (await readAll(res)).toString();
  let v = null;
  try { v = JSON.parse(text); } catch { /* handled below */ }
  if (res.statusCode >= 400 || v === null) throw Object.assign(new Error(v?.error?.message ?? `The server answered ${res.statusCode}.`), { status: res.statusCode, code: v?.error?.code });
  return v;
}

/** Looks at an address: is it Alexandarr, and what certificate does it show? */
async function probe(input) {
  let t = input.trim().replace(/\/+$/, '');
  if (!t) throw new Error('Enter the server address.');
  const tries = /^https?:\/\//i.test(t) ? [t] : [`https://${t}`, `http://${t}`];
  let last;
  for (const url of tries) {
    let origin;
    try { origin = new URL(url).origin; } catch { throw new Error("That address isn't valid."); }
    let fingerprint = '', trusted = false;
    try {
      if (origin.startsWith('https:')) {
        const u = new URL(origin);
        ({ fingerprint, trusted } = await new Promise((ok, no) => {
          const host = u.hostname.replace(/^\[|\]$/g, '');
          const s = tls.connect({ host, port: u.port || 443, servername: require('node:net').isIP(host) ? '' : host, rejectUnauthorized: false, timeout: 8000 }, () => { ok({ fingerprint: s.getPeerCertificate().fingerprint256, trusted: s.authorized }); s.end(); });
          s.on('error', no).on('timeout', () => { s.destroy(); no(new Error('No answer from that address.')); });
        }));
      }
      const info = await call({ url: origin, fingerprint: trusted ? '' : fingerprint }, 'GET', '/server', undefined, { timeout: 8000 });
      if (info.app !== 'alexandarr') throw new Error('not alexandarr');
      return { url: origin, name: info.name, version: info.version, fingerprint, trusted, setup_required: info.setup_required };
    } catch (e) { last = e; }
  }
  if (last?.status || last?.message === 'not alexandarr') throw new Error("Something answered there, but it isn't an Alexandarr server.");
  throw new Error("Couldn't reach a server at that address. Check the address, the port and your network.");
}

module.exports = { request, call, readAll, probe, agentFor };
