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
    console.log('Everything worked');
    process.exit(0);
  } catch (e) { console.error(e); await snap('error').catch(() => {}); process.exit(1); }
})();
