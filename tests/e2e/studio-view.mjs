// The Studio's timeline, in a real browser against the dev server (npm run dev).
//
//   node tests/e2e/studio-view.mjs [--url http://localhost:5173/studio]
//
// A. The page: the radio station's player bar is not there while the Studio is open, and comes back
//    when you leave.
// B. The view: zoom (buttons, keys, Ctrl + wheel on the pointer, Fit), dragging the view with the
//    Hand tool and the middle button, and track heights dragged from the header's bottom edge.
// C. Markers: add, jump to, move, name, undo, reload, remove.
// D. Clips inside a bar, checked in the exported WAV: split anywhere on the Snap grid, cut, move,
//    paint and erase by the beat, for audio and for an instrument clip.
// E. Groups: clips tied together select and move as one.
// F. The EQ: a low boost and a mid cut stay two moves, bands of your own, listening to one band.
// G. A phone: the bar is gone there too.
import { parseArgs } from 'node:util';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { wav, chord } from './wav.mjs';

const { values: args } = parseArgs({ options: { url: { type: 'string', default: 'http://localhost:5173/studio' } } });
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const BAR = 240 / 140;

const browser = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
const errors = [];
async function newPage(phone = false) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(e.message));
  // Permissions-policy notices come from third-party embeds; 404s and 429s from the live station API
  page.on('console', m => { if (m.type() === 'error' && !/404|429|Failed to load resource|Permissions policy violation|ipapi.co/.test(m.text())) errors.push(m.text()); });
  page.on('dialog', d => d.accept());
  await page.goto(args.url, { waitUntil: 'networkidle' });
  // the site's cookie notice sits over the bottom of the page
  const notice = page.getByLabel('Dismiss consent banner');
  await notice.waitFor({ timeout: 4000 }).then(() => (phone ? notice.tap() : notice.click())).catch(() => {});
  return { ctx, page };
}
const fresh = async page => { await page.getByLabel('New project').click(); await page.getByRole('button', { name: 'Clear and start new' }).click(); };
const dir = mkdtempSync(join(tmpdir(), 'jcs-view-'));
let n = 0;
/** Press WAV and read the download back: mono samples, -1..1 */
async function exportWav(page) {
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.getByRole('button', { name: 'WAV', exact: true }).click()]);
  const file = join(dir, `${n++}.wav`); await download.saveAs(file);
  const b = readFileSync(file), ch = b.readUInt16LE(22), sr = b.readUInt32LE(24), frames = (b.length - 44) / 2 / ch, d = new Float32Array(frames);
  for (let i = 0; i < frames; i++) { let s = 0; for (let c = 0; c < ch; c++) s += b.readInt16LE(44 + (i * ch + c) * 2); d[i] = s / ch / 32768; }
  return { d, sr };
}
const rms = ({ d, sr }, t0, t1) => { let s = 0; const a = Math.floor(t0 * sr), z = Math.min(d.length, Math.floor(t1 * sr)); for (let i = a; i < z; i++) s += d[i] * d[i]; return Math.sqrt(s / Math.max(1, z - a)); };
const drag = async (page, x0, y0, x1, y1, opts = {}) => {
  for (const k of opts.mods ?? []) await page.keyboard.down(k);
  await page.mouse.move(x0, y0); await page.mouse.down({ button: opts.button ?? 'left' });
  await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 6 }); await page.mouse.move(x1, y1, { steps: 6 }); await page.mouse.up({ button: opts.button ?? 'left' });
  for (const k of opts.mods ?? []) await page.keyboard.up(k);
};
const setRange = (loc, v) => loc.evaluate((el, val) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(val)); el.dispatchEvent(new Event('input', { bubbles: true })); }, v);
const idle = page => page.waitForFunction(() => !/Fitting|Reading|Rendering|Adding/.test(document.querySelector('[role=status]')?.textContent ?? ''), null, { timeout: 30000 }).catch(() => {});
/** Song shortcuts are not read while a field has the keyboard: let go of it */
const blur = page => page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
/** Bring in a held chord as a track; returns the track's id */
async function addSound(page, name, bars = 4, midis = [57, 60, 64]) {
  const before = await page.locator('[data-lane]').count();
  await page.locator('input[aria-label="Import audio or MIDI files"]').setInputFiles({ name: `${name}.wav`, mimeType: 'audio/wav', buffer: wav(chord(midis, BAR * bars)) });
  await page.waitForFunction(c => document.querySelectorAll('[data-lane]').length > c, before, { timeout: 20000 });
  await idle(page);
  return page.locator('[data-lane]').last().getAttribute('data-lane');
}
/** The timeline's left edge, its zoom (px per bar) and how far it is scrolled, read off the page */
const view = page => page.evaluate(() => {
  const strip = document.querySelector('[data-loop-strip]').getBoundingClientRect(), sc = document.querySelector('[data-tool]');
  return { x: strip.left, y: strip.top, ppb: Number(document.querySelector('[aria-label="Timeline zoom"]').value), left: sc.scrollLeft, right: sc.getBoundingClientRect().right };
});
const clipBoxes = (page, id) => page.locator(`[data-clip="${id}"]`).evaluateAll(els => els.map(e => { const b = e.getBoundingClientRect(); return { x: b.left, w: b.width, y: b.top, h: b.height, title: e.title, sel: e.hasAttribute('data-selected'), grp: e.getAttribute('data-group') }; }).sort((a, b) => a.x - b.x));
const lcd = page => page.locator('span.tabular-nums').filter({ hasText: /^\d{3}\.\d\.\d$/ }).first().textContent();
const markers = page => page.locator('[data-marker] button').evaluateAll(els => els.map(e => ({ text: e.textContent, x: e.getBoundingClientRect().left })));
const near = (a, b, tol = 2.5) => Math.abs(a - b) <= tol;
/** How much of one frequency is in a stretch of audio (Goertzel) */
const tone = ({ d, sr }, f, t0, t1) => { const k = 2 * Math.cos((2 * Math.PI * f) / sr); let s1 = 0, s2 = 0; const a = Math.floor(t0 * sr), z = Math.min(d.length, Math.floor(t1 * sr)); for (let i = a; i < z; i++) { const s0 = d[i] + k * s1 - s2; s2 = s1; s1 = s0; } return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - k * s1 * s2)) / Math.max(1, z - a); };
const status = page => page.locator('[role=status]').first().textContent();
/** Where the clips are, in bars: "0.25+2.50" is a clip a beat in, two and a half bars long */
const inBars = (cs, v, ppb) => cs.map(c => `${((c.x - v.x) / ppb).toFixed(2)}+${((c.w + 1) / ppb).toFixed(2)}`).join(' | ');
const playerBar = page => page.evaluate(() => {
  const el = [...document.querySelectorAll('div.fixed')].find(e => String(e.className).includes('bottom-[44px]')), pad = document.querySelector('.pb-\\[200px\\]');
  return { found: !!el, shown: !!el && getComputedStyle(el).display !== 'none', pad: pad ? getComputedStyle(pad).paddingBottom : 'no wrapper', flag: document.documentElement.hasAttribute('data-studio'), wide: document.documentElement.scrollWidth > innerWidth + 1 };
});

