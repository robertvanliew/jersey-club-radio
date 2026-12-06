// ── Musical key: detection, Camelot codes and key-aware transposing ─────────
// Pure functions (no DOM, no Web Audio) so they run in a Web Worker and in unit tests.

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** A key: root 0..11 (C..B). minor is null when only the root is known (an ACID chunk stores no mode). */
export type MusicKey = { root: number; minor: boolean | null };
export type DetectedKey = { root: number; minor: boolean; confidence: number };

// Krumhansl-Kessler probe-tone profiles, as used by the Krumhansl-Schmuckler key-finding algorithm
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

/** Camelot wheel code: C major is 8B, A minor is 8A. Relative major and minor share the number. */
export function camelot(root: number, minor: boolean): string {
  const tonic = minor ? (root + 3) % 12 : root; // a minor key sits on its relative major's number
  return `${(((tonic * 7) % 12) + 7) % 12 + 1}${minor ? 'A' : 'B'}`;
}

/** "A minor (8A)", "C major (8B)", or just "A" when the mode is unknown */
export function keyLabel(k: MusicKey | null | undefined, withCode = true): string {
  if (!k) return 'Unknown';
  if (k.minor == null) return NOTE_NAMES[k.root];
  const name = `${NOTE_NAMES[k.root]} ${k.minor ? 'minor' : 'major'}`;
  return withCode ? `${name} (${camelot(k.root, k.minor)})` : name;
}

/** Smallest transpose (semitones, -5..+6) between two roots */
export function rootShift(from: number, to: number) { const d = (((to - from) % 12) + 12) % 12; return d > 6 ? d - 12 : d; }

/**
 * Semitones that move a loop in key `from` to the project key `to`. When both modes are known it
 * matches the Camelot number (the relative-major tonic), so an A minor loop in a C major project
 * stays put, where comparing roots alone would shift it by three semitones.
 */
export function keyShiftFull(from: MusicKey, to: MusicKey): number {
  if (from.minor == null || to.minor == null) return rootShift(from.root, to.root);
  const tonic = (k: MusicKey) => (k.minor ? k.root + 3 : k.root) % 12;
  return rootShift(tonic(from), tonic(to));
}

