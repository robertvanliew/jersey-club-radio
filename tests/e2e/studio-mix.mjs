// Per-drum EQ, the radio tab and automation, in a real browser against the dev server (npm run dev).
//
//   node tests/e2e/studio-mix.mjs [--url http://localhost:5173/studio]
//
// A. Per-drum EQ: each drum of the Beat has an EQ of its own. A cut on the kick is heard in the
//    export, leaves the other drums alone, and leaves the Beat's own EQ flat. The drum row's EQ
//    button opens the Mixer on that drum, and the setting survives a reload.
// B. The radio tab: fixed to the middle of the right edge; a press starts the station and brings
//    the player bar back at the bottom, with the Studio making room; a second press puts it away.
// C. Envelopes: a volume line drawn over the Beat track fades the export; points are added, dragged,
//    removed, undone, erased, drawn, cleared and hidden; the line survives a reload.
// D. Pan and filter lines are heard in a stereo export.
// E. A phone: the drum EQ button and the radio tab are there too.
// F. The mouse wheel zooms on the pointer (Shift + wheel scrolls), and the tempo-synced delay is
//    heard in the export, with a Delay send envelope bringing it in and out.
import { parseArgs } from 'node:util';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { wav, wavStereo, chord } from './wav.mjs';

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
  // Permissions-policy notices come from third-party embeds; 404s and 429s from the live station API;
  // the dev server's own reload socket drops when a context closes
  page.on('console', m => { if (m.type() === 'error' && !/404|429|Failed to load resource|Permissions policy violation|ipapi.co|media resource|MEDIA_ERR|ws:\/\/localhost/i.test(m.text())) errors.push(m.text()); });
  page.on('dialog', d => d.accept());
  // the live station's requests can keep the network busy, so wait for the Studio itself rather than for quiet
  await page.goto(args.url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-radio-tab]', { timeout: 30000 });
  const notice = page.getByLabel('Dismiss consent banner');
  await notice.waitFor({ timeout: 4000 }).then(() => (phone ? notice.tap() : notice.click())).catch(() => {});
  return { ctx, page };
}
const fresh = async page => { await page.getByLabel('New project').click(); await page.getByRole('button', { name: 'Clear and start new' }).click(); };
const dir = mkdtempSync(join(tmpdir(), 'jcs-mix-'));
let n = 0;
/** Press WAV and read the download back: the middle, and left and right on their own, -1..1 */
async function exportWav(page) {
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.getByRole('button', { name: 'WAV', exact: true }).click()]);
  const file = join(dir, `${n++}.wav`); await download.saveAs(file);
  const b = readFileSync(file), ch = b.readUInt16LE(22), sr = b.readUInt32LE(24), frames = (b.length - 44) / 2 / ch, d = new Float32Array(frames), l = new Float32Array(frames), r = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let s = 0; for (let c = 0; c < ch; c++) s += b.readInt16LE(44 + (i * ch + c) * 2);
    d[i] = s / ch / 32768; l[i] = b.readInt16LE(44 + i * ch * 2) / 32768; r[i] = b.readInt16LE(44 + (i * ch + (ch > 1 ? 1 : 0)) * 2) / 32768;
  }
  return { d, l, r, sr, ch };
}
const rmsOf = (d, sr, t0, t1) => { let s = 0; const a = Math.floor(t0 * sr), z = Math.min(d.length, Math.floor(t1 * sr)); for (let i = a; i < z; i++) s += d[i] * d[i]; return Math.sqrt(s / Math.max(1, z - a)); };
const rms = (x, t0, t1) => rmsOf(x.d, x.sr, t0, t1);
const dB = (a, b) => 20 * Math.log10(Math.max(a, 1e-9) / Math.max(b, 1e-9));
const tone = ({ d, sr }, f, t0, t1) => { const k = 2 * Math.cos((2 * Math.PI * f) / sr); let s1 = 0, s2 = 0; const a = Math.floor(t0 * sr), z = Math.min(d.length, Math.floor(t1 * sr)); for (let i = a; i < z; i++) { const s0 = d[i] + k * s1 - s2; s2 = s1; s1 = s0; } return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - k * s1 * s2)) / Math.max(1, z - a); };
const drag = async (page, x0, y0, x1, y1) => {
  await page.mouse.move(x0, y0); await page.mouse.down();
  await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 6 }); await page.mouse.move(x1, y1, { steps: 6 }); await page.mouse.up();
};
const idle = page => page.waitForFunction(() => !/Fitting|Reading|Rendering|Adding/.test(document.querySelector('[role=status]')?.textContent ?? ''), null, { timeout: 30000 }).catch(() => {});
/** Song shortcuts are not read while a field has the keyboard: let go of it */
const blur = page => page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
const hint = page => page.locator('[role=status]').textContent();
const ppbOf = page => page.locator('[aria-label="Timeline zoom"]').inputValue().then(Number);
/** Put kicks on the four beats of bar 1 of the pattern (and hats off the beat when asked) */
async function steps(page, lanes) {
  await page.getByRole('tab', { name: 'Beat editor' }).click();
  for (const [lane, at] of lanes) for (const s of at) await page.getByLabel(new RegExp(`^${lane} step ${s},`)).click();
  await blur(page);
}
const pts = page => page.locator('[data-auto-pt]');
const ptBoxes = page => pts(page).evaluateAll(els => els.map(e => { const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, text: e.getAttribute('aria-valuetext') }; }).sort((a, b) => a.x - b.x));
const saved = page => page.evaluate(() => JSON.parse(localStorage.getItem('jcr-studio-v2') ?? '{}'));
const playerBar = page => page.locator('div.fixed.z-50.left-0.right-0[class*="bottom-"]').first();

