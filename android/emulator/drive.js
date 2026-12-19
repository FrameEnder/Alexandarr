// Drives the app's page through its debugging port, and Android's own file picker through taps.
const { _android } = require('playwright-core');
const { execSync } = require('node:child_process');
const fs = require('node:fs');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const [d] = await _android.devices();
  const snap = async (n) => fs.writeFileSync(`out/${n}.png`, await d.screenshot());
  const see = () => [...execSync('adb exec-out uiautomator dump /dev/tty 2>/dev/null || true').toString().matchAll(/text="([^"]*)"[^>]*?bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g)].map((m) => ({ text: m[1], x: (+m[2] + +m[4]) >> 1, y: (+m[3] + +m[5]) >> 1 }));
  const tap = async (re, hold) => {
    for (let i = 0; i < 12; i++) {
      const m = see().find((x) => re.test(x.text));
      if (m) { execSync(hold ? `adb shell input swipe ${m.x} ${m.y} ${m.x} ${m.y} 1200` : `adb shell input tap ${m.x} ${m.y}`); await wait(1500); return; }
      await wait(1000);
    }
    console.error('On screen:', see().map((x) => x.text).filter(Boolean).join(' | '));
    throw new Error(`Nothing on screen matches ${re}`);
  };
  const folder = async (name) => {
    await wait(2500);
    // The picker reopens where it was last time. The phone's name in its path leads back to the top.
    if (!see().some((x) => x.text === name)) await tap(/sdk|phone|storage/i);
    await tap(new RegExp(`^${name}$`)); await tap(/^use this folder$/i); await tap(/^allow$/i);
  };
  try {
    const w = await (await d.webView({ pkg: 'io.github.frameender.alexandarr' })).page();
    w.setDefaultTimeout(40000);
    const finished = async (n) => { for (let i = 0; i < 300; i++) { const s = await w.evaluate(() => [document.querySelectorAll('.xfer.done').length, document.querySelectorAll('.xfer:not(.done)').length]); if (s[0] >= n && !s[1]) return; await wait(300); } throw new Error(`Transfers didn't finish: ${await w.innerText('.xfers')}`); };
    const ask = async (m, p) => JSON.parse((await w.evaluate(([m, p]) => window.alexandarr.request(m, p, null, false), [m, `/api/v1${p}`])).body);

    await w.fill('input[inputmode=url]', '10.0.2.2:7667'); await w.click('button.primary'); await w.waitForSelector('.finger');
    await w.click('text=It matches'); await w.fill('input[autocomplete=username]', 'bob'); await w.fill('input[type=password]', 'correct-horse'); await w.click('text="Sign in"');
    await w.waitForSelector('.storebar'); await snap('1_store');

    await w.evaluate(() => { location.hash = '/upload'; }); await w.click('text=Choose a folder of ROMs'); await folder('AAROMs');
    await w.waitForSelector('.batch'); await snap('2_batch');
    const said = await w.innerText('.picked'); console.log(said.replace(/\n/g, ' | '));
    if (!said.includes('4 games from 6 files')) throw new Error('The folder was grouped wrongly');
    await w.click('.sticky .primary:not([disabled])'); await w.waitForSelector('.xfers'); await finished(4); await snap('3_uploaded');
    const games = (await ask('GET', '/games?sort=title')).games.map((g) => `${g.title}: ${g.platform}`); console.log(games.join(', '));
    if (games.join() !== 'Pick One: SNES,Pick Two: SNES,Race: PlayStation,Tale: SNES') throw new Error('Wrong listings');

    await w.evaluate(() => { location.hash = '/upload'; }); await w.click('text="Choose files"'); await wait(3000); await snap('4_files');
    if (!see().some((x) => /^Pick One/.test(x.text))) { await tap(/^AAROMs$/); }
    await tap(/^Pick One/, true); await tap(/^Pick Two/); await snap('5_selected'); await tap(/^(select|open)$/i);
    await w.waitForSelector('.batch'); await w.waitForSelector('text=2 already in the archive'); console.log((await w.innerText('.picked')).replace(/\n/g, ' | ')); await snap('6_known');

    const id = (await ask('GET', '/games?q=pick%20two')).games[0].id;
    await w.evaluate((id) => { location.hash = `/game/${id}`; }, id); await w.click('.buy .primary'); await folder('AAGames'); await w.waitForSelector('.buy .done'); await snap('7_downloaded');

    // Full screen: no status bar, so the page is as tall as the screen.
    const tall = await w.evaluate(() => [innerHeight, screen.height]); console.log('page and screen height:', tall);
    if (tall[0] < tall[1] - 20) throw new Error('The app is not full screen');

    // Steam-style library, and deleting a game from this device.
    await w.evaluate((id) => { location.hash = `/library/game/${id}`; }, id); await w.waitForSelector('.lib-game .onhere'); await snap('7b_library');
    const tale = (await ask('GET', '/games?q=tale')).games[0].id;
    await w.evaluate((id) => { location.hash = `/game/${id}`; }, tale); await w.click('.buy .primary'); await w.waitForSelector('.buy .done', { timeout: 60000 });
    if (!execSync('adb shell ls /sdcard/AAGames').toString().includes('Tale')) throw new Error('Tale was not downloaded');
    await w.click('.onhere >> text=Delete from this device'); await w.click('dialog >> text=Delete files'); await w.waitForSelector('.buy .primary');
    const left = execSync('adb shell ls /sdcard/AAGames').toString(); console.log('after deleting Tale:', left.trim().replace(/\s+/g, ', '));
    if (left.includes('Tale')) throw new Error('Tale is still on the device');
    // A controller: Android's gamepad keys reach the page as buttons.
    const key = (k) => execSync(`adb shell input gamepad keyevent KEYCODE_${k}`);
    await w.evaluate(() => { location.hash = '/'; }); await w.waitForSelector('.storebar'); await wait(800);
    key('DPAD_DOWN'); key('DPAD_DOWN'); await wait(600);
    const pad = await w.evaluate(() => [document.documentElement.classList.contains('pad'), document.activeElement?.tagName, !!document.querySelector('.padbar')]);
    console.log('controller', pad); if (!pad[0] || pad[1] === 'BODY' || !pad[2]) throw new Error('The controller did not reach the page');
    await snap('8_controller');

    // Two screens: a second display, like the AYN Thor's lower screen.
    execSync('adb shell settings put global overlay_display_devices 640x560/240'); await wait(5000);
    const st = await w.evaluate(() => window.alexandarr.settings()); console.log('second screen found:', st.secondScreen);
    if (!st.secondScreen) throw new Error('The app did not see the second screen');
    await w.evaluate(() => { window.alexandarr.setSettings({ dual: true }); });
    let top, bottom;
    for (let i = 0; i < 60 && !(top && bottom); i++) {
      await wait(500);
      for (const p of w.context().pages()) { const r = await p.evaluate(() => window.alexandarr?.screen).catch(() => null); if (r === 'top') top = p; if (r === 'bottom') bottom = p; }
    }
    if (!top || !bottom) throw new Error('Both screens did not start');
    for (const [n, p] of [['upper', top], ['lower', bottom]]) { p.on('console', (m) => { if (m.type() === 'error') console.error(`${n} screen:`, m.text()); }); p.on('pageerror', (x) => console.error(`${n} screen error:`, x.message)); }
    await bottom.waitForSelector('.ds-tile'); await wait(800);
    // The lower screen may still be settling, so press again until the upper one follows.
    for (let i = 0; i < 4 && !(await top.$('.duo-in')); i++) { key('DPAD_RIGHT'); await top.waitForSelector('.duo-in', { timeout: 8000 }).catch(() => {}); }
    await top.waitForSelector('.duo-in', { timeout: 5000 }); await wait(1200);
    const shown = await top.innerText('.duo header'); console.log('upper screen shows:', shown.split('\n')[0]);
    // The chosen tile is marked, the upper screen follows the next one, the triggers zoom, Start opens settings.
    const chosen = () => bottom.evaluate(() => document.querySelector('.ds-tile.on')?.dataset.id);
    const first = await chosen();
    key('DPAD_RIGHT'); await wait(800);
    const second = await chosen();
    await top.waitForFunction((id) => document.querySelector('.duo')?.dataset.id === id, second, { timeout: 8000 });
    const cols = () => bottom.evaluate(() => getComputedStyle(document.querySelector('.ds')).getPropertyValue('--cols'));
    const c0 = await cols(); key('BUTTON_R2'); await wait(400); const c1 = await cols();
    console.log('highlight', first, '->', second, '| columns', c0, '->', c1);
    if (!first || !second || first === second || c0 === c1) throw new Error('Highlight, upper screen or zoom did not follow');
    key('BUTTON_START'); await bottom.waitForSelector('.ds-menu[open]'); fs.writeFileSync('out/9_settings.png', await bottom.screenshot());
    key('BUTTON_R1'); await wait(700);
    const section = await bottom.$eval('.ds-sections [aria-selected=true]', (e) => e.textContent);
    if (section !== 'This device') throw new Error(`RB showed ${section}, not This device`);
    await bottom.waitForSelector('.ds-body .installdirs'); fs.writeFileSync('out/9b_settings_device.png', await bottom.screenshot());
    console.log('settings sections switch with RB:', section);
    key('BUTTON_B'); await wait(500); if (await bottom.$('.ds-menu[open]')) throw new Error('B did not close the settings');
    // RB from Featured goes to the library, with its groups as chips.
    key('BUTTON_R1'); await bottom.waitForSelector('.ds-lib .ds-chips');
    fs.writeFileSync('out/9c_library.png', await bottom.screenshot());
    console.log('lower-screen library:', await bottom.$eval('.ds-count', (e) => e.textContent));
    key('BUTTON_A'); await bottom.waitForSelector('.ds-open'); await top.waitForSelector('.duo-body'); await wait(800);
    await snap('9_upper'); fs.writeFileSync('out/9_lower.png', await bottom.screenshot());
    key('BUTTON_B'); await bottom.waitForSelector('.ds-grid');
    await w.evaluate(() => window.alexandarr.setSettings({ dual: false })).catch(() => {});

    // Favorites, recommendations, and a real Steam trailer streamed through the server into the app.
    await wait(1500); await w.waitForSelector('.storebar');
    const gid = (await ask('GET', '/games?per_page=1')).games[0].id;
    const movies = await (await fetch('https://store.steampowered.com/api/appdetails?appids=1086940&filters=movies')).json();
    const hls = movies['1086940'].data.movies.map((m) => m.hls_h264).find(Boolean);
    console.log('steam trailer:', hls);
    const put = await w.evaluate(([p, b]) => window.alexandarr.request('PATCH', p, b, false), [`/api/v1/games/${gid}`, JSON.stringify({ trailers: [{ source: 'steam', src: hls, title: 'Steam trailer' }] })]);
    if (put.status !== 200) throw new Error(`Setting a trailer failed: ${put.body}`);
    const play = (await ask('GET', `/games/${gid}`)).trailers[0].play;
    // The emulator's software graphics can't decode video reliably, so here only check that the
    // playlists and a piece of video arrive through the app's own request path. Chrome plays it below.
    const parts = await w.evaluate(async (p) => {
      const get = async (u) => { const r = await fetch(u); return { s: r.status, type: r.headers.get('content-type'), b: await r.arrayBuffer() }; };
      const first = (text, from) => { const l = text.split('\n').map((x) => x.trim()).find((x) => x && !x.startsWith('#')); return l.startsWith('/') ? l : from.slice(0, from.lastIndexOf('/') + 1) + l; };
      const m = await get(p); const vu = first(new TextDecoder().decode(m.b), p);
      const v = await get(vu); const su = first(new TextDecoder().decode(v.b), vu);
      const s = await get(su);
      return { master: m.s, variant: v.s, segment: s.s, type: s.type, bytes: s.b.byteLength, url: su };
    }, play);
    console.log('trailer parts in the app:', JSON.stringify(parts));
    if (parts.master !== 200 || parts.variant !== 200 || parts.segment !== 200 || parts.bytes < 10000) throw new Error('The trailer did not come through the app');
    await w.evaluate((id) => { location.hash = `/game/${id}`; }, gid); await w.waitForSelector('.mine-bar');
    await w.click('.mine-bar >> text=Add to favorites'); await w.waitForSelector('.mine-bar button.on');
    await snap('10_game');
    await w.evaluate(() => { location.hash = '/library'; }); await w.waitForSelector('.lib-row'); await snap('10b_library');
    await w.evaluate(() => { location.hash = '/'; }); await w.waitForSelector('text=Recommended for you'); await snap('11_home');

    // Play the trailer for real in Chrome, through the same server.
    const { chromium } = require('playwright-core');
    const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
    const pg = await (await b.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } })).newPage();
    await pg.goto('https://localhost:7667/'); await pg.fill('input[autocomplete=username]', 'bob'); await pg.fill('input[type=password]', 'correct-horse'); await pg.click('button.primary');
    await pg.waitForSelector('.storebar'); await pg.evaluate((id) => { location.hash = `/game/${id}`; }, gid);
    await pg.click('button.tframe', { timeout: 30000 });
    await pg.waitForFunction(() => { const v = document.querySelector('.player video'); return (v && v.currentTime > 2) || document.querySelector('.player .note'); }, null, { timeout: 60000 });
    const played = await pg.evaluate(() => { const v = document.querySelector('.player video'); return { t: v.currentTime, w: v.videoWidth, h: v.videoHeight, note: document.querySelector('.player .note')?.textContent ?? '' }; });
    console.log('trailer in Chrome:', JSON.stringify(played));
    fs.writeFileSync('out/12_trailer_chrome.png', await pg.screenshot());
    await b.close();
    if (played.note || played.t <= 2 || !played.h) throw new Error('The trailer did not play in Chrome');
    console.log('Everything worked');
    process.exit(0);
  } catch (e) {
    console.error(e); await snap('error').catch(() => {});
    // What each page of the app shows, to see why.
    for (const v of d.webViews()) {
      const p = await v.page().catch(() => null); if (!p) continue;
      for (const q of p.context().pages()) console.error('page:', await q.evaluate(() => JSON.stringify({ screen: window.alexandarr?.screen, at: location.href, text: document.body.innerText.slice(0, 300), html: document.body.innerHTML.length, waiting: window.__alxPending?.(), dual: window.__alxDual?.slice(-12) })).catch((x) => String(x)));
    }
    process.exit(1);
  }
})();