/** Read a key from a file name: "Vocal Gmin 140", "Pad F#maj", "Keys Bbm". Only a letter next to maj/min/m counts. */
export function keyFromName(n: string): MusicKey | null {
  const m = n.match(/(?:^|[\s_\-(])([A-G])(#|b|♯|♭)?\s?(major|minor|maj|min|Maj|Min|m)(?=$|[\s_\-).\d])/);
  if (!m) return null;
  let k = NOTE_NAMES.indexOf(m[1]);
  if (m[2] === '#' || m[2] === '♯') k++;
  if (m[2] === 'b' || m[2] === '♭') k--;
  const minor = m[3] === 'm' || /^min/i.test(m[3]);
  return { root: (k + 12) % 12, minor };
}

// ── Analysis ────────────────────────────────────────────────────────────────

/** In-place radix-2 FFT on (re, im), length a power of two */
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang), half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

export type KeyAnalysis = { chroma: number[]; flatness: number; tonalShare: number; activeClasses: number; scores: { root: number; minor: boolean; r: number }[] };

const LO_HZ = 100, HI_HZ = 2000, MAX_SEC = 480;

/**
 * Build a 12-bin chroma profile: Hann-windowed frames, spectral peaks between 100 Hz and 2 kHz
 * (with parabolic interpolation for the exact frequency), each folded onto its pitch class.
 * Also measures how noise-like the band is (spectral flatness, 0 tonal .. 1 noise) and what share
 * of the energy sits in that band, so drums and noise can be turned away.
 */
export function analyzeKey(data: Float32Array, sampleRate: number): KeyAnalysis {
  // Down to about 11 kHz: a box filter then decimation. Plenty for 100 Hz to 2 kHz.
  const factor = Math.max(1, Math.floor(sampleRate / 11025)), sr = sampleRate / factor;
  const len = Math.min(Math.floor(data.length / factor), Math.floor(MAX_SEC * sr));
  const x = new Float32Array(len);
  for (let i = 0; i < len; i++) { let s = 0; const o = i * factor; for (let j = 0; j < factor; j++) s += data[o + j]; x[i] = s / factor; }

  const N = 4096, hop = 2048, win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  const lo = Math.max(2, Math.ceil((LO_HZ * N) / sr)), hi = Math.min(N / 2 - 2, Math.floor((HI_HZ * N) / sr));
  const chroma = new Array(12).fill(0);
  const re = new Float64Array(N), im = new Float64Array(N), p = new Float64Array(N / 2);
  let flatSum = 0, flatW = 0, bandE = 0, totalE = 0;

  for (let o = 0; o + N <= len || (o === 0 && len > 0); o += hop) {
    for (let i = 0; i < N; i++) { re[i] = o + i < len ? x[o + i] * win[i] : 0; im[i] = 0; }
    fft(re, im);
    let frameE = 0;
    for (let k = 1; k < N / 2; k++) { p[k] = re[k] * re[k] + im[k] * im[k]; frameE += p[k]; }
    if (frameE < 1e-6) { if (o + N > len) break; continue; } // silence
    let band = 0, logSum = 0;
    for (let k = lo; k <= hi; k++) { band += p[k]; logSum += Math.log(p[k] + 1e-12); }
    const nb = hi - lo + 1;
    totalE += frameE; bandE += band;
    if (band > 0) { flatSum += (Math.exp(logSum / nb) / (band / nb)) * band; flatW += band; }
    // Peaks only, so a noise floor does not smear across all twelve classes
    const floor = (band / nb) * 2;
    for (let k = lo; k <= hi; k++) {
      if (p[k] <= floor || p[k] < p[k - 1] || p[k] < p[k + 1]) continue;
      const a = Math.log(p[k - 1] + 1e-12), b = Math.log(p[k] + 1e-12), c = Math.log(p[k + 1] + 1e-12);
      const d = a - 2 * b + c, off = d < 0 ? (0.5 * (a - c)) / d : 0;
      const f = ((k + off) * sr) / N, midi = 69 + 12 * Math.log2(f / 440);
      const pc = ((Math.round(midi) % 12) + 12) % 12;
      chroma[pc] += Math.sqrt(p[k]);
    }
    if (o + N > len) break;
  }

  const max = Math.max(...chroma), sum = chroma.reduce((a, b) => a + b, 0);
  const norm = max > 0 ? chroma.map(v => v / max) : chroma;
  const activeClasses = norm.filter(v => v >= 0.3).length;
  const scores: KeyAnalysis['scores'] = [];
  if (sum > 0) {
    for (let root = 0; root < 12; root++) for (const minor of [false, true]) {
      const prof = minor ? MINOR : MAJOR, rot = norm.map((_, i) => prof[(i - root + 12) % 12]);
      scores.push({ root, minor, r: pearson(norm, rot) });
    }
    scores.sort((a, b) => b.r - a.r);
  }
  return { chroma: norm, flatness: flatW ? flatSum / flatW : 1, tonalShare: totalE ? bandE / totalE : 0, activeClasses, scores };
}

function pearson(a: number[], b: number[]) {
  const n = a.length, ma = a.reduce((s, v) => s + v, 0) / n, mb = b.reduce((s, v) => s + v, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; num += x * y; da += x * x; db += y * y; }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

/** Below these, the audio is treated as a drum, a one-shot or noise, and gets no key */
export const KEY_GATES = { minSeconds: 1.5, maxFlatness: 0.18, minTonalShare: 0.08, minClasses: 3, minR: 0.5 };

/**
 * Detect the key of a loop, an acapella or a song: chroma matched against the 24
 * Krumhansl-Schmuckler major and minor templates. Returns null for drums, one-shots,
 * noise and anything else without a clear tonal centre.
 */
export function detectKey(data: Float32Array, sampleRate: number): DetectedKey | null {
  if (data.length < KEY_GATES.minSeconds * sampleRate) return null; // one-shots: kicks, claps, squeaks
  const a = analyzeKey(data, sampleRate), best = a.scores[0];
  if (!best) return null;
  if (a.flatness > KEY_GATES.maxFlatness || a.tonalShare < KEY_GATES.minTonalShare || a.activeClasses < KEY_GATES.minClasses || best.r < KEY_GATES.minR) return null;
  return { root: best.root, minor: best.minor, confidence: Math.round(best.r * 100) / 100 };
}
