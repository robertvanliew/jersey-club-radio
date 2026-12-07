// Vocal chops: slice a sample onto 16 pads and sequence them, Jersey-style, with stutters.
// Pure helpers only (tested in chops.test.ts); the pads and playback live in the studio page.

export const PADS = 16;
export const CHOP_STEPS = 32; // two bars of 16ths, like the beat editor
/** Keyboard keys for the 16 pads, laid out as a 4 x 4 grid on the left of the keyboard */
export const PAD_KEYS = ['1', '2', '3', '4', 'q', 'w', 'e', 'r', 'a', 's', 'd', 'f', 'z', 'x', 'c', 'v'];
export const PAD_COLORS = ['#FF0080', '#FF4FA3', '#C77DFF', '#9D6BFF', '#7B6FFF', '#5AA9FF', '#3ED6E6', '#3EE6B0',
  '#7DFF8A', '#D8FF5A', '#FFE14D', '#FFB020', '#FF7A3D', '#FF5A5A', '#FF3D8B', '#E05AFF'];

/** atk and rel: seconds to fade in and to fade out. Missing means a few milliseconds, just enough not to click. */
export type Pad = { semis: number; gain: number; rev: boolean; atk?: number; rel?: number };
/** The longest attack and release, in seconds */
export const PAD_ATK = 1, PAD_REL = 2;
/**
 * A pad's volume over time, in seconds from where it starts: up to `top` by `up`, held, then down to
 * nothing between `down` and `end`. `len` is how long the slice lasts and `play` how long the pad is
 * held (the whole slice, or one repeat of a stutter). A slice played whole fades out over its last
 * `rel` seconds; a stutter rings on for `rel` after each repeat, as far as the slice has sound.
 */
export function padEnv(pad: Pick<Pad, 'gain' | 'atk' | 'rel'>, len: number, play: number) {
  const atk = Math.max(0.003, Math.min(PAD_ATK, pad.atk ?? 0)), fade = Math.max(0.008, Math.min(PAD_REL, pad.rel ?? 0));
  const end = Math.min(len, play - 0.008 + fade), down = Math.max(0.004, end - fade);
  // a pad let go before its attack is over never reaches full level
  return { top: pad.gain * Math.min(1, down / atk), up: Math.min(atk, down), down, end: Math.max(end, down + 0.004) };
}
/** A chop kit: which track it slices, where each slice starts (seconds), and per-pad settings.
 *  A slice runs to the next mark, or to `end` for the last one. */
export type ChopKit = {
  srcId: string; name: string; marks: number[]; end: number; pads: Pad[]; mono: boolean;
  /** The source's key, found on the whole file before slicing. Every pad inherits it. */
  root?: number | null; minor?: boolean | null; keyFrom?: 'acid' | 'name' | 'detected' | 'manual';
  /** Transpose the pads to the project key (on by default) */
  followKey?: boolean;
};
/** One step of the chop pattern: a pad, played once or stuttered 2 to 4 times inside the step */
export type ChopStep = { pad: number; rat: 1 | 2 | 3 | 4 } | null;
export type ChopMode = 'transients' | '1/4' | '1/8' | '1/16';

export const newPad = (): Pad => ({ semis: 0, gain: 1, rev: false });
export const emptyChops = (): ChopStep[] => Array.from({ length: CHOP_STEPS }, () => null);

/** Where a pad's slice starts and ends, in seconds */
export function sliceOf(kit: ChopKit, i: number) {
  const start = kit.marks[i], end = kit.marks[i + 1] ?? kit.end;
  return { start, end: Math.max(start + 0.01, end) };
}

/** Slice evenly by note length, using the sample's own tempo */
export function evenMarks(from: number, to: number, bpm: number, mode: Exclude<ChopMode, 'transients'>, max = PADS) {
  const beats = { '1/4': 1, '1/8': 0.5, '1/16': 0.25 }[mode], step = (60 / (bpm || 120)) * beats, out: number[] = [];
  for (let t = from; t < to - step * 0.25 && out.length < max; t += step) out.push(+t.toFixed(5));
  return out;
}

/**
 * Find where sounds start (syllables, hits) between `from` and `to`: the strongest jumps in loudness,
 * at least 90 ms apart, up to `max`. The window start is always the first slice.
 */
