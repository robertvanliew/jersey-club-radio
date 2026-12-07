// Studio instruments, quantize and pad shape, in a real browser against the dev server (npm run dev).
//
//   node tests/e2e/studio-inst.mjs [--url http://localhost:5173/studio]
//
// A. An instrument track: its piano roll opens, a drawn note is heard at its pitch and length in the
//    exported WAV, arrow keys move it, Undo puts it back, Quantize moves an off-grid note onto the
//    grid, letters play notes instead of running song shortcuts, keys played while the song runs are
//    recorded, and the notes are still there after a reload.
// B. One of your own sounds played on the keys, at the pitch of the key.
// C. Pads: attack and release shape the chop in the exported WAV and are saved, and Quantize moves
//    the chop pattern onto a coarser grid.
// D. On a phone: a tap adds a note.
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
  page.on('console', m => { if (m.type() === 'error' && !/404|429|Failed to load resource|Permissions policy violation|ipapi.co/.test(m.text())) errors.push(m.text()); });
  page.on('dialog', d => d.accept());
  await page.goto(args.url, { waitUntil: 'networkidle' });
  // the site's cookie notice sits over the bottom of the page
  const notice = page.getByLabel('Dismiss consent banner');
  await notice.waitFor({ timeout: 4000 }).then(() => (phone ? notice.tap() : notice.click())).catch(() => {});
  return { ctx, page };
}
const fresh = async page => { await page.getByLabel('New project').click(); await page.getByRole('button', { name: 'Clear and start new' }).click(); };
const dir = mkdtempSync(join(tmpdir(), 'jcs-inst-'));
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
/** How much of one frequency is in a stretch of audio (Goertzel) */
const tone = ({ d, sr }, f, t0, t1) => { const w = (2 * Math.PI * f) / sr, k = 2 * Math.cos(w); let s1 = 0, s2 = 0; const a = Math.floor(t0 * sr), z = Math.min(d.length, Math.floor(t1 * sr)); for (let i = a; i < z; i++) { const s0 = d[i] + k * s1 - s2; s2 = s1; s1 = s0; } return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - k * s1 * s2)) / Math.max(1, z - a); };
const hz = m => 440 * 2 ** ((m - 69) / 12);
const idle = page => page.waitForFunction(() => !/Fitting|Reading|Rendering|Adding|Finding/.test(document.querySelector('[role=status]')?.textContent ?? ''), null, { timeout: 30000 }).catch(() => {});
const status = page => page.locator('[role=status]').first().textContent();
/** The notes in the piano roll, as they are read out: "A3, bar 1, beat 1, 4 sixteenths long, velocity 80%" */
const notes = page => page.locator('[data-note]').evaluateAll(els => els.map(e => e.getAttribute('aria-label')));
/** Where a pitch's row is on screen (scrolling the roll to it first), and the note grid's box */
async function rowOf(page, midi) {
  const k = page.locator(`[data-key="${midi}"]`);
  await k.scrollIntoViewIfNeeded();
  const kb = await k.boundingBox(), g = await page.locator('[data-piano-grid]').boundingBox();
  return { y: kb.y + kb.height / 2, x: g.x, w: g.width };
}
/** Draw a note: press at `from` and let go at `to`, both as fractions of the pattern's width */
async function draw(page, midi, from, to) {
  const r = await rowOf(page, midi);
  await page.mouse.move(r.x + r.w * from + 4, r.y); await page.mouse.down();
  await page.mouse.move(r.x + r.w * (from + to) / 2, r.y, { steps: 4 }); await page.mouse.move(r.x + r.w * to - 6, r.y, { steps: 4 });
  await page.mouse.up();
}