try {
  // ── A. Per-drum EQ ──
  {
    const { ctx, page } = await newPage();
    await fresh(page);
    await steps(page, [['Kick', [1, 5, 9, 13]], ['Hat', [3, 7, 11, 15]]]);
    const dry = await exportWav(page);
    check('the beat plays: kicks and hats in the export', rms(dry, 0, BAR) > 0.02 && tone(dry, 8000, 0, BAR) > 0, `rms ${rms(dry, 0, BAR).toFixed(3)}`);

    // The EQ button on the kick's row opens the Mixer on the kick's own EQ
    await page.getByLabel(/^EQ for Kick/).first().click();
    const picker = page.getByRole('group', { name: 'Which EQ' }), kickBtn = picker.getByRole('button', { name: /^Kick EQ/ });
    check('the kick row\'s EQ button opens the Mixer on the kick\'s EQ', (await page.getByRole('tab', { name: 'Mixer' }).getAttribute('aria-selected')) === 'true' && (await kickBtn.getAttribute('aria-pressed')) === 'true' && (await picker.getByRole('button').count()) === 8);
    const band = k => page.locator(`[data-eq-band="${k}"]`), text = k => band(k).getAttribute('aria-valuetext');
    await band(2).focus(); for (let i = 0; i < 16; i++) await page.keyboard.press('ArrowDown');
    check('a low cut on the kick', /low shelf at 100 Hz, -8\.0 dB/.test(await text(2)), await text(2));
    const wet = await exportWav(page);
    const kickDrop = dB(rms(wet, 0, BAR), rms(dry, 0, BAR)), hatMove = dB(tone(wet, 8000, 0, BAR), tone(dry, 8000, 0, BAR));
    check('the cut is heard on the kick', kickDrop < -1.5, `${kickDrop.toFixed(1)} dB`);
    check('and the hats are left alone', Math.abs(hatMove) < 1, `${hatMove.toFixed(2)} dB at 8 kHz`);
    check('the kick\'s button shows it is on', (await kickBtn.getAttribute('aria-label')) === 'Kick EQ (on)');
    await picker.getByRole('button', { name: 'Whole beat' }).click();
    check('the Beat\'s own EQ is still flat', /low shelf at 100 Hz, 0\.0 dB/.test(await text(2)), await text(2));
    await picker.getByRole('button', { name: /^Clap EQ/ }).click();
    check('and so is the clap\'s', /low shelf at 100 Hz, 0\.0 dB/.test(await text(2)), await text(2));
    await page.getByRole('tab', { name: 'Beat editor' }).click();
    check('the drum row says its EQ is on', (await page.getByLabel('EQ for Kick (on)').count()) >= 1);
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByLabel('Dismiss consent banner').click().catch(() => {});
    await page.getByRole('tab', { name: 'Beat editor' }).click();
    check('the kick EQ is saved with the project', (await page.getByLabel('EQ for Kick (on)').count()) >= 1 && (await saved(page)).laneEq?.kick?.bands?.length >= 6);
    await ctx.close();
  }

  // ── B. The radio tab ──
  {
    const { ctx, page } = await newPage();
    const tab = page.locator('[data-radio-tab]'), box = await tab.boundingBox();
    check('the radio tab sits in the middle of the right edge', box && Math.abs(box.x + box.width - 1440) < 1 && Math.abs(box.y + box.height / 2 - 450) < 24, JSON.stringify(box));
    check('the player bar is away while the Studio has the page', !(await playerBar(page).isVisible()) && (await tab.getAttribute('aria-pressed')) === 'false');
    const frameBefore = (await page.locator('[data-tool]').boundingBox()).height;
    await tab.click();
    await page.waitForTimeout(600);
    const bar = playerBar(page), barBox = await bar.boundingBox();
    check('a press brings the player back at the bottom', (await bar.isVisible()) && barBox && barBox.y > 700 && (await tab.getAttribute('aria-pressed')) === 'true' && (await page.evaluate(() => 'studioRadio' in document.documentElement.dataset)), JSON.stringify(barBox));
    const frameAfter = (await page.locator('[data-tool]').boundingBox()).height;
    check('and the Studio makes room for it', frameAfter < frameBefore - 40, `${frameBefore} -> ${frameAfter}`);
    check('the station is asked to play', /radio/i.test(await hint(page)) && (await page.locator('div.fixed.z-50 button[aria-label=Pause], div.fixed.z-50 button[aria-label=Play]').count()) >= 1, await hint(page));
    await tab.click();
    await page.waitForTimeout(300);
    check('a second press puts it away again', !(await bar.isVisible()) && (await tab.getAttribute('aria-pressed')) === 'false' && !(await page.evaluate(() => 'studioRadio' in document.documentElement.dataset)));
    await ctx.close();
  }

  // ── C. Automation on the Beat ──
  {
    const { ctx, page } = await newPage();
    await fresh(page);
    await steps(page, [['Kick', [1, 5, 9, 13]]]);
    const dry = await exportWav(page);
    const btn = page.getByLabel(/^Automation for Beat/);
    await btn.click();
    const lane = page.locator('[data-lane="beat"] [data-auto-lane="beat"]');
    check('the Beat\'s automation button draws a volume envelope over the track itself', (await lane.getAttribute('data-auto-param')) === 'vol' && (await btn.getAttribute('aria-pressed')) === 'true' && (await page.getByLabel('Beat automation lane').inputValue()) === 'vol' && (await page.locator('[data-auto-row]').count()) === 0);
    await page.keyboard.press('d'); // Draw: a press anywhere on the track puts a point there
    const lb = await lane.boundingBox(), ppb = await ppbOf(page);
    await page.mouse.click(lb.x + 2, lb.y + 3); // bar 1, the top: +5 dB
    await page.mouse.click(lb.x + 8 * ppb, lb.y + lb.height - 3); // bar 9, the bottom: silence
    const two = await ptBoxes(page);
    check('a press adds a point; the readout says what it does', two.length === 2 && /\+[45]\.\d dB at bar 1\b/.test(two[0].text) && /(-inf|-\d\d(\.\d)?) dB at bar 9\b/.test(two[1].text) && /Beat volume/.test(await hint(page)), two.map(p => p.text).join('; '));
    await page.keyboard.press('v');
    // with the envelope shown, the clip under it is still a clip: a press away from the line grabs the clip, not the line
    await page.mouse.click(lb.x + 4 * ppb, lb.y + lb.height - 8);
    check('a press away from the line still works on the clip', (await pts(page).count()) === 2 && (await page.locator('[data-clip="beat"][data-selected]').count()) === 1);
    check('the header button shows the line', /\(drawn\)$/.test(await btn.getAttribute('aria-label')) && /Volume •/.test(await page.getByLabel('Beat automation lane').locator('option[value=vol]').textContent()));
    const wet = await exportWav(page);
    const up = dB(rms(wet, 0, BAR), rms(dry, 0, BAR)), down = dB(rms(wet, 12 * BAR, 13 * BAR), rms(dry, 12 * BAR, 13 * BAR));
    check('the line is heard: louder at the start, gone by the end', up > 1.5 && down < -20, `bar 1 ${up.toFixed(1)} dB, bar 13 ${down.toFixed(1)} dB`);

    // Points move, and Undo puts them back
    await drag(page, two[1].x, two[1].y, two[1].x - 4 * ppb, two[1].y - lb.height / 2);
    const moved = await ptBoxes(page);
    check('a point drags to a new bar and value', moved.length === 2 && Math.abs(moved[1].x - (two[1].x - 4 * ppb)) < 3 && /at bar 5\b/.test(moved[1].text) && !/-\d\d dB/.test(moved[1].text), moved[1].text);
    await page.getByLabel('Undo').first().click();
    const back = await ptBoxes(page);
    check('Undo puts it back', back.length === 2 && Math.abs(back[1].x - two[1].x) < 2 && /at bar 9\b/.test(back[1].text), back[1]?.text);
    await page.mouse.dblclick(back[0].x, back[0].y);
    check('a double-click removes a point', (await pts(page).count()) === 1);
    await page.keyboard.press('e');
    const left = (await ptBoxes(page))[0];
    await drag(page, left.x, left.y, lb.x + 2, left.y);
    check('Erase sweeps points away', (await pts(page).count()) === 0 && !(await btn.getAttribute('aria-label')).includes('(drawn)'));
    await page.keyboard.press('d');
    await drag(page, lb.x + 2, lb.y + lb.height * 0.3, lb.x + 8 * ppb + 2, lb.y + lb.height * 0.3);
    const drawn = await pts(page).count();
    check('Draw paints a point on every grid step it passes', drawn >= 8 && drawn <= 10, `${drawn} points`);

    // The line is part of the project
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByLabel('Dismiss consent banner').click().catch(() => {});
    const s = await saved(page);
    check('the line is saved with the project', /\(drawn\)$/.test(await btn.getAttribute('aria-label')) && (s.beat?.auto?.vol?.length ?? 0) === drawn, `${s.beat?.auto?.vol?.length} saved points`);

    // The lane's own controls: which setting, clear, hide
    await btn.click();
    await page.getByLabel('Beat automation lane').selectOption('pan');
    check('the lane switches to another setting', (await lane.getAttribute('data-auto-param')) === 'pan' && (await pts(page).count()) === 0 && (await page.getByLabel('Clear Beat pan automation').isDisabled()));
    await page.getByLabel('Beat automation lane').selectOption('vol');
    await page.getByLabel('Clear Beat volume automation').click();
    check('Clear empties the line', (await pts(page).count()) === 0 && !(await btn.getAttribute('aria-label')).includes('(drawn)'));
    await page.getByLabel('Hide Beat automation').click();
    check('Hide takes the envelope off the track', (await page.locator('[data-auto-lane]').count()) === 0 && (await btn.getAttribute('aria-pressed')) === 'false');
    await blur(page);
    await page.locator('[data-lane="beat"]').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('a');
    check('A shows it again for the selected track', (await page.locator('[data-auto-lane="beat"]').count()) === 1);
    await ctx.close();
  }

  // ── D. Pan and filter, heard in a stereo export ──
  {
    const { ctx, page } = await newPage();
    await fresh(page);
    const c = chord([45, 57, 69, 81, 93], BAR * 4);
    await page.locator('input[aria-label="Import audio or MIDI files"]').setInputFiles({ name: 'Wide.wav', mimeType: 'audio/wav', buffer: wavStereo(c, c) });
    await page.waitForFunction(() => document.querySelectorAll('[data-lane]').length > 1, null, { timeout: 20000 });
    await idle(page);
    const id = await page.locator('[data-lane]').last().getAttribute('data-lane');
    const dry = await exportWav(page);
    check('a stereo file exports in stereo, even on both sides', dry.ch === 2 && Math.abs(dB(rmsOf(dry.l, dry.sr, 1, 4), rmsOf(dry.r, dry.sr, 1, 4))) < 0.3);
    await page.getByLabel(/^Automation for Wide/).click();
    const lane = page.locator(`[data-auto-lane="${id}"]`), sel = page.getByLabel('Wide automation lane');
    await sel.selectOption('pan');
    await blur(page); await page.keyboard.press('d');
    const lb = await lane.boundingBox(), ppb = await ppbOf(page);
    await page.mouse.click(lb.x + 2, lb.y + lb.height - 4); // hard left from the start
    check('a pan point reads out where it points', /(9\d|100)% left at bar 1\b/.test((await ptBoxes(page))[0]?.text ?? ''), (await ptBoxes(page))[0]?.text);
    const left = await exportWav(page);
    check('a pan line moves the sound to the left', dB(rmsOf(left.r, left.sr, 1, 4), rmsOf(left.l, left.sr, 1, 4)) < -15, `right is ${dB(rmsOf(left.r, left.sr, 1, 4), rmsOf(left.l, left.sr, 1, 4)).toFixed(1)} dB under left`);
    await sel.selectOption('filter');
    await page.mouse.click(lb.x + 2, lb.y + lb.height - 4); // low-pass all the way
    check('a filter point reads out as a low-pass', /low-pass (9\d|100)% at bar 1\b/.test((await ptBoxes(page))[0]?.text ?? ''), (await ptBoxes(page))[0]?.text);
    const dark = await exportWav(page);
    const hi = dB(tone(dark, 1760, 1, 4), tone(left, 1760, 1, 4)), lo = dB(tone(dark, 110, 1, 4), tone(left, 110, 1, 4));
    check('a filter line darkens the sound', hi < -6 && lo > hi + 4, `1760 Hz ${hi.toFixed(1)} dB, 110 Hz ${lo.toFixed(1)} dB`);
    await page.mouse.click(lb.x + 4 * ppb, lb.y + 1); // and opens again by bar 5: the middle of the lane is open, the top a high-pass
    const openAgain = await exportWav(page);
    check('the line runs from one point to the next', dB(tone(openAgain, 1760, 3, 4), tone(dark, 1760, 3, 4)) > 6, `${dB(tone(openAgain, 1760, 3, 4), tone(dark, 1760, 3, 4)).toFixed(1)} dB back at 1760 Hz in bar 4`);
    await ctx.close();
  }

  // ── E. A phone ──
  {
    const { ctx, page } = await newPage(true); // a new context starts with an empty project
    const tab = page.locator('[data-radio-tab]'), box = await tab.boundingBox();
    check('the radio tab is on the phone\'s right edge too', box && Math.abs(box.x + box.width - 390) < 1 && box.width <= 40);
    await page.getByRole('tab', { name: 'Beat' }).tap();
    const eq = page.getByLabel(/^EQ for Kick/).first();
    check('the drum controls have an EQ button', (await eq.count()) >= 1);
    await eq.tap();
    const picker = page.getByRole('group', { name: 'Which EQ' });
    check('it opens the Mixer on that drum', (await picker.getByRole('button', { name: /^Kick EQ/ }).getAttribute('aria-pressed')) === 'true');
    await tab.tap();
    await page.waitForTimeout(600);
    check('the radio comes up at the bottom of the phone', (await playerBar(page).isVisible()) && (await tab.getAttribute('aria-pressed')) === 'true');
    await ctx.close();
  }

  // ── F. The wheel, and the delay ──
  {
    const { ctx, page } = await newPage();
    await fresh(page);
    const c = chord([57, 64, 69], BAR); // one bar, then nothing: room for the echoes
    await page.locator('input[aria-label="Import audio or MIDI files"]').setInputFiles({ name: 'Hit.wav', mimeType: 'audio/wav', buffer: wav(c) });
    await page.waitForFunction(() => document.querySelectorAll('[data-lane]').length > 1, null, { timeout: 20000 });
    await idle(page);
    const id = await page.locator('[data-lane]').last().getAttribute('data-lane');
    const sc = page.locator('[data-tool]'), lane = page.locator(`[data-lane="${id}"]`), lb = await lane.boundingBox();
    const z0 = await ppbOf(page), x = lb.x + 3 * z0;
    await page.mouse.move(x, lb.y + lb.height / 2);
    for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(80); }
    const z1 = await ppbOf(page), cb = await page.locator(`[data-clip="${id}"]`).first().boundingBox();
    check('the mouse wheel zooms in on the pointer', z1 > z0 * 1.8 && Math.abs(cb.x + cb.width - (x - 2 * z1)) < 4, `${z0} to ${z1} px a bar; the clip ends ${Math.round(cb.x + cb.width - (x - 2 * z1))}px off`);
    const left0 = await sc.evaluate(el => el.scrollLeft);
    await page.keyboard.down('Shift'); await page.mouse.wheel(0, 300); await page.waitForTimeout(100); await page.keyboard.up('Shift');
    const left1 = await sc.evaluate(el => el.scrollLeft);
    check('Shift + wheel scrolls along the song', left1 > left0 + 100, `${left0} -> ${left1}`);
    const hb = await sc.boundingBox();
    await page.mouse.move(hb.x + 60, lb.y + lb.height / 2);
    await page.mouse.wheel(0, -100); await page.waitForTimeout(100);
    check('over the track headers the wheel does not zoom', (await ppbOf(page)) === z1);
    await page.mouse.wheel(0, 100); await page.waitForTimeout(100);

    // The delay: repeats after the hit, in time, that a send envelope can take away
    const dry = await exportWav(page);
    const tail = w => rms(w, BAR + 0.05, 2 * BAR), hit = w => rms(w, 0.05, BAR);
    check('a one-bar hit leaves bar 2 silent', tail(dry) < hit(dry) * 0.02, `tail ${tail(dry).toFixed(4)}, hit ${hit(dry).toFixed(3)}`);
    await page.getByRole('tab', { name: 'Mixer' }).click();
    await page.getByLabel(/^Effects on Hit/).click();
    await page.getByRole('tablist', { name: 'Effects' }).getByRole('tab', { name: /^Delay/ }).click();
    await page.getByLabel('Hit delay', { exact: true }).click();
    const onHint = await hint(page);
    await page.getByLabel('Hit delay time').selectOption('1'); // quarter notes
    check('the delay switches on, in time with the song', /delay on/.test(onHint) && /1\/4 notes/.test(await hint(page)) && (await page.getByLabel('Hit delay', { exact: true }).getAttribute('aria-pressed')) === 'true', `${onHint} ${await hint(page)}`);
    const wet = await exportWav(page);
    // a quarter note at 140 is 0.43 s: the first repeat lands at the start of bar 2 (the hit is a bar long), the second a beat later
    const beat = BAR / 4, rep = (w, k) => rms(w, BAR + k * beat + 0.02, BAR + (k + 1) * beat - 0.02);
    check('the repeats are heard after the hit, one beat apart and fading', tail(wet) > hit(dry) * 0.08 && rep(wet, 0) > rep(wet, 2) * 1.3, `tail ${tail(wet).toFixed(3)}: beats ${[0, 1, 2, 3].map(k => rep(wet, k).toFixed(3)).join(', ')}`);
    await sc.evaluate(el => { el.scrollLeft = 0; }); // back to bar 1 after the wheel checks
    await page.getByLabel(/^Automation for Hit/).click();
    await page.getByLabel('Hit automation lane').selectOption('delay');
    await blur(page); await page.keyboard.press('d');
    const eb = await page.locator(`[data-auto-lane="${id}"]`).boundingBox();
    await page.mouse.click(eb.x + 2, eb.y + eb.height - 4); // the send at nothing
    check('a delay send point reads out as a percentage', /^0% at bar 1\b/.test((await ptBoxes(page))[0]?.text ?? ''), (await ptBoxes(page))[0]?.text);
    const off = await exportWav(page);
    check('a send line at nothing takes the repeats away', tail(off) < hit(dry) * 0.02, `tail ${tail(off).toFixed(4)}`);
    await ctx.close();
  }
} catch (e) {
  check(`no crash (${e.message.split('\n').slice(0, 8).join(' | ')})`, false);
  console.log(e.stack.split('\n').filter(l => /studio-mix/.test(l)).join('\n'));
}

check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
await browser.close();
const bad = results.filter(r => !r).length;
console.log(`\n${results.length - bad}/${results.length} checks passed`);
process.exit(bad ? 1 : 0);
