// Studio editing, in a real browser against the dev server (npm run dev).
//
//   node tests/e2e/studio-edit.mjs [--url http://localhost:5173/studio]
//
// A. On the starter song: Space always plays (it never flips the step in focus), the loop bar
//    stretches from its ends, Draw stretches a clip instead of moving it, several clips can be
//    selected and deleted, the pattern has its own length, the tempo number drags, the project key
//    moves the loops, the sampler and the effects follow the highlighted track, and the export
//    never hard-clips.
// C. Tracks: the Add track menu, an empty track and a take recorded onto it, the right-click
//    menus (duplicate a track, split a clip), a quiet file's waveform, and the offer to match the
//    project key to an imported song.
// B. On your own audio, checked in the exported WAV: the project key and a clip's own transpose
//    really change the pitch, fades shape the level, and the sidechain ducks. A long file still
//    shows its waveform when zoomed right in.
import { parseArgs } from 'node:util';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { wav, wavStereo, chord } from './wav.mjs';

const { values: args } = parseArgs({ options: { url: { type: 'string', default: 'http://localhost:5173/studio' } } });
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const PPB = 72, BAR = 240 / 140, BEAT = 60 / 140;

/** A one-track MIDI file: kicks (drum-map note 36) on these 16th steps */
function midi(steps16, ppq = 480) {
  const vlq = n => { const out = [n & 127]; while ((n >>= 7)) out.unshift((n & 127) | 128); return out; };
  const ev = []; let at = 0;
  for (const s of steps16) { const t = s * (ppq / 4); ev.push(...vlq(t - at), 0x99, 36, 100, ...vlq(ppq / 8), 0x89, 36, 0); at = t + ppq / 8; }
  ev.push(0, 0xff, 0x2f, 0);
  const u32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  return Buffer.from([0x4d, 0x54, 0x68, 0x64, ...u32(6), 0, 0, 0, 1, ppq >> 8, ppq & 255, 0x4d, 0x54, 0x72, 0x6b, ...u32(ev.length), ...ev]);
}

// A fake microphone (Chrome plays a test tone into it), so recording can be checked without asking for one
const browser = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const errors = [];
async function newPage(scale = 1) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: scale, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(e.message));
  // Permissions-policy notices come from third-party embeds; 404s and 429s from the live station API
  page.on('console', m => { if (m.type() === 'error' && !/404|429|Failed to load resource|Permissions policy violation|ipapi.co/.test(m.text())) errors.push(m.text()); });
  page.on('dialog', d => d.accept());
  return { ctx, page };
}
const dir = mkdtempSync(join(tmpdir(), 'jcs-edit-'));
let n = 0;
/** Press WAV and read the download back: mono samples, -1..1 */
async function exportWav(page) {
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.getByRole('button', { name: 'WAV', exact: true }).click()]);
  const file = join(dir, `${n++}.wav`); await download.saveAs(file);
  const b = readFileSync(file), ch = b.readUInt16LE(22), sr = b.readUInt32LE(24), frames = (b.length - 44) / 2 / ch, d = new Float32Array(frames);
  for (let i = 0; i < frames; i++) { let s = 0; for (let c = 0; c < ch; c++) s += b.readInt16LE(44 + (i * ch + c) * 2); d[i] = s / ch / 32768; }
  let peak = 0; for (let i = 44; i < b.length; i += 2) peak = Math.max(peak, Math.abs(b.readInt16LE(i)));
  // left and right on their own, for the checks that are about the stereo picture
  const l = new Float32Array(frames), rt = new Float32Array(frames);
  for (let i = 0; i < frames; i++) { l[i] = b.readInt16LE(44 + i * ch * 2) / 32768; rt[i] = b.readInt16LE(44 + (i * ch + (ch > 1 ? 1 : 0)) * 2) / 32768; }
  return { d, sr, peak: peak / 32768, l, r: rt };
}
const rms = ({ d, sr }, t0, t1) => { let s = 0; const a = Math.floor(t0 * sr), z = Math.min(d.length, Math.floor(t1 * sr)); for (let i = a; i < z; i++) s += d[i] * d[i]; return Math.sqrt(s / Math.max(1, z - a)); };
/** How much of one frequency is in a stretch of audio (Goertzel) */
const tone = ({ d, sr }, f, t0, t1) => { const w = (2 * Math.PI * f) / sr, k = 2 * Math.cos(w); let s1 = 0, s2 = 0; const a = Math.floor(t0 * sr), z = Math.min(d.length, Math.floor(t1 * sr)); for (let i = a; i < z; i++) { const s0 = d[i] + k * s1 - s2; s2 = s1; s1 = s0; } return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - k * s1 * s2)) / Math.max(1, z - a); };
const hz = m => 440 * 2 ** ((m - 69) / 12);
const drag = async (page, x0, y0, x1, y1, mods = []) => {
  for (const k of mods) await page.keyboard.down(k);
  await page.mouse.move(x0, y0); await page.mouse.down(); await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 6 }); await page.mouse.move(x1, y1, { steps: 6 }); await page.mouse.up();
  for (const k of mods) await page.keyboard.up(k);
};
const setRange = (loc, v) => loc.evaluate((el, val) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(val)); el.dispatchEvent(new Event('input', { bubbles: true })); }, v);
/** Canvases inside matching elements that are on screen: how many, how many have something drawn, and the widest */
const inked = (page, sel) => page.evaluate(s => {
  const out = { seen: 0, drawn: 0, widest: 0 };
  for (const c of document.querySelectorAll(`${s} canvas`)) {
    const r = c.getBoundingClientRect();
    if (r.right < 0 || r.left > innerWidth || r.width < 2 || r.height < 2) continue;
    out.seen++; out.widest = Math.max(out.widest, c.width);
    const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    for (let i = 3; i < px.length; i += 4) if (px[i]) { out.drawn++; break; }
  }
  return out;
}, sel);
const transport = page => page.locator('button[title="Play / stop (Space)"]');
/** The tabs inside the mixer's effects panel: EQ, Compressor, Sidechain */
const fxTab = (page, name) => page.getByRole('tablist', { name: 'Effects' }).getByRole('tab', { name });
/** True when the element is really on screen: not scrolled out of its panel or covered */
const reachable = loc => loc.evaluate(el => { const b = el.getBoundingClientRect(), hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return b.width > 0 && !!hit && (hit === el || el.contains(hit) || hit.contains(el)); });
const playing = async page => (await transport(page).getAttribute('aria-label')) === 'Stop';
const idle = page => page.waitForFunction(() => !/Fitting|Reading|Rendering|Adding/.test(document.querySelector('[role=status]')?.textContent ?? ''), null, { timeout: 30000 }).catch(() => {});

