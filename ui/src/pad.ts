/** Controller support. One set of buttons for every source: the browser's Gamepad API, keys the
 * Android app forwards, and the keyboard. Moving between things works by where they are on screen. */
import { useSyncExternalStore } from 'react';
import { native } from './api';

export type Btn = 'up' | 'down' | 'left' | 'right' | 'a' | 'b' | 'x' | 'y' | 'lb' | 'rb' | 'lt' | 'rt' | 'start' | 'select';
/** auto: on while a controller is in use, off when the mouse moves. */
export type Mode = 'auto' | 'on' | 'off';

const KEY = 'alx.pad';
const read = (): Mode => { try { const v = localStorage.getItem(KEY); return v === 'on' || v === 'off' ? v : 'auto'; } catch { return 'auto'; } };
let mode = read();
let active = mode === 'on';
const subs = new Set<() => void>();
const tell = () => { document.documentElement.classList.toggle('pad', active); subs.forEach((f) => f()); };
tell();

export function setMode(m: Mode) {
  mode = m;
  try { localStorage.setItem(KEY, m); } catch { /* private window */ }
  active = m === 'on' ? true : m === 'off' ? false : active;
  tell();
}
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const usePad = () => useSyncExternalStore(subscribe, () => active);
export const usePadMode = () => useSyncExternalStore(subscribe, () => mode);
/** For screens built only for controllers, such as the Thor's lower screen. */
export function forceOn() { if (mode !== 'off' && !active) { active = true; tell(); } }

type Handler = (b: Btn) => boolean | void;
const handlers: Handler[] = [];
/** Newest first. Return true to stop the button going further. */
export function onPad(h: Handler) { handlers.unshift(h); return () => { const i = handlers.indexOf(h); if (i >= 0) handlers.splice(i, 1); }; }
type Scroller = (dy: number) => boolean | void;
const scrollers: Scroller[] = [];
export function onStick(h: Scroller) { scrollers.unshift(h); return () => { const i = scrollers.indexOf(h); if (i >= 0) scrollers.splice(i, 1); }; }

let travel = 0;
function fire(b: Btn) {
  if (mode === 'off') return;
  travel = 0;
  if (!active) { active = true; tell(); }
  for (const h of handlers) if (h(b)) return;
  base(b);
}

// Directions repeat while held, like a keyboard.
const held = new Map<Btn, number>();
const DIRS = new Set<Btn>(['up', 'down', 'left', 'right']);
export function button(b: Btn, down: boolean) {
  if (down === held.has(b)) return;
  if (!down) { clearTimeout(held.get(b)); held.delete(b); return; }
  fire(b);
  if (!DIRS.has(b)) { held.set(b, 0); return; }
  const rep = () => { fire(b); held.set(b, window.setTimeout(rep, 110)); };
  held.set(b, window.setTimeout(rep, 380));
}

let stick = 0, frame = 0;
export function rightStick(y: number) {
  stick = Math.abs(y) < 0.22 ? 0 : y;
  if (stick && !frame) frame = requestAnimationFrame(roll);
}
function roll() {
  frame = 0;
  if (!stick || mode === 'off') return;
  const dy = Math.sign(stick) * stick * stick * 22;
  if (!scrollers.some((h) => h(dy))) ([...document.querySelectorAll('dialog[open]')].pop() ?? window).scrollBy(0, dy);
  frame = requestAnimationFrame(roll);
}

// ---- Sources ----
const w = window as unknown as { __alxPad: (b: Btn, d: boolean) => void; __alxStick: (x: number, y: number) => void };
w.__alxPad = (b, d) => button(b, d);
w.__alxStick = (_x, y) => rightStick(y);