try {
  // ── A. An instrument track and its piano roll ──
  {
    const { ctx, page } = await newPage();
    await fresh(page);
    const menu = page.getByRole('menu'), roll = page.locator('[data-piano-scroll]');
    await page.getByRole('button', { name: 'Add a track' }).click();
    await menu.getByRole('menuitem', { name: /^Instrument track/ }).click();
    await roll.waitFor();
    const rb = await roll.boundingBox();
    check('an instrument track opens its piano roll', (await page.getByRole('tab', { name: /^Piano roll: 808/ }).getAttribute('aria-selected')) === 'true' && rb.height >= 200, `${Math.round(rb.height)}px of notes`);
    await page.getByLabel('808 instrument').selectOption('organ');
    check('the track takes the name of its sound until you name it', (await page.getByRole('tab', { name: /^Piano roll: Organ/ }).count()) === 1 && (await page.locator('[data-clip][title^="Organ: bars"]').count()) >= 1);

    // One note, A3, a beat long at the start of the bar
    await draw(page, 57, 0, 0.25);
    let ns = await notes(page);
    check('dragging on the grid draws a note as long as the drag', ns.length === 1 && /^A3, bar 1, beat 1, 4 sixteenths long/.test(ns[0]), ns.join(' | '));
    check('the clip on the timeline shows the note', (await page.locator('[data-clip][title^="Organ: bars"] span.absolute.rounded-\\[1px\\]').count()) >= 1);
    const a3 = await exportWav(page), rest = rms(a3, 0.8, 1.6);
    check('the note is heard at its pitch', tone(a3, 220, 0.05, 0.4) > 8 * tone(a3, hz(58), 0.05, 0.4), `${(tone(a3, 220, 0.05, 0.4) / Math.max(1e-9, tone(a3, hz(58), 0.05, 0.4))).toFixed(0)}x the next note up`);
    check('it lasts as long as it is drawn, and the pattern repeats along the clip', rms(a3, 0.05, 0.4) > 0.02 && rms(a3, 0.05, 0.4) > 10 * rest && rms(a3, BAR + 0.05, BAR + 0.4) > 10 * rest, `note ${rms(a3, 0.05, 0.4).toFixed(3)}, after it ${rest.toFixed(4)}, next bar ${rms(a3, BAR + 0.05, BAR + 0.4).toFixed(3)}`);

    // Arrow keys move the chosen note; Undo puts it back
    await page.locator('[data-note]').first().focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowUp');
    ns = await notes(page);
    const c4 = await exportWav(page);
    check('arrow keys move the chosen note', /^C4, bar 1, beat 1,/.test(ns[0]) && tone(c4, hz(60), 0.05, 0.4) > 8 * tone(c4, 220, 0.05, 0.4), ns[0]);
    await page.keyboard.press('Control+z');
    check('Undo puts the note back', /^A3, bar 1, beat 1,/.test((await notes(page))[0]), (await notes(page))[0]);

    // Quantize: a note drawn on the 1/32 grid, between two 16ths, moves onto the 1/16 grid
    await page.getByLabel('Piano roll grid').selectOption('12');
    const r = await rowOf(page, 60);
    await page.mouse.click(r.x + r.w * (3.5 / 32), r.y);
    ns = await notes(page);
    const off = ns.find(x => /^C4/.test(x)) ?? '';
    await page.getByLabel('Piano roll grid').selectOption('24');
    await page.getByRole('button', { name: /^Quantize (the chosen notes|every note) to/ }).click();
    const on = (await notes(page)).find(x => /^C4/.test(x)) ?? '', said = await status(page);
    check('Quantize moves an off-grid note onto the grid', /beat 1 and 1\.5 sixteenths/.test(off) && /beat 1 and 2 sixteenths/.test(on) && /1 note moved onto the 1\/16 grid/.test(said), `${off} -> ${on}`);
    await page.getByRole('button', { name: /^Quantize (the chosen notes|every note) to/ }).click();
    check('Quantize says so when everything is already on the grid', /already on the 1\/16 grid/.test(await status(page)), await status(page));

    // Letters are notes here, never song shortcuts (E would pick the Erase tool, Delete would remove the clip)
    await roll.focus();
    await page.keyboard.press('e');
    await page.keyboard.press('Escape'); await page.keyboard.press('Delete');
    check('in the piano roll, letters play notes and Delete never removes the clip', (await page.getByLabel(/^Erase tool/).getAttribute('aria-pressed')) === 'false' && (await page.locator('[data-clip][title^="Organ: bars"]').count()) >= 1);

    // Keys played while the song runs are written into the pattern, on the grid
    const before = (await notes(page)).length;
    await page.getByRole('button', { name: 'Record the keys you play into the pattern' }).click();
    await page.keyboard.press('Space'); await page.waitForTimeout(900);
    const headAt = () => page.locator('[data-piano-head]').evaluate(el => (el.style.opacity === '1' ? new DOMMatrix(getComputedStyle(el).transform).m41 : -1));
    const h0 = await headAt(); await page.waitForTimeout(120); const h1 = await headAt();
    check('the piano roll has a playhead that moves with the song', h0 >= 0 && h1 >= 0 && h1 !== h0, `${Math.round(h0)}px then ${Math.round(h1)}px`);
    await page.keyboard.down('g'); await page.waitForTimeout(170); await page.keyboard.up('g');
    await page.waitForTimeout(250); await page.keyboard.press('Space');
    ns = await notes(page);
    const played = ns.find(x => /^G2/.test(x)) ?? '';
    check('keys played while the song runs are recorded onto the grid', ns.length === before + 1 && /^G2, bar 1, beat \d(?: and \d sixteenths)?, \d+ sixteenths long/.test(played), played || ns.join(' | '));

    // Still there after a reload
    const kept = await notes(page);
    await page.waitForTimeout(400);
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('[data-clip][title^="Organ: bars"]').first().waitFor({ timeout: 15000 });
    await page.getByLabel('More for Organ').click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    await roll.waitFor(); await page.waitForTimeout(200);
    check('Rename goes to the track’s name, next to its sound', await page.evaluate(() => document.activeElement?.matches('[data-piano] input[data-track-name]') ?? false));
    const back = await notes(page);
    check('the instrument and its notes are saved with the project', back.length === kept.length && back.every(x => kept.includes(x)) && (await page.getByLabel('Organ instrument').inputValue()) === 'organ', `${back.length} of ${kept.length} notes`);
    await ctx.close();
  }

  // ── B. One of your own sounds on the keys ──
  {
    const { ctx, page } = await newPage();
    await fresh(page);
    const menu = page.getByRole('menu');
    await page.locator('input[type=file][multiple][accept="audio/*,.mid,.midi"]').setInputFiles({ name: 'tone A.wav', mimeType: 'audio/wav', buffer: wav(chord([57], 3)) });
    await page.locator('[data-clip][title^="tone A: bars"]').first().waitFor();
    await page.waitForTimeout(1200); await idle(page);
    await page.getByLabel('More for tone A', { exact: true }).click();
    await menu.getByRole('menuitem', { name: 'Play it on the keys' }).click();
    await page.locator('[data-piano-scroll]').waitFor();
    check('“Play it on the keys” makes an instrument track from a sound', (await page.getByRole('tab', { name: /^Piano roll: tone A keys/ }).count()) === 1 && (await page.getByLabel('tone A keys instrument').inputValue()) === 'sampler' && (await page.getByLabel('tone A keys sound to play').locator('option:checked').textContent()) === 'tone A');
    await page.getByLabel(/^The note tone A keys/).selectOption('9'); // the file is an A
    await page.getByLabel('Solo tone A keys').click();
    await draw(page, 76, 0, 0.5); // seven semitones above the A the keyboard treats as the sound's own note
    const up = await exportWav(page);
    check('your sound plays at the pitch of the key', tone(up, hz(64), 0.05, 0.7) > 8 * tone(up, 220, 0.05, 0.7) && rms(up, 0.05, 0.7) > 0.02 && rms(up, 0.05, 0.7) > 10 * rms(up, 1.2, 1.6),
      `${(tone(up, hz(64), 0.05, 0.7) / Math.max(1e-9, tone(up, 220, 0.05, 0.7))).toFixed(0)}x the sound's own pitch; level ${rms(up, 0.05, 0.7).toFixed(3)}, after the note ${rms(up, 1.2, 1.6).toFixed(4)}`);
    await ctx.close();
  }

  // ── C. Pads: attack, release and quantize ──
  {
    const { ctx, page } = await newPage();
    await fresh(page);
    await page.getByRole('tab', { name: /Chops/ }).click();
    const steady = new Float32Array(44100 * 4);
    for (let i = 0; i < steady.length; i++) steady[i] = 0.5 * Math.sin((2 * Math.PI * 330 * i) / 44100);
    await page.locator('[data-chops] input[type=file]').first().setInputFiles({ name: 'steady.wav', mimeType: 'audio/wav', buffer: wav(steady) });
    const lenText = page.locator('[data-pad-box]').getByText(/^\d+ ms$/);
    await lenText.waitFor({ timeout: 30000 }); await idle(page);
    await page.getByLabel('How to slice').selectOption('1/4');
    await page.getByRole('button', { name: 'Chop', exact: true }).click();
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: 'Clear pattern' }).click();
    await page.getByLabel(/^Pad 1 \(key/).click();
    await page.getByLabel(/^Step 1: empty/).click();
    const L = parseInt(await lenText.textContent(), 10) / 1000;
    // (the master limiter looks a few milliseconds ahead, so the song starts that much into the file)
    const shape = x => { const mid = rms(x, 0.5 * L, 0.7 * L); return { head: rms(x, 0.03, 0.06) / mid, tail: rms(x, L - 0.05, L - 0.015) / mid, mid }; };
    const plain = shape(await exportWav(page));
    check('a pad with no attack or release plays its slice at full level from start to end', L > 0.3 && plain.mid > 0.02 && plain.head > 0.8 && plain.tail > 0.8, `slice ${L}s, start ${plain.head.toFixed(2)}, end ${plain.tail.toFixed(2)} of the middle`);

    const atk = page.getByLabel('Pad 1 attack'), rel = page.getByLabel('Pad 1 release');
    await atk.focus();
    for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowUp');
    const slow = shape(await exportWav(page));
    check('attack fades the chop in', /^216 ms/.test(await atk.getAttribute('aria-valuetext')) && slow.head < 0.3 && slow.tail > 0.8, `${await atk.getAttribute('aria-valuetext')}; start ${slow.head.toFixed(2)}, end ${slow.tail.toFixed(2)} of the middle`);
    await atk.dblclick();
    await rel.focus();
    for (let i = 0; i < 9; i++) await page.keyboard.press('ArrowUp');
    const soft = shape(await exportWav(page));
    check('release fades the chop out', /^off/.test(await atk.getAttribute('aria-valuetext')) && /^182 ms/.test(await rel.getAttribute('aria-valuetext')) && soft.tail < 0.4 && soft.head > 0.8, `${await rel.getAttribute('aria-valuetext')}; start ${soft.head.toFixed(2)}, end ${soft.tail.toFixed(2)} of the middle`);
    await page.getByRole('button', { name: /^Give every pad the attack and release of pad 1/ }).click();
    await page.waitForTimeout(300);
    const pads = await page.evaluate(() => JSON.parse(localStorage.getItem('jcr-studio-v2')).chopKit.pads);
    check('“To all” gives every pad that attack and release, and they are saved', pads.length >= 2 && pads.every(p => Math.abs(p.rel - 0.18225) < 1e-6 && p.atk === 0), JSON.stringify(pads.slice(0, 2)));

    // Quantize the chop pattern to 1/8: steps 2 and 4 move to steps 3 and 5
    await page.getByRole('button', { name: 'Clear pattern' }).click();
    await page.getByLabel(/^Step 2: empty/).click(); await page.getByLabel(/^Step 4: empty/).click();
    await page.getByLabel('Pad grid').selectOption('2');
    await page.getByRole('button', { name: 'Quantize the chop pattern to 1/8' }).click();
    const filled = async () => (await page.locator('[data-chops] button[aria-label^="Step "]').evaluateAll(els => els.map(e => e.getAttribute('aria-label')))).filter(x => !/empty$/.test(x)).join(' | ');
    check('Quantize moves the chop pattern onto the chosen grid', (await filled()) === 'Step 3: pad 1 | Step 5: pad 1' && /2 chops moved onto the 1\/8 grid/.test(await status(page)), await filled());
    await page.locator('[data-chops]').focus(); await page.keyboard.press('Control+z');
    check('Undo puts the pattern back', (await filled()) === 'Step 2: pad 1 | Step 4: pad 1', await filled());
    await ctx.close();
  }

  // ── D. On a phone ──
  {
    const { ctx, page } = await newPage(true);
    await page.getByRole('button', { name: 'Add a track' }).first().tap();
    await page.getByRole('menuitem', { name: /^Instrument track/ }).tap();
    const roll = page.locator('[data-piano-scroll]');
    await roll.waitFor();
    const b = await roll.boundingBox();
    await page.touchscreen.tap(b.x + 120, b.y + 60);
    await page.waitForTimeout(300);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check('on a phone, a tap on the grid adds a note and nothing runs off the side', (await page.locator('[data-note]').count()) === 1 && b.height >= 200 && wide <= 0 && (await page.getByRole('tab', { name: 'Keys' }).count()) === 1, `${await page.locator('[data-note]').count()} note, ${Math.round(b.height)}px of notes, ${wide}px too wide`);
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