export function onsets(d: Float32Array, sr: number, from: number, to: number, max = PADS) {
  const hop = 256, win = 1024, a = Math.max(0, Math.floor(from * sr)), b = Math.min(d.length, Math.floor(to * sr));
  // The loudness jump only says the sound starts somewhere in that window: find the first sample
  // that gets near the window's peak, and start a couple of milliseconds before it
  const refine = (i0: number) => {
    const lo = Math.max(a, i0), hi = Math.min(b, i0 + win + hop);
    let pk = 0; for (let j = lo; j < hi; j++) pk = Math.max(pk, Math.abs(d[j]));
    let j = lo; while (j < hi && Math.abs(d[j]) < pk * 0.2) j++;
    return Math.max(from, (j - sr * 0.002) / sr);
  };
  const loud: number[] = [];
  for (let i = a; i + win <= b; i += hop) {
    let e = 0; for (let j = i; j < i + win; j++) e += d[j] * d[j];
    loud.push(Math.log10(1e-9 + e / win));
  }
  const flux = loud.map((v, i) => (i ? Math.max(0, v - loud[i - 1]) : 0));
  const mean = flux.reduce((x, y) => x + y, 0) / Math.max(1, flux.length);
  const sd = Math.sqrt(flux.reduce((x, y) => x + (y - mean) ** 2, 0) / Math.max(1, flux.length));
  const peaks: { t: number; s: number }[] = [];
  for (let i = 1; i < flux.length - 1; i++) {
    if (flux[i] > mean + 0.6 * sd && flux[i] > flux[i - 1] && flux[i] >= flux[i + 1]) peaks.push({ t: refine(a + i * hop), s: flux[i] });
  }
  const gap = 0.09, keep: number[] = [from];
  for (const p of peaks.sort((x, y) => y.s - x.s)) {
    if (keep.length >= max) break;
    if (p.t > from && keep.every(k => Math.abs(k - p.t) >= gap)) keep.push(+p.t.toFixed(5));
  }
  return keep.sort((x, y) => x - y);
}

/**
 * The chop hits for one bar (half 0 or 1 of the 2-bar pattern), in 16ths from the bar's start.
 * `len` is null for a single hit (it rings until the next chop or the slice ends) and the
 * stutter length in steps for a stutter. Swing moves offbeat 16ths like the beat editor does.
 */
export function chopHits(steps: ChopStep[], half: 0 | 1, swing = 50) {
  const shift = (Math.min(75, Math.max(50, swing)) - 50) / 50, out: { at: number; pad: number; len: number | null }[] = [];
  for (let i = half * 16; i < half * 16 + 16; i++) {
    const s = steps[i]; if (!s) continue;
    const base = i - half * 16 + (i % 2 ? shift : 0);
    if (s.rat === 1) out.push({ at: base, pad: s.pad, len: null });
    else for (let r = 0; r < s.rat; r++) out.push({ at: base + r / s.rat, pad: s.pad, len: 1 / s.rat });
  }
  return out;
}

/** A starter Jersey chop pattern: call-and-response hits with triplet and 4x stutters into each turn */
export function starterChops(pads: number): ChopStep[] {
  const n = Math.max(1, pads), s = emptyChops();
  const put = (i: number, pad: number, rat: 1 | 2 | 3 | 4 = 1) => { s[i] = { pad: pad % n, rat }; };
  put(0, 0); put(3, 1); put(6, 0, 2); put(10, 2); put(12, 3, 3);
  put(16, 0); put(19, 1); put(22, 4); put(24, 5, 2); put(28, 6, 3); put(30, 7, 4);
  return s;
}

/** The step under a position in bars from a chop clip's start (for recording pads live) */
export const stepAt = (barsIn: number, q = 1) => (((Math.round(((((barsIn % 2) + 2) % 2) * 16) / q) * q) % CHOP_STEPS) + CHOP_STEPS) % CHOP_STEPS;
/** The grids pads can be recorded and quantized to, in 16th steps */
export const PAD_SNAPS: [number, string][] = [[1, '1/16'], [2, '1/8'], [4, '1/4']];
/**
 * Move every step onto a coarser grid (q 16ths apart). Steps already on it stay; the others go to the
 * nearest grid step, and one that lands on a step already taken is dropped (`lost`).
 */
export function quantizeSteps(steps: ChopStep[], q: number): { steps: ChopStep[]; moved: number; lost: number } {
  const out: ChopStep[] = Array.from({ length: CHOP_STEPS }, () => null);
  let moved = 0, lost = 0;
  steps.forEach((x, i) => { if (x && i < CHOP_STEPS && i % q === 0) out[i] = x; });
  steps.forEach((x, i) => {
    if (!x || i >= CHOP_STEPS || i % q === 0) return;
    const to = (Math.round(i / q) * q) % CHOP_STEPS;
    if (out[to]) lost++; else { out[to] = x; moved++; }
  });
  return { steps: out, moved, lost };
}

/** Where to chop by default: from the first real sound, 4 bars at the sample's tempo (or 8 seconds) */
export function defaultWindow(d: Float32Array, sr: number, duration: number, bpm: number) {
  let pk = 0; for (let i = 0; i < d.length; i += 4) pk = Math.max(pk, Math.abs(d[i]));
  let i = 0; while (i < d.length && Math.abs(d[i]) < pk * 0.05) i++;
  const from = Math.max(0, i / sr - 0.01), len = bpm > 0 ? (60 / bpm) * 16 : 8;
  return { from: +from.toFixed(4), to: +Math.min(duration, from + len).toFixed(4) };
}

/** Peak levels of part of a signal, for drawing a slice or a zoomed window */
export function windowPeaks(d: Float32Array, sr: number, from: number, to: number, n: number) {
  const a = Math.max(0, Math.floor(from * sr)), b = Math.min(d.length, Math.ceil(to * sr)), size = Math.max(1, (b - a) / n), out: number[] = [];
  for (let k = 0; k < n; k++) {
    let m = 0; const s = Math.floor(a + k * size), e = Math.min(b, Math.floor(a + (k + 1) * size));
    for (let j = s; j < e; j++) { const v = Math.abs(d[j]); if (v > m) m = v; }
    out.push(m);
  }
  return out;
}
