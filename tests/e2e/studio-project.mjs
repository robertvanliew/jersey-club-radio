// Studio project files, in a real browser against the dev server (npm run dev).
//
//   node tests/e2e/studio-project.mjs [--url http://localhost:5173/studio]
//
// 1. Download path (browsers without the File System Access API): save a song with your own audio,
//    clear site data, open the file in a fresh browser profile, and get the same song back
// 2. File System Access path (Chrome, Edge), with a stand-in file handle: Save writes the file,
//    and a later change is written to it again without pressing Save
import { parseArgs } from 'node:util';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { wav, chord } from './wav.mjs';

const { values: args } = parseArgs({ options: { url: { type: 'string', default: 'http://localhost:5173/studio' } } });
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const noFsa = () => { delete window.showSaveFilePicker; delete window.showOpenFilePicker; };

const browser = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
const errors = [];
async function newPage(init) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(e.message));
  // 404s: the drum kit files are not in the repo yet. Permissions-policy notices come from third-party embeds.
  page.on('console', m => { if (m.type() === 'error' && !/404|Failed to load resource|Permissions policy violation|ipapi.co/.test(m.text())) errors.push(m.text()); });
  page.on('dialog', d => d.accept());
  return { ctx, page };
}
const vocal = new Float32Array([...chord([57, 60, 64], 2), ...chord([53, 57, 60], 2)]); // Am then F: A minor

try {
  // ── 1. Save (download), clear site data, open on another "device" ──
  {
    const { ctx, page } = await newPage(noFsa);
    await page.goto(args.url, { waitUntil: 'networkidle' });
    await page.getByLabel('Project name').fill('Save test');
    await page.locator('input[type=file][multiple][accept="audio/*,.mid,.midi"]').setInputFiles({ name: 'my-vocal.wav', mimeType: 'audio/wav', buffer: wav(vocal) });
    await page.locator('[title^="my-vocal: bars"]').first().waitFor();
    await page.waitForTimeout(1500); // key detection and storage
    const tracksBefore = await page.locator('[title*=": bars"]').count();

    const [download] = await Promise.all([page.waitForEvent('download'), page.getByLabel('Save project').click()]);
    const file = join(mkdtempSync(join(tmpdir(), 'jcs-')), download.suggestedFilename());
    await download.saveAs(file);
    const bytes = readFileSync(file);
    check('save downloads one project file', download.suggestedFilename() === 'save-test.jcstudio' && bytes.subarray(0, 2).toString() === 'PK', `${download.suggestedFilename()}, ${bytes.length} bytes`);
    check('the file carries the audio', bytes.length > vocal.length * 2, `${bytes.length} bytes for ${vocal.length * 2} bytes of audio`);

    // Clear site data, as the browser's "clear site data" would
    await page.evaluate(async () => { localStorage.clear(); await new Promise(r => { const q = indexedDB.deleteDatabase('jcr-studio'); q.onsuccess = q.onerror = q.onblocked = r; }); });
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(1000);
    check('site data cleared: the song is gone', (await page.getByLabel('Project name').inputValue()) !== 'Save test' && (await page.locator('[title^="my-vocal: bars"]').count()) === 0);
    await ctx.close();

    // Another device: a fresh profile with nothing stored
    const fresh = await newPage(noFsa);
    await fresh.page.goto(args.url, { waitUntil: 'networkidle' });
    await Promise.all([fresh.page.waitForEvent('load'), fresh.page.locator('[data-project-open]').setInputFiles(file)]);
    await fresh.page.waitForLoadState('networkidle');
    await fresh.page.locator('[title^="my-vocal: bars"]').first().waitFor({ timeout: 8000 }).catch(() => {});
    check('opened: same song name', (await fresh.page.getByLabel('Project name').inputValue()) === 'Save test');
    check('opened: your audio track is back', (await fresh.page.locator('[title^="my-vocal: bars"]').count()) === 1);
    check('opened: same tracks', (await fresh.page.locator('[title*=": bars"]').count()) === tracksBefore, `${tracksBefore} before`);
    await fresh.page.getByRole('tab', { name: 'Clip' }).click();
    await fresh.page.locator('[title^="my-vocal: bars"]').first().click();
    check('opened: its key came along', (await fresh.page.getByLabel('my-vocal key').inputValue()) === '9:m', await fresh.page.getByLabel('my-vocal key').inputValue());
    // and it plays: the audio decoded
    await fresh.page.locator('button[title="Play / stop (Space)"]').click();
    await fresh.page.waitForTimeout(800);
    check('opened: it plays', await fresh.page.getByLabel('Stop').isVisible());
    await fresh.page.getByLabel('Stop').click();
    // Reload: it stays (the audio went into this browser's storage)
    await fresh.page.reload({ waitUntil: 'networkidle' });
    await fresh.page.locator('[title^="my-vocal: bars"]').first().waitFor({ timeout: 8000 }).catch(() => {});
    check('opened song survives a reload', (await fresh.page.locator('[title^="my-vocal: bars"]').count()) === 1);
    await fresh.ctx.close();
  }

  // ── 2. File System Access: pick once, then it autosaves ──
  {
    const fakeFsa = () => {
      window.__writes = [];
      const handle = {
        name: 'my-song.jcstudio', kind: 'file',
        queryPermission: async () => 'granted', requestPermission: async () => 'granted',
        getFile: async () => new File([window.__writes.at(-1) ?? new Uint8Array()], 'my-song.jcstudio'),
        createWritable: async () => { const parts = []; return { write: async d => { parts.push(new Uint8Array(await d.arrayBuffer())); }, close: async () => { window.__writes.push(parts[0]); } }; },
      };
      window.showSaveFilePicker = async () => handle;
      window.showOpenFilePicker = async () => [handle];
    };
    const { ctx, page } = await newPage(fakeFsa);
    await page.goto(args.url, { waitUntil: 'networkidle' });
    await page.getByLabel('Save project').click();
    await page.waitForFunction(() => window.__writes.length >= 1, null, { timeout: 8000 }).catch(() => {});
    const first = await page.evaluate(() => window.__writes.length);
    check('save writes the chosen file', first >= 1, `${first} write(s)`);
    await page.getByLabel('Project name').fill('Autosaved');
    await page.waitForFunction(n => window.__writes.length > n, first, { timeout: 8000 }).catch(() => {});
    const after = await page.evaluate(() => window.__writes.length);
    const name = await page.evaluate(() => { const b = window.__writes.at(-1); const s = new TextDecoder().decode(b); return /"name":"([^"]*)"/.exec(s)?.[1]; });
    check('a later change autosaves to the same file', after > first && name === 'Autosaved', `${after} writes, name in file: ${name}`);
    await ctx.close();
  }
  check('no page errors', errors.length === 0, errors.join(' | '));
} catch (e) {
  check('ran to the end', false, e.message);
} finally {
  await browser.close();
}
const failed = results.filter(r => !r).length;
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
