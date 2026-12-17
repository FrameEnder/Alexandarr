'use strict';
// Finds releases in any GitHub, Gitea or Forgejo repository.
const net = require('node:net');

const DEFAULT = 'https://github.com/FrameEnder/Alexandarr';

function isPrivate(host) {
  if (host === 'localhost' || /\.(local|lan|home\.arpa|internal|ts\.net)$/.test(host)) return true;
  if (net.isIPv4(host)) { const [a, b] = host.split('.').map(Number); return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b < 32) || (a === 100 && b >= 64 && b < 128); }
  return false;
}

/** "owner/name", or an address with anything after the name, to {origin, owner, name}. */
function parseRepo(text) {
  let t = String(text).trim();
  if (/^[\w.-]+\/[\w.-]+$/.test(t)) t = `https://github.com/${t}`;
  let u;
  try { u = new URL(t); } catch { throw new Error('Enter the full address of a repository, such as https://github.com/owner/name.'); }
  const [owner, name] = u.pathname.split('/').filter(Boolean);
  if (!owner || !name || !/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(name)) throw new Error('That address has no repository in it. It should look like https://github.com/owner/name.');
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isPrivate(u.hostname))) throw new Error('Updates need an https:// address. Plain http:// works only for a server on your own network.');
  return { origin: u.origin, owner, name: name.replace(/\.git$/, '') };
}
const repoUrl = (r) => `${r.origin}/${r.owner}/${r.name}`;

function newer(a, b) {
  const p = (v) => v.replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

async function latest(repo, fetch) {
  const r = parseRepo(repo);
  const api = r.origin === 'https://github.com' ? `https://api.github.com/repos/${r.owner}/${r.name}` : `${r.origin}/api/v1/repos/${r.owner}/${r.name}`;
  const res = await fetch(`${api}/releases/latest`, { headers: { accept: 'application/json', 'user-agent': 'Alexandarr' } });
  if (res.status === 404) throw new Error('That repository has no releases, or it is private.');
  if (res.status === 403 || res.status === 429) throw new Error('The repository is limiting requests right now. Try again in an hour.');
  if (!res.ok) throw new Error(`The repository answered ${res.status}.`);
  const j = await res.json();
  return { version: j.tag_name.replace(/^v/, ''), notes: j.body ?? '', page: `${repoUrl(r)}/releases/tag/${encodeURIComponent(j.tag_name)}`, files: `${repoUrl(r)}/releases/download/${encodeURIComponent(j.tag_name)}/`, assets: (j.assets ?? []).map((a) => a.name) };
}

module.exports = { DEFAULT, parseRepo, repoUrl, newer, latest };