// The Android app sends its controller's buttons itself, so only the others read the Gamepad API.
if (native?.platform !== 'android' && 'getGamepads' in navigator) {
  const MAP: [number, Btn][] = [[0, 'a'], [1, 'b'], [2, 'x'], [3, 'y'], [4, 'lb'], [5, 'rb'], [6, 'lt'], [7, 'rt'], [8, 'select'], [9, 'start'], [12, 'up'], [13, 'down'], [14, 'left'], [15, 'right']];
  let prev = new Set<Btn>(), running = false;
  const poll = () => {
    const pads = navigator.getGamepads().filter((g): g is Gamepad => !!g?.connected);
    if (!pads.length) { running = false; return; }
    const now = new Set<Btn>();
    let ry = 0;
    for (const g of pads) {
      for (const [i, b] of MAP) { const x = g.buttons[i]; if (x && (x.pressed || x.value > 0.5)) now.add(b); }
      const [x = 0, y = 0] = g.axes;
      if (x < -0.5) now.add('left'); if (x > 0.5) now.add('right'); if (y < -0.5) now.add('up'); if (y > 0.5) now.add('down');
      const r = g.axes[3] ?? 0;
      if (Math.abs(r) > Math.abs(ry)) ry = r;
    }
    for (const b of new Set([...prev, ...now])) if (prev.has(b) !== now.has(b)) button(b, now.has(b));
    prev = now;
    if (Math.abs(ry) > 0.22 || stick) rightStick(ry);
    requestAnimationFrame(poll);
  };
  const start = () => { if (!running) { running = true; requestAnimationFrame(poll); } };
  addEventListener('gamepadconnected', start);
  start();
}

addEventListener('keydown', (e) => {
  if (!active || e.altKey || e.ctrlKey || e.metaKey) return;
  const t = e.target as HTMLElement;
  const typing = t.matches?.('input:not([type=checkbox]):not([type=radio]),textarea,[contenteditable]');
  const k = ({ ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' } as Record<string, Btn>)[e.key];
  if (k && !(typing && (k === 'left' || k === 'right'))) { e.preventDefault(); fire(k); }
});
addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse' || !active || mode !== 'auto') return;
  travel += Math.abs(e.movementX) + Math.abs(e.movementY);
  if (travel > 60) { travel = 0; active = false; tell(); }
}, { passive: true });

// ---- Moving between things ----
const FOCUSABLE = ['a[href]', 'button:not([disabled])', 'input:not([type=hidden]):not([disabled])', 'select:not([disabled])', 'textarea:not([disabled])', 'summary', '[tabindex]'].map((s) => `${s}:not([tabindex="-1"])`).join();
const TEXT = 'input:not([type=checkbox]):not([type=radio]):not([type=range]),textarea';

function scope(): ParentNode {
  const d = [...document.querySelectorAll('dialog[open]')].pop();
  if (d) return d;
  return document.querySelector('details.menu[open]') ?? document;
}
function visible(el: Element) {
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1 || el.closest('[inert],[aria-hidden="true"]')) return false;
  // A closed menu's contents still have a size, but can't be seen.
  for (let d = el.parentElement?.closest('details'); d; d = d.parentElement?.closest('details')) if (!d.open && !(el.tagName === 'SUMMARY' && el.parentElement === d)) return false;
  return getComputedStyle(el).visibility !== 'hidden';
}
export const candidates = () => [...scope().querySelectorAll<HTMLElement>(FOCUSABLE)].filter(visible);

/** Lets a text box bring up the on-screen keyboard again. */
function typing(el: HTMLElement) {
  const was = el.dataset.padIm;
  if (was === undefined) return;
  if (was) el.setAttribute('inputmode', was); else el.removeAttribute('inputmode');
  delete el.dataset.padIm;
}

/**
 * Moving onto a text box with the controller doesn't open the on-screen keyboard, which would take
 * over the D-pad on a handheld. A opens it. `type` opens it straight away, for Y and search.
 */
