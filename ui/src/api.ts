import { useCallback, useEffect, useRef, useState } from 'react';
import type { Native } from './types';

export const native: Native | undefined = window.alexandarr;

export class ApiError extends Error { constructor(public status: number, public code: string, message: string) { super(message); } }

async function toBase64(b: Blob): Promise<string> {
  const s = await new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result as string); r.onerror = () => no(r.error); r.readAsDataURL(b); });
  return s.slice(s.indexOf(',') + 1);
}

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const raw = body instanceof Blob;
  let status: number, text: string;
  try {
    if (native?.request) {
      const r = await native.request(method, `/api/v1${path}`, body === undefined ? null : raw ? await toBase64(body) : JSON.stringify(body), raw);
      status = r.status; text = r.body;
    } else {
      const r = await fetch(`/api/v1${path}`, {
        method, headers: { 'x-alexandarr': '1', ...(body !== undefined && !raw ? { 'content-type': 'application/json' } : {}) },
        body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
      });
      status = r.status; text = await r.text();
    }
  } catch {
    throw new ApiError(0, 'offline', "The server isn't answering. Check that it's running and that this device can reach it.");
  }
  let v: any = null;
  try { v = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (status >= 400 || status === 0) {
    if (status === 401 && path !== '/auth/login') window.dispatchEvent(new Event('signed-out'));
    throw new ApiError(status, v?.error?.code ?? 'error', v?.error?.message ?? `The server answered with an error (${status}).`);
  }
  return v as T;
}

const cache = new Map<string, unknown>();
export const clearCache = () => cache.clear();

/** Loads a GET address. Shows the last answer at once when going back to a page, then refreshes it. */
export function useGet<T>(path: string | null): { data: T | undefined; error: string; reload: () => Promise<void>; set: (v: T) => void } {
  const [, draw] = useState(0);
  const [error, setError] = useState('');
  const now = useRef(path);
  now.current = path;
  const reload = useCallback(async () => {
    if (!path) return;
    try { const v = await api<T>('GET', path); cache.set(path, v); if (now.current === path) { setError(''); draw((n) => n + 1); } }
    catch (e) { if (now.current === path) setError((e as Error).message); }
  }, [path]);
  useEffect(() => { setError(''); void reload(); }, [reload]);
  const set = useCallback((v: T) => { if (path) { cache.set(path, v); draw((n) => n + 1); } }, [path]);
  return { data: path ? (cache.get(path) as T | undefined) : undefined, error, reload, set };
}

export const img = (u: string | null | undefined, w: number) => (u ? `${u}?w=${Math.round(w * Math.min(2, window.devicePixelRatio || 1))}` : undefined);
export const preview = (u: string) => `/api/v1/art-preview?url=${encodeURIComponent(u)}`;

export function bytes(n: number): string {
  if (n < 1000) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1000; i++; } while (n >= 999.5 && i < 3);
  return `${n >= 100 ? n.toFixed(0) : n.toFixed(1)} ${u[i]}`;
}
export function date(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y) return '';
  if (!m) return String(y);
  return new Date(Date.UTC(y, m - 1, d || 1)).toLocaleDateString(undefined, { timeZone: 'UTC', year: 'numeric', month: 'short', ...(d ? { day: 'numeric' } : {}) });
}
export function ago(t: number | null): string {
  if (!t) return 'Never';
  const s = Date.now() / 1000 - t;
  if (s < 90) return 'Just now';
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  if (s < 30 * 86400) return `${Math.round(s / 86400)} days ago`;
  return new Date(t * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}
export function left(t: { size: number; done: number; rate: number }): string {
  if (t.rate < 1) return '';
  const s = (t.size - t.done) / t.rate;
  if (s < 60) return `${Math.ceil(s)} s left`;
  if (s < 3600) return `${Math.ceil(s / 60)} min left`;
  return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min left`;
}
export const count = (n: number, one: string, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;