try {
  // ── A and B. The page and the view ──
  {
    const { ctx, page } = await newPage();
    await fresh(page);
    let b = await playerBar(page);
    check('the radio player bar is not on screen while the Studio is open', b.found && !b.shown && b.flag, JSON.stringify(b));
    check('the page takes back the room the bar used', b.pad === '0px', b.pad);
    const snapBox = await page.getByLabel('Snap grid').boundingBox();
    check('the Studio reaches the bottom of the window', !!snapBox && snapBox.y + snapBox.height <= 900 && snapBox.y > 800, snapBox ? `its status bar is at ${Math.round(snapBox.y)}px of 900` : 'no status bar');
    await page.locator('a[href="/"]').first().click(); // the radio page (some pages, About for one, have no player bar at all)
    await page.waitForURL(u => new URL(u).pathname === '/');
    // the site fades between pages, so the Studio is on the page for a moment more
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-studio'), null, { timeout: 5000 }).catch(() => {});
    b = await playerBar(page);
    check('leaving the Studio brings the player bar back', b.found && b.shown && !b.flag, JSON.stringify(b));
    await page.goBack(); await page.waitForURL(/\/studio/);
    await page.locator('[data-loop-strip]').waitFor();
    b = await playerBar(page);
    check('and it goes again when you come back', b.found && !b.shown, JSON.stringify(b));

    const id = await addSound(page, 'Pad');
    const v = await view(page);
    let [c] = await clipBoxes(page, id);
    check('a new clip sits on bar lines', near(c.x, v.x) && near(c.w, 4 * v.ppb - 1) && /^Pad: bars 1 to 4\./.test(c.title), c.title.slice(0, 40));

    // Zoom
    await page.getByLabel('Zoom in', { exact: true }).click();
    const v2 = await view(page); [c] = await clipBoxes(page, id);
    check('the zoom-in button makes the bars wider', v2.ppb > v.ppb * 1.3 && near(c.w, 4 * v2.ppb - 1, 4), `${v.ppb} to ${v2.ppb} px a bar`);
    await page.keyboard.press('-');
    const v3 = await view(page);
    check('the - key zooms out', near(v3.ppb, v.ppb, 1.5), `${v2.ppb} to ${v3.ppb}`);
    // Ctrl + wheel keeps the bar under the pointer where it is
    [c] = await clipBoxes(page, id);
    const px = c.x + c.w, py = c.y + c.h / 2;
    await page.mouse.move(px, py);
    await page.keyboard.down('Control'); for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(80); } await page.keyboard.up('Control');
    await page.waitForTimeout(150);
    const v4 = await view(page); [c] = await clipBoxes(page, id);
    check('Ctrl + wheel zooms in on the pointer', v4.ppb > v3.ppb * 1.8 && near(c.x + c.w, px, 4), `${v3.ppb} to ${v4.ppb} px a bar, the clip's end moved ${Math.round(c.x + c.w - px)}px`);
    await setRange(page.getByLabel('Timeline zoom'), 640);
    await page.waitForTimeout(400);
    const deep = await page.evaluate(s => {
      const all = [...document.querySelectorAll(`${s} canvas`)]; let drawn = 0, seen = 0;
      for (const cv of all) { const r = cv.getBoundingClientRect(); if (r.right < 0 || r.left > innerWidth) continue; seen++; const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; for (let i = 3; i < d.length; i += 4) if (d[i]) { drawn++; break; } }
      return { all: all.length, seen, drawn };
    }, `[data-clip="${id}"]`);
    const v5 = await view(page);
    check('zoomed right in, the wave is still drawn, and only the part near the screen', v5.ppb === 640 && deep.seen >= 1 && deep.drawn === deep.seen && deep.all <= 6, JSON.stringify(deep));

    // Pan: the Hand tool, and the middle button with any tool
    await page.keyboard.press('h');
    check('H picks the Hand tool', (await page.getByRole('button', { name: 'Hand tool (H)' }).getAttribute('aria-pressed')) === 'true');
    const lane = await page.locator(`[data-lane="${id}"]`).boundingBox(), beatsBefore = (await clipBoxes(page, 'beat')).length, clipsBefore = (await clipBoxes(page, id)).length;
    const ly = lane.y + lane.height / 2;
    await drag(page, 1100, ly, 800, ly);
    const v6 = await view(page);
    check('the Hand drags the view and never edits', near(v6.left - v5.left, 300, 6) && (await clipBoxes(page, id)).length === clipsBefore && (await clipBoxes(page, 'beat')).length === beatsBefore, `scrolled ${Math.round(v6.left - v5.left)}px`);
    await page.keyboard.press('d');
    await drag(page, 800, ly, 1000, ly, { button: 'middle' });
    const v7 = await view(page);
    check('the middle mouse button drags the view with any tool', near(v6.left - v7.left, 200, 6) && (await clipBoxes(page, id)).length === clipsBefore, `scrolled back ${Math.round(v6.left - v7.left)}px`);
    await page.getByRole('button', { name: 'Fit the whole song on screen' }).click();
    await page.waitForTimeout(200);
    const v8 = await view(page), [beat] = await clipBoxes(page, 'beat');
    check('Fit shows the whole song', v8.left === 0 && beat.x + beat.w <= v8.right && beat.x + beat.w > v8.right - 40, `${v8.ppb} px a bar, the song ends ${Math.round(v8.right - beat.x - beat.w)}px from the edge`);

    // Track heights
    await setRange(page.getByLabel('Timeline zoom'), 72);
    const laneH = sel => page.locator(`[data-lane="${sel}"]`).evaluate(e => e.getBoundingClientRect().height);
    const canvasH = () => page.locator(`[data-clip="${id}"] canvas`).first().evaluate(e => e.getBoundingClientRect().height);
    const h0 = await laneH(id), ch0 = await canvasH(), beat0 = await laneH('beat');
    const grip = async () => { const g = await page.locator(`[data-row-size="${id}"]`).boundingBox(); return { x: g.x + g.width / 2, y: g.y + g.height / 2 }; };
    let g = await grip();
    await drag(page, g.x, g.y, g.x, g.y + 80);
    const h1 = await laneH(id), ch1 = await canvasH();
    check('dragging the bottom of a track header makes the track taller', near(h1 - h0, 80, 2) && near(await laneH('beat'), beat0, 1), `${Math.round(h0)} to ${Math.round(h1)}px`);
    check('the waveform grows with it', near(ch1 - ch0, 80, 2), `${Math.round(ch0)} to ${Math.round(ch1)}px`);
    await page.waitForTimeout(300);
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator(`[data-lane="${id}"]`).waitFor({ timeout: 20000 });
    check('the height is kept with the project', near(await laneH(id), h1, 1), `${Math.round(await laneH(id))}px after a reload`);
    g = await grip();
    await drag(page, g.x, g.y, g.x, g.y - 140);
    check('a track can be squeezed to a sliver that keeps its name, mute and solo', near(await laneH(id), h0 - 32, 2) && (await page.locator('[data-tool]').getByLabel('Pad volume').count()) === 0 && (await page.getByLabel('Mute Pad').count()) >= 1, `${Math.round(await laneH(id))}px`);
    await page.locator(`[data-row-size="${id}"]`).dblclick();
    check('a double-click on the edge sets it back', near(await laneH(id), h0, 1) && (await page.locator('[data-tool]').getByLabel('Pad volume').count()) === 1, `${Math.round(await laneH(id))}px`);
    g = await grip();
    await drag(page, g.x, g.y, g.x, g.y + 30, { mods: ['Shift'] });
    check('Shift-drag sizes every track', near(await laneH(id), h0 + 30, 2) && near(await laneH('beat'), beat0 + 30, 2), `${Math.round(await laneH(id))} and ${Math.round(await laneH('beat'))}px`);
    await ctx.close();
  }

  // ── C. Markers ──
  {
    const { ctx, page } = await newPage();
    await fresh(page);
    const v = await view(page), my = v.y + 14 + 8, ruler = v.y + 14 + 16 + 12;
    await page.mouse.click(v.x + 2.5 * v.ppb, ruler);
    check('a click on the bar numbers sets the start position', (await lcd(page)) === '003.1.1', await lcd(page));
    await page.keyboard.press('k');
    let ms = await markers(page);
    check('K drops a marker at the start position', ms.length === 1 && ms[0].text === '1' && near(ms[0].x, v.x + 2 * v.ppb), JSON.stringify(ms));
    await page.mouse.dblclick(v.x + 6 * v.ppb + 3, my);
    ms = await markers(page);
    check('a double-click on the marker strip drops one there', ms.length === 2 && ms[1].text === '2' && near(ms[1].x, v.x + 6 * v.ppb), JSON.stringify(ms));
    await page.mouse.click(v.x + 0.5 * v.ppb, ruler);
    await page.locator('[data-marker] button').nth(1).click();
    check('a click on a marker starts the song from there', (await lcd(page)) === '007.1.1', await lcd(page));
    await drag(page, ms[1].x + 5, my, ms[1].x + 5 + 2 * v.ppb, my);
    ms = await markers(page);
    check('a marker can be dragged along the bars', near(ms[1].x, v.x + 8 * v.ppb), `now at bar ${((ms[1].x - v.x) / v.ppb + 1).toFixed(2)}`);
    await page.locator('[data-marker] button').nth(1).dblclick();
    const field = page.getByLabel('Name for marker 2');
    await field.fill('Drop'); await field.press('Enter');
    ms = await markers(page);
    check('a double-click names it', ms.length === 2 && ms[1].text === 'Drop' && ms[0].text === '1', ms.map(m => m.text).join(', '));
    await blur(page);
    await page.keyboard.press('Control+z');
    ms = await markers(page);
    check('Undo takes the name back', ms.length === 2 && ms[1].text === '2', ms.map(m => m.text).join(', '));
    await page.keyboard.press('Control+Shift+z');
    ms = await markers(page);
    check('and Redo returns it', ms.length === 2 && ms[1].text === 'Drop', ms.map(m => m.text).join(', '));
    await page.waitForTimeout(300);
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('[data-marker] button').first().waitFor({ timeout: 20000 });
    ms = await markers(page);
    check('markers are kept with the project', ms.length === 2 && ms[1].text === 'Drop' && near(ms[1].x, v.x + 8 * v.ppb), JSON.stringify(ms));
    await page.mouse.click(v.x + 12.5 * v.ppb, ruler);
    await page.keyboard.press('Control+ArrowLeft');
    const at1 = await lcd(page);
    await page.keyboard.press('Control+ArrowLeft');
    check('Ctrl + the arrow keys step through the markers', at1 === '009.1.1' && (await lcd(page)) === '003.1.1', `${at1} then ${await lcd(page)}`);
    await page.locator('[data-marker] button').first().click({ button: 'right' });
    const items = await page.getByRole('menuitem').allTextContents();
    check('a right-click on a marker offers to name or remove it', items.some(t => /^Name it/.test(t)) && items.some(t => /^Remove marker/.test(t)), items.join(' | '));
    await page.getByRole('menuitem', { name: /^Remove marker/ }).click();
    ms = await markers(page);
    check('a marker can be removed', ms.length === 1 && ms[0].text === 'Drop', JSON.stringify(ms));
    await page.locator('[data-marker] button').first().focus();
    await page.keyboard.press('Delete');
    check('Delete removes the marker in focus', (await markers(page)).length === 0 && /add a marker/.test(await page.locator('[data-marker-lane]').textContent()));
    await ctx.close();
  }

  // ── D. Clips inside a bar ──
  {
    const { ctx, page } = await newPage();
    await fresh(page);
    const id = await addSound(page, 'Pad');
    await setRange(page.getByLabel('Timeline zoom'), 144);
    const v = await view(page), X = bars => v.x + bars * 144, rulerY = v.y + 14 + 16 + 12;
    let cs = await clipBoxes(page, id);
    const y = cs[0].y + cs[0].h / 2 + 6;
    await page.mouse.click(X(2.5) + 4, y, { button: 'right' });
    let items = await page.getByRole('menuitem').allTextContents();
    check('on the bar grid a clip splits on bar lines', items.some(t => /^Split at bar \d+/.test(t)) && !items.some(t => /^Split at bar \d+\.\d/.test(t)), items[0]);
    await page.keyboard.press('Escape');
    await page.getByLabel('Snap grid').selectOption({ label: 'Beat' });
    await blur(page);
    await page.mouse.click(X(2.5) + 4, y, { button: 'right' });
    items = await page.getByRole('menuitem').allTextContents();
    check('with Snap on Beat, the split is offered inside the bar', items.some(t => /^Split at bar 3\.3/.test(t)), items[0]);
    await page.getByRole('menuitem', { name: /^Split at bar 3\.3/ }).click();
    cs = await clipBoxes(page, id);
    check('the clip is cut in two at that beat', cs.length === 2 && near(cs[0].w, 2.5 * 144 - 1) && near(cs[1].x, X(2.5)) && near(cs[1].w, 1.5 * 144 - 1), inBars(cs, v, 144));
    const whole = await exportWav(page), seam = 2.5 * BAR, base = rms(whole, seam - 0.4, seam - 0.1), atSeam = rms(whole, seam - 0.02, seam + 0.02);
    check('a clip split inside a bar plays straight through the cut', base > 0.02 && atSeam > base * 0.7 && atSeam < base * 1.35, `before ${base.toFixed(3)}, across the cut ${atSeam.toFixed(3)}`);

    // Delete the second half: the sound stops at the cut
    await blur(page);
    await page.keyboard.press('v');
    await page.mouse.click(X(3.2), y); await page.keyboard.press('Delete');
    const cut = await exportWav(page);
    check('deleting the piece after the cut ends the sound right there', rms(cut, seam - 0.3, seam - 0.05) > 0.02 && rms(cut, seam + 0.06, seam + 0.5) < 0.002, `before ${rms(cut, seam - 0.3, seam - 0.05).toFixed(3)}, after ${rms(cut, seam + 0.06, seam + 0.5).toFixed(4)}`);

    // Move what is left one beat later
    await drag(page, X(1.2), y, X(1.2) + 36, y);
    cs = await clipBoxes(page, id);
    check('a clip moves by the beat', cs.length === 1 && near(cs[0].x, X(0.25)) && /^Pad: bar 1\.2 to bar 3\.4, 10 beats long/.test(cs[0].title), cs[0]?.title.slice(0, 44));
    const moved = await exportWav(page), beat = BAR / 4;
    check('and starts playing on that beat', rms(moved, 0.03, beat - 0.04) < 0.002 && rms(moved, beat + 0.05, beat + 0.4) > 0.02, `first beat ${rms(moved, 0.03, beat - 0.04).toFixed(4)}, then ${rms(moved, beat + 0.05, beat + 0.4).toFixed(3)}`);

    // S splits at the start position, which can now sit on a beat
    await page.mouse.click(X(1.5) + 3, rulerY);
    check('the start position can sit on a beat', (await lcd(page)) === '002.3.1', await lcd(page));
    await page.mouse.click(X(1.2), y); await page.keyboard.press('s');
    cs = await clipBoxes(page, id);
    check('S splits the clip at the start position', cs.length === 2 && near(cs[1].x, X(1.5)) && /Split at bar 2\.3/.test(await status(page)), await status(page));

    // Erase and Draw work by the beat on this track
    await page.keyboard.press('e');
    await drag(page, X(3.1), y, X(2.1), y);
    cs = await clipBoxes(page, id);
    check('Erase cuts out beats', cs.length === 2 && near(cs[1].x, X(1.5)) && near(cs[1].w, 0.5 * 144 - 1), inBars(cs, v, 144));
    await page.keyboard.press('d');
    await page.mouse.click(X(3.6), y);
    cs = await clipBoxes(page, id);
    check('Draw paints a beat at a time', cs.length === 3 && near(cs[2].x, X(3.5)) && near(cs[2].w, 0.25 * 144 - 1), inBars(cs, v, 144));
    const beatLane = await page.locator('[data-lane="beat"]').boundingBox();
    await page.mouse.click(X(2.6), beatLane.y + beatLane.height / 2 + 6, { button: 'right' });
    items = await page.getByRole('menuitem').allTextContents();
    check('drum clips still split on bar lines', items.some(t => /^Split at bar \d+/.test(t)) && !items.some(t => /^Split at bar \d+\.\d/.test(t)), items[0]);
    await page.keyboard.press('Escape');

    // An instrument clip cut inside a bar plays only the notes in what is left
    await page.getByRole('button', { name: 'Add a track' }).click();
    await page.getByRole('menuitem', { name: /^Instrument track/ }).click();
    await page.locator('[data-piano-scroll]').waitFor();
    await page.getByLabel('808 instrument').selectOption('organ');
    const key = page.locator('[data-key="57"]'); await key.scrollIntoViewIfNeeded();
    const kb = await key.boundingBox(), grid = await page.locator('[data-piano-grid]').boundingBox(), ky = kb.y + kb.height / 2;
    await page.mouse.move(grid.x + 4, ky); await page.mouse.down(); await page.mouse.move(grid.x + grid.width * 0.12, ky, { steps: 4 }); await page.mouse.move(grid.x + grid.width * 0.25 - 6, ky, { steps: 4 }); await page.mouse.up();
    const inst = await page.locator('[data-lane]').last().getAttribute('data-lane');
    // the pad is taken out of the way (the tool buttons are used here: in the piano roll, letters are notes)
    await page.getByRole('button', { name: 'Erase tool (E)' }).click();
    for (let k = (await clipBoxes(page, id)).length; k > 0; k--) { const [c0] = await clipBoxes(page, id); await page.mouse.click(c0.x + Math.min(6, c0.w / 2), y); }
    const il = await page.locator(`[data-lane="${inst}"]`).boundingBox(), iy = il.y + il.height / 2 + 6;
    const full = await exportWav(page);
    check('the instrument plays its note at the top of every bar', (await clipBoxes(page, id)).length === 0 && rms(full, 0.05, 0.35) > 0.02 && rms(full, BAR + 0.05, BAR + 0.35) > 0.02, `${rms(full, 0.05, 0.35).toFixed(3)} and ${rms(full, BAR + 0.05, BAR + 0.35).toFixed(3)}`);
    await page.getByRole('button', { name: 'Select and move tool (V)' }).click();
    await page.mouse.click(X(0.5) + 3, rulerY);
    await page.mouse.click(X(2.2), iy); await page.keyboard.press('s');
    cs = await clipBoxes(page, inst);
    check('an instrument clip splits inside a bar too', cs.length === 2 && near(cs[1].x, X(0.5)), inBars(cs, v, 144));
    await page.mouse.click(X(0.2), iy); await page.keyboard.press('Delete');
    const late = await exportWav(page);
    check('with its first half bar deleted, the first note is gone and the next bar still plays', rms(late, 0.05, BAR - 0.3) < 0.002 && rms(late, BAR + 0.05, BAR + 0.35) > 0.02, `bar 1 ${rms(late, 0.05, BAR - 0.3).toFixed(4)}, bar 2 ${rms(late, BAR + 0.05, BAR + 0.35).toFixed(3)}`);
    // (the clip runs to the end of the song, so it can only move earlier)
    await drag(page, X(2.2), iy, X(2.2) - 36, iy);
    cs = await clipBoxes(page, inst);
    const shifted = await exportWav(page), b4 = BAR * 0.75;
    check('moved a beat earlier, its notes land a beat earlier', cs.length === 1 && near(cs[0].x, X(0.25)) && rms(shifted, b4 + 0.05, b4 + 0.35) > 0.02 && rms(shifted, BAR + 0.2, BAR + b4 - 0.04) < 0.002,
      `the clip starts at ${((cs[0].x - v.x) / 144).toFixed(2)}; bar 1 beat 4 ${rms(shifted, b4 + 0.05, b4 + 0.35).toFixed(3)}, bar 2 beats 1 to 3 ${rms(shifted, BAR + 0.2, BAR + b4 - 0.04).toFixed(4)}`);
    await ctx.close();
  }

  // ── E. Groups ──
  {
    const { ctx, page } = await newPage();
    await fresh(page);
    const a = await addSound(page, 'Pad'), b = await addSound(page, 'Bass', 4, [45]);
    const v = await view(page), X = bars => v.x + bars * v.ppb;
    await blur(page);
    await page.keyboard.press('v');
    const ya = (await clipBoxes(page, a))[0], yb = (await clipBoxes(page, b))[0];
    const midA = ya.y + ya.h / 2 + 6, midB = yb.y + yb.h / 2 + 6;
    const both = async () => [...(await clipBoxes(page, a)), ...(await clipBoxes(page, b))];
    await page.mouse.click(X(1.5), midA);
    await page.keyboard.down('Shift'); await page.mouse.click(X(1.5), midB); await page.keyboard.up('Shift');
    await page.mouse.click(X(1.5), midB, { button: 'right' });
    const items = await page.getByRole('menuitem').allTextContents();
    check('two selected clips can be grouped from the right-click menu', items.some(t => /^Group these 2 clips/.test(t)), items.slice(0, 4).join(' | '));
    await page.getByRole('menuitem', { name: /^Group these 2 clips/ }).click();
    let g = await both();
    check('grouped clips carry the same group', g.length === 2 && g.every(c => c.grp) && g[0].grp === g[1].grp, g.map(c => c.grp ?? 'free').join(', '));
    await page.keyboard.press('Escape');
    check('Escape lets go of the selection', (await both()).every(c => !c.sel));
    await page.mouse.click(X(2.5), midA);
    g = await both();
    check('a click on one clip of a group selects the group', g.every(c => c.sel));
    await page.keyboard.press('Escape');
    await drag(page, X(1.5), midB, X(3.5), midB);
    g = await both();
    check('dragging one moves the whole group', g.length === 2 && g.every(c => near(c.x, X(2))) && /^Pad: bars 3 to 6\./.test(g[0].title) && /^Bass: bars 3 to 6\./.test(g[1].title), g.map(c => c.title.slice(0, 20)).join(' | '));
    await page.keyboard.press('Control+Shift+g');
    await page.keyboard.press('Escape');
    await page.mouse.click(X(3.5), midA);
    g = await both();
    check('Ctrl+Shift+G lets the clips go', g.every(c => !c.grp) && g[0].sel && !g[1].sel, g.map(c => `${c.grp ?? 'free'}${c.sel ? ' selected' : ''}`).join(', '));
    await page.keyboard.down('Shift'); await page.mouse.click(X(3.5), midB); await page.keyboard.up('Shift');
    await page.keyboard.press('Control+g');
    g = await both();
    check('Ctrl+G groups the selected clips', g.every(c => c.grp) && g[0].grp === g[1].grp, g.map(c => c.grp ?? 'free').join(', '));
    await page.keyboard.press('Control+z');
    check('Undo takes the grouping back', (await both()).every(c => !c.grp));
    await page.keyboard.press('Control+Shift+z');
    await page.keyboard.press('Escape'); await page.mouse.click(X(3.5), midA); await page.keyboard.press('Delete');
    check('Delete removes the whole group', (await both()).length === 0);
    await ctx.close();
  }

  // ── F. The EQ ──
  {
    const { ctx, page } = await newPage();
    await fresh(page);
    await addSound(page, 'Wide', 4, [45, 57, 69, 81, 93]); // A2 to A6 with harmonics: 110 Hz up to 7 kHz
    await page.getByRole('tab', { name: 'Mixer' }).click();
    await page.getByLabel(/^Effects on Wide/).click();
    await page.getByRole('tablist', { name: 'Effects' }).getByRole('tab', { name: /^EQ/ }).click();
    const band = k => page.locator(`[data-eq-band="${k}"]`), text = k => band(k).getAttribute('aria-valuetext');
    const dry = await exportWav(page);
    await band(2).focus(); for (let i = 0; i < 16; i++) await page.keyboard.press('ArrowUp');
    await band(4).focus(); for (let i = 0; i < 16; i++) await page.keyboard.press('ArrowDown');
    const shapes = await page.locator('[data-eq-shape]').evaluateAll(els => els.map(e => [e.getAttribute('data-eq-shape'), e.getAttribute('fill'), e.getAttribute('d').length]));
    check('every band is drawn as its own shape in its own colour', shapes.length >= 2 && new Set(shapes.map(s => s[1].slice(0, 7))).size === shapes.length && shapes.some(s => s[0] === '2') && shapes.some(s => s[0] === '4'), `${shapes.length} shapes: bands ${shapes.map(s => s[0]).join(', ')}`);
    const wet = await exportWav(page);
    const lift = (x, f, from = dry) => 20 * Math.log10(tone(x, f, 1, 5) / tone(from, f, 1, 5));
    const low = lift(wet, 110) - lift(wet, 7040), mid = lift(wet, 880) - lift(wet, 7040);
    check('a low boost and a mid cut are two separate moves in the sound', /low shelf at 100 Hz, \+8\.0 dB/.test(await text(2)) && /bell at 1 kHz, -8\.0 dB/.test(await text(4)) && low > 2.5 && mid < -4, `${await text(2)}; ${await text(4)}: 110 Hz ${low.toFixed(1)} dB, 880 Hz ${mid.toFixed(1)} dB against the top`);

    // Listening to one band is for the ears only: it never reaches a file
    const ear = page.getByLabel('Listen to Wide EQ band 4 on its own');
    await ear.click();
    check('Listen shows what is being heard', (await ear.getAttribute('aria-pressed')) === 'true' && (await page.locator('[data-eq-heard]').count()) === 1);
    const heard = await exportWav(page);
    check('and the export is the full mix all the same', Math.abs(20 * Math.log10(rms(heard, 1, 5) / rms(wet, 1, 5))) < 0.2 && Math.abs(lift(heard, 880, wet)) < 0.3, `${(20 * Math.log10(rms(heard, 1, 5) / rms(wet, 1, 5))).toFixed(2)} dB apart`);
    await ear.click();

    // A cut has no gain: dragging it up or down leaves it where it is
    const hb = await band(1).boundingBox(), cx1 = hb.x + hb.width / 2, cy1 = hb.y + hb.height / 2, hzOf = t => Number(/at ([\d.]+) Hz/.exec(t ?? '')?.[1]);
    await page.mouse.dblclick(cx1, cy1); // a double-click switches a cut on and off
    const cutSet = await text(1);
    await drag(page, cx1, cy1, cx1, cy1 - 60);
    const cutNow = await text(1);
    check('dragging a low cut up does not turn it into a bump', /high-pass/.test(cutSet) && /resonance 0\.71/.test(cutNow) && Math.abs(hzOf(cutNow) - hzOf(cutSet)) < 2, `${cutSet} -> ${cutNow}`);
    await page.mouse.dblclick(cx1, cy1);
    check('a double-click switches the cut off again', (await text(1)) === 'off', await text(1));

    // A band of your own, where you double-click
    const graph = await page.locator('[data-eq-graph]').boundingBox();
    await page.mouse.dblclick(graph.x + graph.width * 0.75, graph.y + graph.height * 0.25);
    const mine = await text(7);
    check('a double-click on the drawing adds a band there', (await page.locator('[data-eq-band]').count()) === 7 && /^bell at \d(\.\d+)? kHz, \+\d/.test(mine ?? ''), mine);
    const more = await exportWav(page), top = lift(more, 3520, wet) - lift(more, 110, wet);
    check('and the new band is heard', top > 3, `3.5 kHz up ${top.toFixed(1)} dB`);
    await page.getByLabel('Add a band to Wide EQ').click();
    check('the + button adds one too, in the middle', (await page.locator('[data-eq-band]').count()) === 8 && /^bell at 1 kHz, 0\.0 dB|^bell at 1 kHz/.test((await text(8)) ?? ''), await text(8));
    await page.getByLabel('Remove band 8 from Wide EQ').click();
    await band(7).focus();
    await page.getByLabel('Remove band 7 from Wide EQ').click();
    const back = await exportWav(page);
    check('bands you added can be removed again', (await page.locator('[data-eq-band]').count()) === 6 && Math.abs(lift(back, 3520, wet)) < 0.4, `${lift(back, 3520, wet).toFixed(2)} dB from before`);
    check('the six standing bands cannot be removed', (await page.getByLabel(/^Remove band/).count()) === 0);
    await ctx.close();
  }

  // ── G. A phone ──
  {
    const { ctx, page } = await newPage(true);
    const b = await playerBar(page);
    check('on a phone the player bar is gone as well, and the page keeps room for the site menu only', b.found && !b.shown && b.pad === '44px', JSON.stringify(b));
    check('the phone layout does not scroll sideways', !b.wide);
    check('the Hand tool and the marker button are in the phone toolbar', (await page.getByRole('button', { name: 'Hand tool (H)' }).count()) === 1 && (await page.getByRole('button', { name: /^Add a marker/ }).count()) === 1);
    await ctx.close();
  }

  check('no errors on the page', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  check('the test ran to the end', false, String(e?.message ?? e).slice(0, 400));
} finally {
  await browser.close();
}
const failed = results.filter(r => !r).length;
console.log(`\n${results.length - failed} of ${results.length} passed`);
process.exit(failed ? 1 : 0);
