// Studio key detection, in a real browser against the dev server (npm run dev).
//
//   node tests/e2e/studio-key.mjs [--url http://localhost:5173/studio]
//
// 1. A melodic loop with no key in its name or file gets one, off the main thread, within ~1.5 s
// 2. A kick one-shot stays keyless
// 3. A key set by hand is kept, and survives a reload
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { wav, chord, kick } from './wav.mjs';

const { values: args } = parseArgs({ options: { url: { type: 'string', default: 'http://localhost:5173/studio' } } });
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };

const browser = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { // 404s: the drum kit files are not in the repo yet. Permissions-policy notices come from third-party embeds.
  if (m.type() === 'error' && !/404|Failed to load resource|Permissions policy violation|ipapi.co/.test(m.text())) errors.push(m.text()); });

try {
  await page.goto(args.url, { waitUntil: 'networkidle' });
  await page.getByRole('tab', { name: 'Clip' }).click();
  const addAudio = page.locator('input[type=file][multiple][accept="audio/*,.mid,.midi"]');
  const keyOf = name => page.getByLabel(`${name} key`);

  // 1. A minor, 4 s of an A minor chord: nothing in the name, no ACID chunk
  const t0 = Date.now();
  await addAudio.setInputFiles({ name: 'pad-loop.wav', mimeType: 'audio/wav', buffer: wav(chord([57, 60, 64], 4)) });
  await page.waitForFunction(() => document.querySelector('[aria-label="pad-loop key"]')?.value === '9:m', null, { timeout: 5000 }).catch(() => {});
  const ms = Date.now() - t0;
  check('melodic loop gets its key', (await keyOf('pad-loop').inputValue()) === '9:m', `${await keyOf('pad-loop').inputValue()}, ${ms} ms from upload`);
  check('detected within about a second and a half', ms < 1500 + 1000, `${ms} ms including decode and the upload itself`);
  check('Camelot code shown', await page.getByText('8A', { exact: true }).first().isVisible());

  // 2. A kick one-shot
  await addAudio.setInputFiles({ name: 'my-kick.wav', mimeType: 'audio/wav', buffer: wav(kick()) });
  await page.waitForTimeout(1500);
  check('kick stays keyless', (await keyOf('my-kick').inputValue()) === '', await keyOf('my-kick').inputValue());

  // 3. Override by hand, then reload
  await page.locator('[title^="pad-loop: bars"]').first().click();
  await keyOf('pad-loop').selectOption('0:M');
  check('hand-set key applied', (await keyOf('pad-loop').inputValue()) === '0:M');
  await page.waitForTimeout(500);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  await page.getByRole('tab', { name: 'Clip' }).click();
  await page.locator('[title^="pad-loop: bars"]').first().click();
  check('hand-set key kept after reload', (await keyOf('pad-loop').inputValue()) === '0:M', await keyOf('pad-loop').inputValue());

  // 4. A sample sent to Chops: the key is found on the whole file before slicing, and the pads inherit it
  await page.getByRole('tab', { name: 'Chops' }).click();
  const stabs = new Float32Array([...chord([62, 65, 69], 1.5), ...new Float32Array(4410), ...chord([62, 65, 69], 1.5), ...new Float32Array(4410), ...chord([62, 65, 69], 1.5)]);
  await page.locator('input[type=file][accept="audio/*"]').first().setInputFiles({ name: 'vocal-take.wav', mimeType: 'audio/wav', buffer: wav(stabs) });
  await page.waitForFunction(() => document.querySelector('[aria-label="Chop key"]')?.value, null, { timeout: 5000 }).catch(() => {});
  const chopKey = await page.getByLabel('Chop key').inputValue().catch(() => 'missing');
  check('chopped sample: pads inherit its key (D minor)', chopKey === '2:m', chopKey);
  check('no page errors', errors.length === 0, errors.join(' | '));
} catch (e) {
  check('ran to the end', false, e.message);
} finally {
  await browser.close();
}
const failed = results.filter(r => !r).length;
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