try {
  // ── A. The starter song ──
  {
    const { ctx, page } = await newPage();
    await page.goto(args.url, { waitUntil: 'networkidle' });
    await page.locator('[title^="Harbor Static Bell: bars 9 to 12"]').waitFor({ timeout: 15000 });
    const status = page.locator('[role=status]').first();

    // Space plays, and the step you just clicked stays as you left it
    const cell = page.getByLabel(/^Kick step 2,/);
    const was = await cell.getAttribute('aria-pressed');
    await cell.click();
    const set = await cell.getAttribute('aria-pressed');
    check('clicking a step turns it on', set !== was && set === 'true', `${was} to ${set}`);
    await page.keyboard.press('Space'); await page.waitForTimeout(500);
    check('Space plays with a step in focus', await playing(page));
    check('Space leaves the step alone', (await cell.getAttribute('aria-pressed')) === set);
    await page.keyboard.press('Space'); await page.waitForTimeout(300);
    check('Space stops, step still there', !(await playing(page)) && (await cell.getAttribute('aria-pressed')) === set);

    // The loop bar: drag its right end out, then its left end in
    const strip = await page.locator('[data-loop-strip]').boundingBox(), left = strip.x, y = strip.y + 7;
    const region = () => page.locator('[data-loop-region]').evaluate(el => [parseFloat(el.style.left), parseFloat(el.style.width)]);
    await drag(page, left + 3.8 * PPB, y, left + 7.9 * PPB, y);
    check('dragging the end of the loop bar makes it longer, from the same start', (await region()).join() === [0, 8 * PPB].join(), `left ${(await region())[0]}px, ${(await region())[1] / PPB} bars`);
    await drag(page, left + 0.1 * PPB, y, left + 2.1 * PPB, y);
    check('dragging the start of the loop bar moves only the start', (await region()).join() === [2 * PPB, 6 * PPB].join(), `starts at bar ${(await region())[0] / PPB + 1}, ${(await region())[1] / PPB} bars`);
    await page.keyboard.press('l'); // loop off again

    // Draw: dragging out of a clip stretches it, it does not slide along
    // (the timeline scrolls, so positions are read fresh each time)
    const tl = async () => (await page.locator('[data-loop-strip]').boundingBox()).x;
    await page.locator('[title^="Harbor Static Bell: bars 9 to 12"]').scrollIntoViewIfNeeded();
    const bell = await page.locator('[title^="Harbor Static Bell: bars 9 to 12"]').boundingBox();
    await drag(page, bell.x + bell.width / 2, bell.y + 30, (await tl()) + 14.5 * PPB, bell.y + 30);
    check('Draw stretches a clip to where you drag', (await page.locator('[title^="Harbor Static Bell: bars 9 to 15"]').count()) === 1, await page.locator('[data-clip][title^="Harbor Static Bell"]').first().getAttribute('title').then(t => t?.split('.')[0]));

    // Several clips: Shift-click, Delete, one undo
    await page.keyboard.press('v');
    const b808 = page.locator('[title^="Harbor Static 808: bars"]');
    await page.locator('[title^="Harbor Static 808: bars 5 to 12"]').click();
    await page.locator('[title^="Harbor Static 808: bars 15 to 16"]').click({ modifiers: ['Shift'] });
    check('Shift-click selects a second clip', (await page.locator('[data-selected]').count()) === 2);
    await page.keyboard.press('Delete');
    check('Delete removes every selected clip', (await b808.count()) === 0);
    await page.keyboard.press('Control+z');
    check('one undo brings them all back', (await b808.count()) === 2);
    // and a box dragged over empty space picks up what it crosses
    await page.locator('[data-loop-strip]').evaluate(el => el.closest('.overflow-auto').scrollTo(0, 0));
    const lanes = page.locator('[data-lane]'), tex = await lanes.nth(2).boundingBox(), bass = await lanes.nth(3).boundingBox(), l2 = await tl();
    await drag(page, l2 + 4.5 * PPB, tex.y + 20, l2 + 12.5 * PPB, bass.y + 40);
    check('a box selects the clips it crosses', (await page.locator('[data-selected]').count()) === 2, `${await page.locator('[data-selected]').count()} selected`);
    await page.keyboard.press('Escape');
    check('Esc lets go of the selection', (await page.locator('[data-selected]').count()) === 0);
    await page.keyboard.press('d');

    // Pattern length is its own thing; song length sits at the top of the tracks
    const song = page.getByLabel('Song length');
    const songWas = await song.inputValue();
    await page.getByRole('tab', { name: 'Beat editor' }).click();
    await page.getByLabel('Pattern length').selectOption('4');
    check('pattern is 4 bars, song length untouched', (await page.getByLabel('Pattern length').inputValue()) === '4' && (await song.inputValue()) === songWas, `song ${await song.inputValue()} bars`);
    await page.getByRole('button', { name: '3-4', exact: true }).click();
    check('bars 3 and 4 of the pattern can be edited', await page.getByLabel(/^Kick step 33,/).isVisible());
    const songY = (await song.boundingBox()).y, dockY = (await page.getByRole('tablist', { name: 'Panels' }).boundingBox()).y;
    check('one song length control, above the pattern', (await song.count()) === 1 && songY < dockY);
    await page.keyboard.press('Space'); await page.waitForTimeout(700);
    check('a 4-bar pattern plays', await playing(page));
    await page.keyboard.press('Space');
    await page.getByLabel('Pattern length').selectOption('2');

    // Tempo: drag the number
    const tempo = page.getByLabel('Tempo in BPM'), tb = await tempo.boundingBox();
    await drag(page, tb.x + tb.width / 2, tb.y + tb.height / 2, tb.x + tb.width / 2, tb.y + tb.height / 2 - 40);
    check('dragging the tempo up raises it', (await tempo.inputValue()) === '150', await tempo.inputValue());
    await drag(page, tb.x + tb.width / 2, tb.y + tb.height / 2, tb.x + tb.width / 2, tb.y + tb.height / 2 + 40);
    check('dragging it down lowers it', (await tempo.inputValue()) === '140', await tempo.inputValue());
    await idle(page);

    // Project key: the loops with notes move, and the studio says so
    const key = page.getByLabel('Project key');
    check('the starter song knows its key', (await key.inputValue()) === '5:m', await key.inputValue());
    await key.selectOption('7:m');
    check('changing the key says what moved', /4 tracks with a key move/.test(await status.textContent()), (await status.textContent()).slice(0, 80));
    await page.keyboard.press('v');
    await page.locator('[title^="Harbor Static Piano: bars"]').first().click();
    check('the piano plays two semitones up', await page.getByText('Plays 2 up to match G minor').isVisible());
    check('the track’s waveform shows in the Clip tab', (await inked(page, '[data-clip-wave]')).drawn === 1);
    await idle(page);

    // The sampler follows the highlighted track and stays open
    await page.getByRole('tab', { name: 'Chops' }).click();
    await page.locator('[title^="Harbor Static Bell: bars"]').first().click();
    const shownSample = () => page.getByLabel('Sample to chop').evaluate(el => el.selectedOptions[0]?.textContent);
    check('the sampler shows the highlighted track', (await shownSample()) === 'Harbor Static Bell' && (await page.getByRole('tab', { name: /^Chops/ }).getAttribute('aria-selected')) === 'true', await shownSample());
    await page.locator('[title^="Harbor Static Texture: bars"]').first().click();
    check('and switches with it', (await shownSample()) === 'Harbor Static Texture', await shownSample());

    // Effects: EQ, compressor and sidechain on the 808, while playing
    await page.getByRole('tab', { name: 'Mixer' }).click();
    await page.getByLabel(/^Effects on Harbor Static 808/).click();
    const fxNames = await page.getByRole('tablist', { name: 'Effects' }).getByRole('tab').allTextContents();
    check('the effects are four tabs: EQ, Compressor, Sidechain, Delay', fxNames.length === 4 && /^EQ/.test(fxNames[0]) && /^Compressor/.test(fxNames[1]) && /^Sidechain/.test(fxNames[2]) && /^Delay/.test(fxNames[3]), fxNames.join(' | '));
    await fxTab(page, /^Sidechain/).click();
    const scSource = page.getByLabel('Harbor Static 808 sidechain source');
    check('the sidechain is on screen without scrolling', await reachable(scSource));
    await scSource.selectOption('kick');
    check('its tab shows it is on', /\(on\)/.test(await fxTab(page, /^Sidechain/).textContent()));
    await fxTab(page, /^Compressor/).click();
    await page.getByLabel('Harbor Static 808 three-band compressor').click();

    // The EQ: six bands on a curve you can drag
    await fxTab(page, /^EQ/).click();
    const eqOn = page.getByLabel('Harbor Static 808 EQ', { exact: true }), curve = page.locator('[data-eq-curve]');
    check('the EQ has six bands and starts flat and off', (await page.locator('[data-eq-band]').count()) === 6 && (await eqOn.getAttribute('aria-pressed')) === 'false');
    const flatCurve = await curve.getAttribute('d');
    const h4 = page.locator('[data-eq-band="4"]'), hb = await h4.boundingBox();
    await drag(page, hb.x + hb.width / 2, hb.y + hb.height / 2, hb.x + hb.width / 2 + 60, hb.y + hb.height / 2 - 40);
    const after = await h4.getAttribute('aria-valuetext');
    check('dragging a band’s handle sets its frequency and gain, and switches the EQ on', /bell at .*, \+\d/.test(after) && (await eqOn.getAttribute('aria-pressed')) === 'true' && (await curve.getAttribute('d')) !== flatCurve, after);
    await page.getByLabel('Harbor Static 808 EQ band 4 shape').selectOption('highpass');
    await page.getByLabel('Harbor Static 808 EQ band 4 steep cut').click();
    check('a band can become a steep low cut', /high-pass .* steep/.test(await h4.getAttribute('aria-valuetext')), await h4.getAttribute('aria-valuetext'));
    await page.getByLabel('Harbor Static 808 EQ presets').selectOption('808: more weight');
    check('a preset loads a whole curve', /low shelf at 70 Hz, \+4\.0 dB/.test(await page.locator('[data-eq-band="2"]').getAttribute('aria-valuetext')), await page.locator('[data-eq-band="2"]').getAttribute('aria-valuetext'));
    check('the whole EQ fits its panel without scrolling', await reachable(page.getByLabel('Harbor Static 808 EQ band 4 frequency')) && await page.locator('[data-fx]').evaluate(el => el.parentElement.scrollHeight <= el.parentElement.clientHeight + 1));
    // Two bands on the same spot: the chosen one stays on top and takes the drag
    await page.getByLabel('Harbor Static 808 EQ presets').selectOption('Vocal: clear and bright');
    await page.getByRole('group', { name: 'EQ bands' }).getByRole('button').first().click();
    const h1 = page.locator('[data-eq-band="1"]'), h2 = page.locator('[data-eq-band="2"]'), b1 = await h1.boundingBox(), two = await h2.getAttribute('aria-valuetext'), one = await h1.getAttribute('aria-valuetext');
    await drag(page, b1.x + b1.width / 2, b1.y + b1.height / 2, b1.x + b1.width / 2 + 30, b1.y + b1.height / 2);
    check('a chosen band hidden behind another still takes the drag', (await h1.getAttribute('aria-valuetext')) !== one && (await h2.getAttribute('aria-valuetext')) === two, `${one} -> ${await h1.getAttribute('aria-valuetext')}`);
    await page.getByLabel('Harbor Static 808 EQ presets').selectOption('808: more weight');
    await page.getByLabel(/^Effects on Harbor Static Piano/).click(); // it plays from bar 1, so its spectrum has something to show
    await transport(page).click(); await page.waitForTimeout(1500);
    check('it plays with the effects on', await playing(page));
    const specInk = await page.evaluate(() => { const c = document.querySelector('[data-eq-graph] canvas'), px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < px.length; i += 4) if (px[i]) n++; return n / (c.width * c.height); });
    check('the track’s live spectrum is drawn behind the curve', specInk > 0.02, `${Math.round(specInk * 100)}% of the drawing`);
    await transport(page).click();

    // Loud on purpose: master right up. The export must not hard-clip.
    const loop = page.getByLabel('Loop the region');
    if ((await loop.getAttribute('aria-pressed')) === 'true') await loop.click(); // export the whole song
    await page.getByLabel('Master volume').focus();
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowUp');
    const mix = await exportWav(page);
    let flat = 0, run = 0; for (const s of mix.d) { run = Math.abs(s) > 0.985 ? run + 1 : 0; if (run >= 4) flat++; }
    check('the export never hard-clips, even with the master up', mix.peak < 0.99 && flat === 0, `peak ${mix.peak.toFixed(3)}, ${flat} flat-topped samples, level ${rms(mix, 8, 20).toFixed(3)}`);
    check('and it is still a full mix', rms(mix, 8, 20) > 0.05);
    await ctx.close();
  }

  // ── B. Your own audio, checked in the exported file ──
  {
    const { ctx, page } = await newPage(2);
    await page.goto(args.url, { waitUntil: 'networkidle' });
    await page.getByLabel('New project').click();
    await page.getByRole('button', { name: 'Clear and start new' }).click();
    const addAudio = page.locator('input[type=file][multiple][accept="audio/*,.mid,.midi"]');
    await addAudio.setInputFiles({ name: 'pad Cmaj.wav', mimeType: 'audio/wav', buffer: wav(chord([60, 64, 67], 4)) });
    const clip = page.locator('[data-clip][title^="pad Cmaj: bars"]').first();
    await clip.waitFor();
    await page.waitForTimeout(1200); await idle(page);

    // As imported: C. Project key D major: everything a tone up.
    const C4 = hz(60), D4 = hz(62), E4 = hz(64);
    const asIs = await exportWav(page);
    check('as imported it plays at its own pitch', tone(asIs, C4, 0.3, 2.5) > 8 * tone(asIs, D4, 0.3, 2.5));
    await page.getByLabel('Project key').selectOption('2:M');
    await page.waitForTimeout(600); await idle(page);
    const inD = await exportWav(page);
    check('the project key transposes the track', tone(inD, D4, 0.3, 2.5) > 8 * tone(inD, C4, 0.3, 2.5), `D ${tone(inD, D4, 0.3, 2.5).toExponential(1)}, C ${tone(inD, C4, 0.3, 2.5).toExponential(1)}`);

    // This clip only: two more semitones
    await clip.click();
    await page.getByLabel('This clip up a semitone').click();
    await page.getByLabel('This clip up a semitone').click();
    check('the clip shows its own transpose', await page.locator('[data-clip]', { hasText: 'pad Cmaj (+2)' }).isVisible());
    await page.waitForTimeout(600); await idle(page);
    const inE = await exportWav(page);
    check('transposing one clip changes its pitch', tone(inE, E4, 0.3, 2.5) > 8 * tone(inE, D4, 0.3, 2.5), `E ${tone(inE, E4, 0.3, 2.5).toExponential(1)}, D ${tone(inE, D4, 0.3, 2.5).toExponential(1)}`);

    // Fades: a bar in, two beats out, each with a shape
    const len = await clip.getAttribute('title').then(t => Number(/bars 1 to (\d+)/.exec(t)[1]));
    await page.locator('select[aria-label="Fade in length"]').selectOption('1');
    await page.getByLabel('Fade in shape').selectOption('slow');
    await page.locator('select[aria-label="Fade out length"]').selectOption('0.5');
    await page.getByLabel('Fade out shape').selectOption('smooth');
    check('fades are drawn on the clip', (await page.locator('[data-fade-shade]').count()) === 2 && (await page.locator('[data-fade]').count()) === 2);
    const faded = await exportWav(page), end = len * BAR, body = rms(faded, BAR * 1.05, end - BAR * 0.55);
    check('the fade-in starts from silence', rms(faded, 0.02, 0.2) < 0.1 * body, `${rms(faded, 0.02, 0.2).toFixed(4)} then ${body.toFixed(4)}`);
    check('a slow fade-in is still quiet halfway', rms(faded, BAR * 0.45, BAR * 0.55) < 0.4 * body, `${(rms(faded, BAR * 0.45, BAR * 0.55) / body).toFixed(2)} of full`);
    check('the fade-out ends in silence', rms(faded, end - 0.08, end - 0.01) < 0.12 * body, `${rms(faded, end - 0.08, end - 0.01).toFixed(4)}`);
    // drag the fade-in handle back to nothing
    const fadeIn = page.locator('select[aria-label="Fade in length"]');
    const h = await page.locator('[data-fade="in"]').boundingBox(), cb = await clip.boundingBox();
    await drag(page, h.x + h.width / 2, h.y + h.height / 2, cb.x - 30, h.y + h.height / 2);
    check('dragging the handle changes the fade', (await fadeIn.inputValue()) === '0', await fadeIn.inputValue());
    await page.locator('select[aria-label="Fade out length"]').selectOption('0');

    // Sidechain: the pad ducks on every kick, even with the drums muted
    await page.getByRole('tab', { name: 'Beat editor' }).click();
    for (const s of [1, 5, 9, 13, 17, 21, 25, 29]) await page.getByLabel(new RegExp(`^Kick step ${s},`)).click();
    await page.getByLabel('Mute Beat', { exact: true }).first().click();
    await page.getByRole('tab', { name: 'Mixer' }).click();
    await page.getByLabel(/^Effects on pad Cmaj/).click();
    const plain = await exportWav(page);
    await fxTab(page, /^Sidechain/).click();
    await page.getByLabel('pad Cmaj sidechain source').selectOption('kick');
    await page.getByLabel('pad Cmaj sidechain amount').focus();
    for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowUp');
    const ducked = await exportWav(page);
    const onHits = w => [1, 2, 3, 4, 5].reduce((a, k) => a + rms(w, k * BEAT + 0.03, k * BEAT + 0.09), 0) / 5;
    check('the sidechain ducks the pad on each kick', onHits(ducked) < 0.5 * onHits(plain), `${(onHits(ducked) / onHits(plain)).toFixed(2)} of its level on the hits`);
    // low band only: the pad's notes are above the low band, so they come back
    await page.getByLabel('Duck the mid band').click();
    await page.getByLabel('Duck the high band').click();
    const lowOnly = await exportWav(page);
    check('ducking only the low band leaves the rest alone', onHits(lowOnly) > 0.8 * onHits(plain), `${(onHits(lowOnly) / onHits(plain)).toFixed(2)} of its level on the hits`);
    await fxTab(page, /^Compressor/).click();
    await page.getByLabel('pad Cmaj three-band compressor').click();
    const squeezed = await exportWav(page);
    check('the compressor renders, in time with the rest', squeezed.peak > 0.01 && Math.abs(rms(squeezed, 0, 0.02) - rms(lowOnly, 0, 0.02)) < 0.5 * rms(lowOnly, 0.5, 1) + 0.01, `first 20 ms ${rms(squeezed, 0, 0.02).toFixed(4)} against ${rms(lowOnly, 0, 0.02).toFixed(4)}`);

    // A long file, zoomed right in, still shows its waveform
    const long = new Float32Array(200 * 22050);
    for (let i = 0; i < long.length; i++) long[i] = 0.6 * Math.sin(i * 0.05) * (0.3 + 0.7 * Math.abs(Math.sin(i / 30000)));
    await addAudio.setInputFiles({ name: 'long-take.wav', mimeType: 'audio/wav', buffer: wav(long, 22050) });
    await page.locator('[data-clip][title^="long-take: bars"]').first().waitFor({ timeout: 30000 });
    await setRange(page.getByLabel('Timeline zoom'), 200);
    await page.waitForTimeout(600);
    const ink = await inked(page, '[data-clip][title^="long-take: bars"]');
    check('a long file shows its waveform at full zoom', ink.seen > 0 && ink.drawn === ink.seen && ink.widest <= 4096, `${ink.drawn} of ${ink.seen} pieces drawn, widest ${ink.widest}px`);

    // Import MIDI sits in the beat editor: a 4-bar file comes in as a 4-bar pattern, and the song keeps its length
    await page.getByRole('tab', { name: 'Beat editor' }).click();
    const songBars = await page.getByLabel('Song length').inputValue();
    const kicks = [0, 4, 8, 11, 14, 16, 20, 24, 27, 30, 32, 36, 40, 43, 46, 48, 52, 56, 58, 60, 62]; // bar 4 ends differently
    await page.getByLabel('Import MIDI into the beat editor').setInputFiles({ name: 'four-bars.mid', mimeType: 'audio/midi', buffer: midi(kicks) });
    await page.waitForTimeout(400);
    check('Import MIDI in the beat editor loads the file', /Imported four-bars.mid/.test(await page.locator('[role=status]').first().textContent()), (await page.locator('[role=status]').first().textContent()).slice(0, 90));
    check('a 4-bar file becomes a 4-bar pattern, song length untouched', (await page.getByLabel('Pattern length').inputValue()) === '4' && (await page.getByLabel('Song length').inputValue()) === songBars);
    await page.getByRole('button', { name: '3-4', exact: true }).click();
    const late = await page.locator('button[aria-pressed="true"][aria-label*="velocity"]').count();
    check('bars 3 and 4 hold their own hits', late === 11, `${late} hits`);
    await ctx.close();
  }

  // ── C. Tracks ──
  {
    const { ctx, page } = await newPage();
    await ctx.grantPermissions(['microphone']);
    await page.goto(args.url, { waitUntil: 'networkidle' });
    await page.locator('[title^="Harbor Static Bell: bars 9 to 12"]').waitFor({ timeout: 15000 });
    const status = page.locator('[role=status]').first();
    const lanes = () => page.locator('[data-lane]').count();
    const menu = page.getByRole('menu');
    const inView = sel => page.evaluate(s => { const el = document.querySelector(s), sc = el?.closest('.overflow-auto'); if (!el || !sc) return false; const a = el.getBoundingClientRect(), b = sc.getBoundingClientRect(); return a.top >= b.top && a.bottom <= b.bottom + 1; }, sel);

    // Add track: import, an empty track, or record
    const before = await lanes(), addBtn = page.getByRole('button', { name: 'Add a track' });
    await addBtn.click();
    const names = await menu.getByRole('menuitem').allTextContents();
    check('Add track offers import, an instrument, an empty track and recording', names.length === 4 && /Import/.test(names[0]) && /Instrument/.test(names[1]) && /Empty/.test(names[2]) && /Record/.test(names[3]), names.join(' | '));
    const mb = await menu.boundingBox(), ab = await addBtn.boundingBox();
    const onTop = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[role=menu]'), [mb.x + mb.width / 2, mb.y + mb.height / 2]);
    check('the menu opens under its button, on top', Math.abs(mb.x - ab.x) < 4 && mb.y >= ab.y + ab.height - 1 && mb.y < ab.y + ab.height + 12 && onTop, `menu ${Math.round(mb.x)},${Math.round(mb.y)} button ${Math.round(ab.x)},${Math.round(ab.y)}`);
    await menu.getByRole('menuitem', { name: 'Empty audio track' }).click();
    check('an empty track is added, in view', (await lanes()) === before + 1 && (await page.locator('[data-blank]').count()) === 1 && (await inView('[data-blank]')), (await status.textContent()).slice(0, 60));

    // R records onto the empty track: a bar of count-in, then the take
    await page.keyboard.press('r');
    await page.waitForTimeout(5200);
    check('recording runs', await playing(page), (await status.textContent()).slice(0, 70));
    await page.keyboard.press('Space');
    await page.locator('[data-clip][title^="Audio 1: bars 1 to"]').waitFor({ timeout: 8000 }).catch(() => {});
    check('the take lands on the empty track', (await page.locator('[data-clip][title^="Audio 1: bars 1 to"]').count()) === 1 && (await page.locator('[data-blank]').count()) === 0 && (await lanes()) === before + 1, (await status.textContent()).slice(0, 70));
    const take = await inked(page, '[data-clip][title^="Audio 1: bars"]');
    check('and shows its waveform', take.drawn > 0, `${take.drawn} of ${take.seen}`);

    // An empty track and a recorded one are both still there after a reload
    await addBtn.click(); await menu.getByRole('menuitem', { name: 'Empty audio track' }).click();
    await page.waitForTimeout(1200);
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('[title^="Harbor Static Bell: bars 9 to 12"]').waitFor({ timeout: 15000 });
    await page.locator('[data-clip][title^="Audio 1: bars 1 to"]').waitFor({ timeout: 10000 }).catch(() => {});
    check('the take and the empty track survive a reload', (await page.locator('[data-clip][title^="Audio 1: bars 1 to"]').count()) === 1 && (await page.locator('[data-blank]').count()) === 1);

    // Right-click a track: duplicate it
    const n0 = await lanes();
    await page.locator('span[title="Harbor Static Bell"]').click({ button: 'right' });
    const trackMenu = await menu.getByRole('menuitem').allTextContents();
    check('right-clicking a track opens its menu', trackMenu.includes('Duplicate track') && trackMenu.includes('Rename') && trackMenu.includes('Remove track'), trackMenu.join(' | '));
    await menu.getByRole('menuitem', { name: 'Duplicate track' }).click();
    await page.locator('[data-clip][title^="Harbor Static Bell copy: bars 9 to 12"]').waitFor({ timeout: 5000 }).catch(() => {});
    check('Duplicate track copies it with its clips', (await lanes()) === n0 + 1 && (await page.locator('[data-clip][title^="Harbor Static Bell copy: bars 9 to 12"]').count()) === 1, (await status.textContent()).slice(0, 60));
    await page.getByRole('button', { name: 'More for Harbor Static Bell copy' }).click();
    check('the track’s own menu button opens the same menu', (await menu.getByRole('menuitem', { name: 'Duplicate track' }).count()) === 1);
    await page.keyboard.press('Escape');
    check('Esc closes the menu', (await menu.count()) === 0);

    // Right-click a clip: split it where you clicked
    const clip808 = page.locator('[data-clip][title^="Harbor Static 808: bars 5 to 12"]');
    await clip808.scrollIntoViewIfNeeded();
    await clip808.click({ button: 'right', position: { x: PPB * 3 + 8, y: 30 } });
    const clipMenu = await menu.getByRole('menuitem').allTextContents();
    check('right-clicking a clip offers split, duplicate and delete', clipMenu.some(t => /^Split at bar 8/.test(t)) && clipMenu.some(t => /^Duplicate clip/.test(t)) && clipMenu.some(t => /^Delete clip/.test(t)), clipMenu.slice(0, 3).join(' | '));
    await menu.getByRole('menuitem', { name: /^Split at bar 8/ }).click();
    check('Split cuts the clip there', (await page.locator('[data-clip][title^="Harbor Static 808: bars 5 to 7"]').count()) === 1 && (await page.locator('[data-clip][title^="Harbor Static 808: bars 8 to 12"]').count()) === 1);

    // A quiet file still shows its shape on the track
    const addAudio = page.locator('input[type=file][multiple][accept="audio/*,.mid,.midi"]');
    const quiet = new Float32Array(44100 * 2);
    for (let i = 0; i < quiet.length; i++) quiet[i] = 0.06 * Math.sin(i * 0.2) * (0.4 + 0.6 * Math.abs(Math.sin(i / 9000)));
    await addAudio.setInputFiles({ name: 'quiet-one.wav', mimeType: 'audio/wav', buffer: wav(quiet) });
    await page.locator('[data-clip][title^="quiet-one: bars"]').first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(500);
    check('a new track is scrolled into view', await inView('[data-clip][title^="quiet-one: bars"]'));
    const tall = await page.evaluate(() => {
      const c = document.querySelector('[data-clip][title^="quiet-one: bars"] canvas'); if (!c) return 0;
      const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let lo = c.height, hi = -1;
      for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x += 3) if (px[(y * c.width + x) * 4 + 3]) { lo = Math.min(lo, y); hi = Math.max(hi, y); break; }
      return hi < 0 ? 0 : (hi - lo + 1) / c.height;
    });
    check('a quiet file’s waveform fills its clip', tall > 0.7, `${Math.round(tall * 100)}% of the height`);

    // Importing a song offers its key to the project
    await addAudio.setInputFiles({ name: 'remix song.wav', mimeType: 'audio/wav', buffer: wav(chord([60, 64, 67, 72], 24), 22050 * 2) });
    const offer = page.locator('[data-key-offer]');
    await offer.waitFor({ timeout: 30000 }).catch(() => {});
    const shown = (await offer.count()) === 1;
    const songKey = shown ? await offer.getByLabel('Key of the imported song').inputValue() : '';
    check('importing a song offers to match the project key', shown && /Match the project to remix song/.test(await offer.textContent()), shown ? `song key ${songKey}, project ${await page.getByLabel('Project key', { exact: true }).inputValue()}` : (await status.textContent()).slice(0, 80));
    if (shown) {
      await offer.getByRole('button', { name: /^Set the project to/ }).click();
      check('taking it sets the project key to the song’s', (await page.getByLabel('Project key', { exact: true }).inputValue()) === songKey && (await offer.count()) === 0, (await status.textContent()).slice(0, 80));
    }
    // A sample added after that is moved into the project key, with no question asked
    await idle(page);
    await addAudio.setInputFiles({ name: 'bass note.wav', mimeType: 'audio/wav', buffer: wav(chord([38, 50, 53, 57], 3)) });
    await page.waitForFunction(() => /Key of bass note/.test(document.querySelector('[role=status]')?.textContent ?? ''), null, { timeout: 20000 }).catch(() => {});
    const said = await status.textContent();
    check('a sample added later follows the project key', /Key of bass note: .*(to fit the project key|fits the project key)/.test(said) && (await offer.count()) === 0, said.slice(0, 140));

    // The EQ is heard as drawn: a +9 dB bell at 1 kHz lifts the song's C6 by 8.9 dB and its C4 by 0.8
    await idle(page);
    await page.getByRole('tab', { name: 'Mixer' }).click();
    await page.getByLabel('Solo remix song', { exact: true }).first().click();
    await page.getByLabel(/^Effects on remix song/).click();
    const loopC = page.getByLabel('Loop the region');
    if ((await loopC.getAttribute('aria-pressed')) === 'true') await loopC.click();
    const dry = await exportWav(page);
    await fxTab(page, /^EQ/).click();
    await page.locator('[data-eq-band="4"]').focus();
    for (let i = 0; i < 18; i++) await page.keyboard.press('ArrowUp');
    const bellSet = await page.locator('[data-eq-band="4"]').getAttribute('aria-valuetext');
    const wet = await exportWav(page);
    const lift = f => 20 * Math.log10(tone(wet, f, 2, 6) / tone(dry, f, 2, 6));
    const gap = lift(hz(84)) - lift(hz(60));
    check('the EQ sounds the way it is drawn', /bell at 1 kHz, \+9\.0 dB/.test(bellSet) && Math.abs(gap - 8.16) < 1.2, `${bellSet}: C6 ${lift(hz(84)).toFixed(1)} dB, C4 ${lift(hz(60)).toFixed(1)} dB, ${gap.toFixed(2)} dB apart (drawn 8.16)`);

    // The effects say whose they are, and every strip's name is on screen
    const b4 = page.locator('[data-eq-band="4"]'), text4 = () => b4.getAttribute('aria-valuetext');
    check('the effects and the EQ drawing name their track', /remix song/.test(await page.locator('[data-fx-name]').textContent()) && (await page.locator('[data-eq-name]').textContent()) === 'remix song', await page.locator('[data-fx-name]').textContent());
    const stripsFit = await page.locator('[data-strip="beat"]').evaluate(el => { const box = el.parentElement, name = el.firstElementChild.getBoundingClientRect(), b = box.getBoundingClientRect(); return { fits: box.scrollHeight <= box.clientHeight + 1, shown: name.top >= b.top && name.bottom <= b.bottom }; });
    check('the mixer strips fit their panel, names and all', stripsFit.fits && stripsFit.shown && await reachable(page.locator('[data-strip="master"]').getByText('Master', { exact: true })), JSON.stringify(stripsFit));
    check('the whole EQ still fits its panel', await page.locator('[data-fx]').evaluate(el => el.parentElement.scrollHeight <= el.parentElement.clientHeight + 1));

    // Mid and side: this song is mono, so it is all middle. A band on the sides changes nothing; on the middle, everything.
    const works = page.getByLabel('remix song EQ band 4 works on');
    await works.selectOption('side');
    const sideOnly = await exportWav(page), liftOf = w => f => 20 * Math.log10(tone(w, f, 2, 6) / tone(dry, f, 2, 6)), gapOf = w => liftOf(w)(hz(84)) - liftOf(w)(hz(60));
    check('a band set to the sides leaves a mono sound alone', /sides only/.test(await text4()) && Math.abs(liftOf(sideOnly)(hz(84))) < 0.5 && Math.abs(gapOf(sideOnly)) < 0.5, `C6 ${liftOf(sideOnly)(hz(84)).toFixed(2)} dB`);
    check('the sides get their own line on the drawing', (await page.locator('[data-eq-sides]').count()) === 1);
    await works.selectOption('mid');
    const midOnly = await exportWav(page);
    check('set to the middle it works on all of it', /middle only/.test(await text4()) && Math.abs(gapOf(midOnly) - 8.16) < 1.2, `${gapOf(midOnly).toFixed(2)} dB apart (drawn 8.16)`);
    await works.selectOption('st');

    // A real stereo file: a note on the left only is half middle, half sides. A band on the sides turns down that half and no more.
    await idle(page);
    const C6 = hz(84), base = chord([60, 64, 67, 72], 6), leftCh = Float32Array.from(base, (s, i) => s + 0.2 * Math.sin((2 * Math.PI * C6 * i) / 44100));
    await addAudio.setInputFiles({ name: 'wide.wav', mimeType: 'audio/wav', buffer: wavStereo(leftCh, base) });
    await page.locator('[data-clip][title^="wide: bars"]').first().waitFor({ timeout: 20000 });
    await page.waitForTimeout(600); await idle(page);
    await page.getByLabel('Solo remix song', { exact: true }).first().click();
    await page.getByLabel('Solo wide', { exact: true }).first().click();
    await page.getByLabel(/^Effects on wide/).click();
    const wideDry = await exportWav(page);
    await page.getByLabel('wide EQ band 4 works on').selectOption('side');
    await page.locator('[data-eq-band="4"]').focus();
    for (let i = 0; i < 24; i++) await page.keyboard.press('ArrowDown');
    const wideSet = await page.locator('[data-eq-band="4"]').getAttribute('aria-valuetext'), wideWet = await exportWav(page);
    const part = (w, sign) => ({ d: Float32Array.from(w.l, (x, i) => (x + sign * w.r[i]) / 2), sr: w.sr }), all = w => tone(w, C6, 0, 1e9);
    const sideDrop = 20 * Math.log10(all(part(wideDry, -1)) / all(part(wideWet, -1))), midMove = 20 * Math.log10(all(part(wideWet, 1)) / all(part(wideDry, 1)));
    check('on a stereo track a band on the sides turns down the sides and leaves the middle', /bell at 1 kHz, -12\.0 dB.*sides only/.test(wideSet) && sideDrop > 9 && sideDrop < 13.5 && Math.abs(midMove) < 0.8, `${wideSet}: sides ${sideDrop.toFixed(2)} dB down, middle ${midMove.toFixed(2)} dB`);
    await page.getByLabel('Solo wide', { exact: true }).first().click();
    await page.getByLabel('Solo remix song', { exact: true }).first().click();
    await page.getByLabel(/^Effects on remix song/).click();

    // A dynamic band, and Undo for the mixer
    await page.waitForTimeout(1100);
    const dynBtn = page.getByLabel('remix song EQ band 4 dynamic');
    await dynBtn.click();
    check('a bell can be made dynamic', /dynamic: moves up to -6\.0 dB above -24 dB/.test(await text4()) && (await page.locator('[data-eq-dyn]').count()) === 1, await text4());
    await page.keyboard.press('Control+z');
    const undone = await text4();
    await page.keyboard.press('Control+Shift+z');
    check('Undo and Redo cover the EQ', !/dynamic/.test(undone) && /bell at 1 kHz, \+9\.0 dB/.test(undone) && /dynamic/.test(await text4()), undone);
    const dynWet = await exportWav(page), drop = lift(hz(84)) - liftOf(dynWet)(hz(84));
    check('a dynamic band turns its frequencies down when they are loud', drop > 3.5 && drop < 7, `C6 ${drop.toFixed(2)} dB lower (range 6 dB)`);
    await page.getByLabel('remix song EQ band 4 dynamic threshold').focus();
    for (let i = 0; i < 14; i++) await page.keyboard.press('ArrowUp');
    const dynIdle = await exportWav(page), idleDrop = lift(hz(84)) - liftOf(dynIdle)(hz(84));
    check('and leaves them alone under its threshold', /above 0 dB/.test(await text4()) && Math.abs(idleDrop) < 1, `${await text4()}: ${idleDrop.toFixed(2)} dB`);
    await page.waitForTimeout(1100);
    const fader = page.getByLabel('remix song volume').first(), vol0 = await fader.getAttribute('aria-valuenow');
    await fader.focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
    const vol1 = await fader.getAttribute('aria-valuenow');
    await page.keyboard.press('Control+z');
    check('Undo covers a fader: three nudges are one step back', vol1 !== vol0 && (await fader.getAttribute('aria-valuenow')) === vol0, `${vol0} -> ${vol1} -> ${await fader.getAttribute('aria-valuenow')}`);

    // A shelf has a slope
    await page.getByRole('group', { name: 'EQ bands' }).getByRole('button').nth(1).click();
    const slope = page.getByLabel('remix song EQ band 2 slope');
    check('a shelf has a slope control', (await slope.count()) === 1 && await reachable(slope));

    // The effect tab is remembered when you leave the Mixer and come back
    await fxTab(page, /^Sidechain/).click();
    await page.getByRole('tab', { name: 'Sounds' }).click();
    await page.getByRole('tab', { name: 'Mixer' }).click();
    check('the Mixer remembers which effect was open', (await fxTab(page, /^Sidechain/).getAttribute('aria-selected')) === 'true');
    await fxTab(page, /^EQ/).click();

    // The master has an EQ too: the track's own EQ off, the same bell on the master, the same result
    await page.getByLabel('remix song EQ', { exact: true }).click();
    const masterBtn = () => page.locator('[data-strip="master"]').getByRole('button', { name: /^Master EQ/ });
    await masterBtn().click();
    check('the master has its own EQ, named on the drawing', (await page.locator('[data-fx="master"]').count()) === 1 && (await page.locator('[data-eq-name]').textContent()) === 'Master' && (await masterBtn().getAttribute('aria-pressed')) === 'true');
    await page.locator('[data-eq-band="4"]').focus();
    for (let i = 0; i < 18; i++) await page.keyboard.press('ArrowUp');
    const masterWet = await exportWav(page);
    check('the master EQ sounds the way it is drawn', /bell at 1 kHz, \+9\.0 dB/.test(await text4()) && Math.abs(gapOf(masterWet) - 8.16) < 1.5 && /\(on\)/.test(await masterBtn().getAttribute('aria-label')), `${gapOf(masterWet).toFixed(2)} dB apart (drawn 8.16)`);
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('tab', { name: 'Mixer' }).click();
    check('the master EQ is saved with the project', /\(on\)/.test(await masterBtn().getAttribute('aria-label')));
    await page.getByLabel(/^Effects on Beat/).click();
    check('picking a track shows that track’s effects again', (await page.locator('[data-fx="master"]').count()) === 0 && /Beat/.test(await page.locator('[data-fx-name]').textContent()));
    await ctx.close();
  }
  check('no page errors', errors.length === 0, errors.join(' | '));
} catch (e) {
  check('ran to the end', false, e.message.split('\n')[0]);
} finally {
  await browser.close();
}
const failed = results.filter(r => !r).length;
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