export function focus(el: HTMLElement | null | undefined, type = false) {
  if (!el) return;
  if (el.matches(TEXT) && !type && el.dataset.padIm === undefined && document.activeElement !== el) {
    el.dataset.padIm = el.getAttribute('inputmode') ?? '';
    el.setAttribute('inputmode', 'none');
    el.addEventListener('blur', () => typing(el), { once: true });
  }
  if (type) typing(el);
  el.focus({ preventScroll: true });
  // The marked element shows the focus ring even when the page doesn't have the system's focus, as on
  // a handheld's second screen, where the browser moves focus without saying so.
  // An attribute, not a class: React rewrites class names when it redraws.
  document.querySelectorAll('[data-pad-at]').forEach((x) => x !== el && x.removeAttribute('data-pad-at'));
  el.setAttribute('data-pad-at', '');
  if (!document.hasFocus() && document.activeElement === el) el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
/** The first thing on screen, leaving out the header. */
export function focusFirst(within: ParentNode = document) {
  const l = [...within.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(visible);
  focus(l.find((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && !e.closest('.head'); }) ?? l[0]);
}

export function move(dir: 'up' | 'down' | 'left' | 'right') {
  const list = candidates();
  const cur = document.activeElement as HTMLElement | null;
  if (!cur || cur === document.body || !list.includes(cur)) { focusFirst(scope()); return; }
  const c = cur.getBoundingClientRect(), cx = c.left + c.width / 2, cy = c.top + c.height / 2;
  let best: HTMLElement | undefined, score = Infinity;
  for (const el of list) {
    if (el === cur || el.contains(cur) || cur.contains(el)) continue;
    const r = el.getBoundingClientRect(), rx = r.left + r.width / 2, ry = r.top + r.height / 2;
    let main: number, side: number;
    if (dir === 'left' || dir === 'right') {
      if (dir === 'right' ? rx <= cx + 1 : rx >= cx - 1) continue;
      main = Math.max(0, dir === 'right' ? r.left - c.right : c.left - r.right);
      side = Math.max(0, r.top - c.bottom, c.top - r.bottom);
    } else {
      if (dir === 'down' ? ry <= cy + 1 : ry >= cy - 1) continue;
      main = Math.max(0, dir === 'down' ? r.top - c.bottom : c.top - r.bottom);
      side = Math.max(0, r.left - c.right, c.left - r.right);
    }
    const s = main + side * 4 + Math.hypot(rx - cx, ry - cy) * 0.05;
    if (s < score) { score = s; best = el; }
  }
  if (best) focus(best);
  else if (dir === 'up') scrollTo({ top: 0 });
}

/** Clicks the next or previous of a set, such as the main tabs. */
function cycle(sel: string, on: (e: Element) => boolean, d: number) {
  const l = [...document.querySelectorAll<HTMLElement>(sel)].filter(visible);
  if (!l.length) return false;
  const n = l[(l.findIndex(on) + d + l.length) % l.length];
  n.click();
  return true;
}

export function back() {
  const d = [...document.querySelectorAll('dialog[open]')].pop();
  if (d) { d.dispatchEvent(new Event('cancel', { cancelable: true })); return; }
  const m = document.querySelector<HTMLDetailsElement>('details.menu[open]');
  if (m) { m.open = false; focus(m.querySelector('summary')); return; }
  const a = document.activeElement as HTMLElement | null;
  if (a?.matches(TEXT)) { a.blur(); return; }
  if (location.hash && location.hash !== '#/' && location.hash !== '#') history.back();
}

function press() {
  const el = document.activeElement as HTMLElement | null;
  if (!el || el === document.body) { move('down'); return; }
  if (el.matches(TEXT)) { typing(el); el.blur(); el.focus(); return; }
  if (el instanceof HTMLSelectElement) { try { el.showPicker(); } catch { /* left and right change it */ } return; }
  el.click();
  if (el.tagName === 'SUMMARY') setTimeout(() => focus(el.parentElement?.querySelector<HTMLElement>('.pop a, .pop button')), 0);
}

function base(b: Btn) {
  const el = document.activeElement;
  if (el instanceof HTMLSelectElement && (b === 'left' || b === 'right')) {
    const i = Math.max(0, Math.min(el.options.length - 1, el.selectedIndex + (b === 'right' ? 1 : -1)));
    if (i !== el.selectedIndex) { el.selectedIndex = i; el.dispatchEvent(new Event('change', { bubbles: true })); }
    return;
  }
  switch (b) {
    case 'up': case 'down': case 'left': case 'right': move(b); break;
    case 'a': press(); break;
    case 'b': back(); break;
    case 'x': document.querySelector<HTMLElement>('[data-pad-x]')?.click(); break;
    case 'y': { const s = document.querySelector<HTMLInputElement>('main input[type=search], .storebar input[type=search]'); if (s) focus(s, true); else location.hash = '/search'; break; }
    case 'lb': case 'rb': if (cycle('.head nav a', (e) => e.getAttribute('aria-current') === 'page', b === 'rb' ? 1 : -1)) (document.activeElement as HTMLElement)?.blur(); break;
    case 'lt': case 'rt': cycle('main .tabs [aria-selected]', (e) => e.getAttribute('aria-selected') === 'true', b === 'rt' ? 1 : -1); break;
    case 'start': { const s = document.querySelector<HTMLElement>('.who summary'); if (s) { focus(s); press(); } break; }
    case 'select': location.hash = '/transfers'; break;
  }
}
