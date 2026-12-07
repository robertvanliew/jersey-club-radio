// Jersey Club Studio engine: a velocity-sensitive drum pattern, sample + synth voices,
// tempo detection for imported audio, and MIDI export with real velocities.
// The page is src/app/pages/Studio.tsx. Pure helpers (events, toMidi, detectBpm, swing)
// are unit-tested in studio.test.ts.

import { PRESETS as KICK_PRESETS, type Grid } from './jerseyDrums';

export const LANES = ['kick', 'clap', 'snare', 'hat', 'openhat', 'squeak', 'vox'] as const;
export type Lane = typeof LANES[number];
export const STEPS = 32; // 2 bars of 16th notes
export const BEATS = STEPS / 4;
/** Velocity per step, 0 = off, 1..127 = on (MIDI velocity). A beat of a lane can instead hold
 *  three 16th-note triplets, the Jersey triplet kick: trip[lane][beat] = [v, v, v]. */
export type Pattern = Record<Lane, number[]> & { trip?: Partial<Record<Lane, Record<number, number[]>>> };
/** Length of one triplet cell, in 16th notes */
export const TRIP = 4 / 3;

export const LANE_LABEL: Record<Lane, string> = { kick: 'Kick', clap: 'Clap', snare: 'Snare', hat: 'Hat', openhat: 'Open hat', squeak: 'Squeak', vox: 'Vocal chop' };
export const LANE_COLOR: Record<Lane, string> = { kick: '#FF0080', clap: '#C77DFF', snare: '#FF6EC7', hat: '#7B6FFF', openhat: '#5AA9FF', squeak: '#FFB020', vox: '#3EE6B0' };
/** General MIDI drum map; squeak C4 and vocal chop D4 so any sound can sit on them */
export const MIDI_NOTES: Record<Lane, number> = { kick: 36, clap: 39, snare: 38, hat: 42, openhat: 46, squeak: 60, vox: 62 };

export const DEFAULT_VEL = 100, ACCENT_VEL = 127, GHOST_VEL = 45;

/** Pattern lengths on offer. A pattern holds 16 steps per bar; a new one is 2 bars. */
export const PATTERN_BARS = [1, 2, 4, 8] as const;
export const emptyPattern = (bars = 2): Pattern => Object.fromEntries(LANES.map(l => [l, Array(bars * 16).fill(0)])) as Pattern;
/** How many bars the pattern runs before it repeats */
export const patternBars = (p: Pattern) => Math.max(1, Math.round((p.kick?.length ?? STEPS) / 16));
export function clonePattern(p: Pattern): Pattern {
  const len = p.kick?.length ?? STEPS;
  const n = Object.fromEntries(LANES.map(l => [l, Array.from({ length: len }, (_, i) => p[l]?.[i] ?? 0)])) as Pattern;
  const t: NonNullable<Pattern['trip']> = {};
  for (const l of LANES) {
    const beats = p.trip?.[l];
    if (beats && Object.keys(beats).length) t[l] = Object.fromEntries(Object.entries(beats).map(([b, v]) => [b, [...v]]));
  }
  if (Object.keys(t).length) n.trip = t;
  return n;
}

/**
 * Make the pattern 1, 2, 4 or 8 bars long. Growing repeats what is there, so the new bars start
 * as a copy you can change for variety; shrinking keeps the first bars. The song's length is
 * not touched: the pattern just repeats under every Beat clip.
 */
export function resizePattern(p: Pattern, bars: number): Pattern {
  const from = patternBars(p), src = clonePattern(p), steps = bars * 16;
  const n = Object.fromEntries(LANES.map(l => [l, Array.from({ length: steps }, (_, i) => src[l][i % (from * 16)])])) as Pattern;
  const t: NonNullable<Pattern['trip']> = {};
  for (const l of LANES) for (const [b, cells] of Object.entries(src.trip?.[l] ?? {})) {
    for (let at = +b; at < bars * 4; at += from * 4) (t[l] ??= {})[at] = [...cells];
  }
  if (Object.keys(t).length) n.trip = t;
  return n;
}

export const tripOf = (p: Pattern, lane: Lane, beat: number): number[] | undefined => p.trip?.[lane]?.[beat];

/** Switch one beat of a lane between four 16ths and three triplets, carrying its hits across */
export function toggleTrip(p: Pattern, lane: Lane, beat: number): Pattern {
  const n = clonePattern(p), s = beat * 4, t = (n.trip ??= {}), lt = (t[lane] ??= {});
  if (lt[beat]) {
    const [a, b, c] = lt[beat];
    delete lt[beat];
    n[lane].splice(s, 4, a, b, 0, c); // triplets at 0, 1.33, 2.67 land on 16ths 0, 1, 3
  } else {
    const v = n[lane].slice(s, s + 4);
    lt[beat] = [v[0], v[1], Math.max(v[2], v[3])];
    n[lane].splice(s, 4, 0, 0, 0, 0);
  }
  if (!Object.keys(lt).length) delete t[lane];
  if (!Object.keys(t).length) delete n.trip;
  return n;
}

/** Set one triplet cell's velocity (the beat must already be in triplet mode) */
export function setTrip(p: Pattern, lane: Lane, beat: number, k: number, vel: number): Pattern {
  const n = clonePattern(p), cells = n.trip?.[lane]?.[beat];
  if (cells) cells[k] = vel;
  return n;
}

/** A kick-pattern-page grid (on/off) as a Studio pattern with musical velocities:
 *  downbeats loudest, offbeat hats softer, so it grooves before anyone touches it */
export function fromGrid(g: Grid): Pattern {
  const p = emptyPattern();
  g.kick.forEach((on, i) => { if (on) p.kick[i] = i % 16 === 0 ? 120 : i % 4 === 0 ? 108 : 96; });
  g.clap.forEach((on, i) => { if (on) p.clap[i] = 110; });
  g.hat.forEach((on, i) => { if (on) p.hat[i] = i % 4 === 2 ? 72 : 58; });
  g.squeak.forEach((on, i) => { if (on) p.squeak[i] = 96; });
  return p;
}

export const PRESETS = KICK_PRESETS.map(pr => ({ id: pr.id, name: pr.name, note: pr.note, roll: pr.roll, pattern: fromGrid(pr.grid) }));

export type Hit = { lane: Lane; at: number; vel: number; jitter: number };

/** Small deterministic PRNG so humanize is repeatable per loop (and testable) */
export function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 100000) / 100000; };
}

/**
 * Every hit in one pass of the pattern (2 bars unless it was resized), in 16th-note units from its start.
 * swing: 50 (straight) to 75 (hard shuffle), MPC-style: offbeat 16ths move later.
 * humanize: 0..1, random velocity (±12) and timing (±6 ms) drift.
 * roll: replace the pattern's last beat of kicks with six rising 16th-note-triplet kicks.
 */
export function events(p: Pattern, opts: { swing?: number; humanize?: number; roll?: boolean; seed?: number } = {}): Hit[] {
  const swing = Math.min(75, Math.max(50, opts.swing ?? 50));
  const shift = (swing - 50) / 50; // in steps, applied to odd 16ths
  const hum = Math.min(1, Math.max(0, opts.humanize ?? 0));
  const rand = rng(opts.seed ?? 1);
  const len = p.kick.length, lastBeat = len / 4 - 1; // the roll sits on the pattern's last beat
  const out: Hit[] = [];
  const hit = (lane: Lane, at: number, v: number) => {
    const dv = hum ? (rand() * 2 - 1) * 12 * hum : 0;
    const dt = hum ? (rand() * 2 - 1) * 0.006 * hum : 0;
    out.push({ lane, at, vel: Math.round(Math.min(127, Math.max(1, v + dv))), jitter: dt });
  };
  for (const lane of LANES) {
    const trips = p.trip?.[lane];
    p[lane].forEach((v, i) => {
      if (!v || trips?.[Math.floor(i / 4)]) return;
      if (opts.roll && lane === 'kick' && i >= len - 4) return;
      hit(lane, i + (i % 2 ? shift : 0), v);
    });
    // Triplets keep their own spacing; swing only moves straight 16ths
    if (trips) for (const [b, cells] of Object.entries(trips)) cells.forEach((v, k) => {
      if (!v || (opts.roll && lane === 'kick' && +b >= lastBeat)) return;
      hit(lane, +b * 4 + k * TRIP, v);
    });
  }
  if (opts.roll) for (let k = 0; k < 6; k++) out.push({ lane: 'kick', at: len - 4 + k * (4 / 6), vel: 70 + k * 10, jitter: 0 });
  return out.sort((a, b) => a.at - b.at);
}

/** Velocity to amplitude: a curve, not a straight line, so soft hits really are soft */
export const velGain = (vel: number) => Math.pow(Math.min(127, Math.max(0, vel)) / 127, 1.6);
/** Velocity to brightness: soft hits are darker, like a real drum */
export const velCutoff = (vel: number) => 1800 + Math.pow(vel / 127, 2) * 18200;

// ── Voices ───────────────────────────────────────────────────────────────────

type Voice = (ctx: BaseAudioContext, out: AudioNode, t: number, vel: number) => void;

let noiseBuf: AudioBuffer | null = null;
function noise(ctx: BaseAudioContext) {
  if (noiseBuf && noiseBuf.sampleRate === ctx.sampleRate) return noiseBuf;
  noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return noiseBuf;
}
function env(ctx: BaseAudioContext, t: number, peak: number, attack: number, decay: number) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  return g;
}
function drive(ctx: BaseAudioContext, amount: number) {
  const ws = ctx.createWaveShaper(), n = 1024, c = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.tanh(x * amount) / Math.tanh(amount); }
  ws.curve = c; return ws;
}

/** Built-in fallback sounds, used for any lane without a sample. Velocity shapes level,
 *  brightness and (for the kick) punch. */
const SYNTH: Partial<Record<Lane, Voice>> = {
  kick(ctx, out, t, vel) {
    const v = velGain(vel), o = ctx.createOscillator(), g = env(ctx, t, v, 0.004, 0.3 + 0.08 * v), ws = drive(ctx, 1.5 + 1.5 * v);
    o.type = 'sine';
    o.frequency.setValueAtTime(120 + 70 * v, t); o.frequency.exponentialRampToValueAtTime(47, t + 0.09);
    o.connect(ws).connect(g).connect(out); o.start(t); o.stop(t + 0.42);
    const c = ctx.createBufferSource(), hp = ctx.createBiquadFilter(), cg = env(ctx, t, 0.28 * v * v, 0.001, 0.012);
    c.buffer = noise(ctx); hp.type = 'highpass'; hp.frequency.value = 2500;
    c.connect(hp).connect(cg).connect(out); c.start(t, Math.random() * 0.5, 0.02);
  },
  clap(ctx, out, t, vel) {
    const v = velGain(vel), bp = ctx.createBiquadFilter(), g = ctx.createGain();
    bp.type = 'bandpass'; bp.frequency.value = 900 + 700 * v; bp.Q.value = 0.9; bp.connect(g).connect(out);
    g.gain.setValueAtTime(0.0001, t);
    [0, 0.011, 0.022].forEach(dt => { g.gain.setValueAtTime(0.9 * v, t + dt); g.gain.exponentialRampToValueAtTime(0.15 * v + 0.0001, t + dt + 0.009); });
    g.gain.setValueAtTime(0.7 * v + 0.0001, t + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
    const s = ctx.createBufferSource(); s.buffer = noise(ctx); s.connect(bp); s.start(t, Math.random() * 0.5, 0.27);
  },
  snare(ctx, out, t, vel) {
    const v = velGain(vel), o = ctx.createOscillator(), og = env(ctx, t, 0.5 * v, 0.002, 0.11);
    o.type = 'triangle'; o.frequency.setValueAtTime(230, t); o.frequency.exponentialRampToValueAtTime(170, t + 0.08);
    o.connect(og).connect(out); o.start(t); o.stop(t + 0.14);
    const s = ctx.createBufferSource(), lp = ctx.createBiquadFilter(), hp = ctx.createBiquadFilter(), ng = env(ctx, t, 0.6 * v, 0.002, 0.18);
    s.buffer = noise(ctx); hp.type = 'highpass'; hp.frequency.value = 1200; lp.type = 'lowpass'; lp.frequency.value = velCutoff(vel);
    s.connect(hp).connect(lp).connect(ng).connect(out); s.start(t, Math.random() * 0.5, 0.22);
  },
  hat(ctx, out, t, vel) {
    const v = velGain(vel), hp = ctx.createBiquadFilter(), lp = ctx.createBiquadFilter(), g = env(ctx, t, 0.32 * v, 0.001, 0.04);
    hp.type = 'highpass'; hp.frequency.value = 7000; lp.type = 'lowpass'; lp.frequency.value = velCutoff(vel);
    const s = ctx.createBufferSource(); s.buffer = noise(ctx); s.connect(hp).connect(lp).connect(g).connect(out); s.start(t, Math.random() * 0.5, 0.05);
  },
  openhat(ctx, out, t, vel) {
    const v = velGain(vel), hp = ctx.createBiquadFilter(), lp = ctx.createBiquadFilter(), g = env(ctx, t, 0.26 * v, 0.002, 0.3);
    hp.type = 'highpass'; hp.frequency.value = 6500; lp.type = 'lowpass'; lp.frequency.value = velCutoff(vel);
    const s = ctx.createBufferSource(); s.buffer = noise(ctx); s.connect(hp).connect(lp).connect(g).connect(out); s.start(t, Math.random() * 0.5, 0.34);
  },
  /** An original squeak-style creak, not the copyrighted "Some Cut" sample */
  squeak(ctx, out, t, vel) {
    const v = velGain(vel), o = ctx.createOscillator(), lfo = ctx.createOscillator(), lg = ctx.createGain(), bp = ctx.createBiquadFilter(), g = env(ctx, t, 0.35 * v, 0.02, 0.16);
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(900, t); o.frequency.linearRampToValueAtTime(1400, t + 0.07); o.frequency.linearRampToValueAtTime(1100, t + 0.16);
    lfo.frequency.value = 38; lg.gain.value = 120; lfo.connect(lg).connect(o.frequency);
    bp.type = 'bandpass'; bp.frequency.value = 1500; bp.Q.value = 6;
    o.connect(bp).connect(g).connect(out); o.start(t); lfo.start(t); o.stop(t + 0.2); lfo.stop(t + 0.2);
  },
};

/** Play one hit: the lane's sample if loaded, otherwise the built-in sound */
export function playHit(ctx: BaseAudioContext, out: AudioNode, lane: Lane, t: number, vel: number, sample?: AudioBuffer | null) {
  if (sample) {
    const src = ctx.createBufferSource(), lp = ctx.createBiquadFilter(), g = ctx.createGain();
    src.buffer = sample; lp.type = 'lowpass'; lp.frequency.value = velCutoff(vel); lp.Q.value = 0.5;
    g.gain.value = velGain(vel);
    src.connect(lp).connect(g).connect(out); src.start(t);
    return;
  }
  SYNTH[lane]?.(ctx, out, t, vel);
}
export const hasBuiltIn = (lane: Lane) => !!SYNTH[lane];

/** Where the site's own kit lives; each lane is <lane>.wav (see public/sounds/README.md) */
export const KIT_URL = '/sounds/jersey-kit-1';
/** The lanes the kit has a file for. Add a lane here when its file is added to public/ (a test
 *  checks every one exists). Lanes not listed keep the built-in sound and aren't requested. */
export const KIT_LANES: readonly Lane[] = ['kick', 'clap', 'snare', 'hat', 'openhat'];
export const kitFile = (lane: Lane) => `${KIT_URL}/${lane}.wav`;

/** Load the site kit. A file that fails to load is skipped, so its lane falls back to the built-in sound. */
export async function loadKit(ctx: BaseAudioContext): Promise<Partial<Record<Lane, AudioBuffer>>> {
  const kit: Partial<Record<Lane, AudioBuffer>> = {};
  await Promise.all(KIT_LANES.map(async lane => {
    try {
      const r = await fetch(kitFile(lane));
      if (!r.ok || (r.headers.get('content-type') ?? '').includes('text/html')) return;
      kit[lane] = await ctx.decodeAudioData(await r.arrayBuffer());
    } catch { /* not in the kit: use the built-in sound */ }
  }));
  return kit;
}

// ── Tempo detection ──────────────────────────────────────────────────────────

/**
 * Estimate the tempo of a loop or song: an onset-strength envelope, then autocorrelation
 * over 70 to 180 BPM, with a small preference for the Jersey club range. Returns the BPM
 * (one decimal) and a 0..1 confidence. Producers can always correct it by hand.
 */
export function detectBpm(data: Float32Array, sampleRate: number): { bpm: number; confidence: number } {
  const hop = 512, frame = 1024;
  const n = Math.floor((data.length - frame) / hop);
  if (n < 16) return { bpm: 0, confidence: 0 };
  const energy = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let e = 0; const o = f * hop;
    for (let i = 0; i < frame; i++) { const s = data[o + i]; e += s * s; }
    energy[f] = Math.log1p(e * 100);
  }
  const onset = new Float32Array(n);
  for (let f = 1; f < n; f++) onset[f] = Math.max(0, energy[f] - energy[f - 1]);
  const mean = onset.reduce((a, b) => a + b, 0) / n;
  for (let f = 0; f < n; f++) onset[f] -= mean;

  const fps = sampleRate / hop;
  let best = 0, bestScore = -Infinity, total = 0, count = 0;
  for (let bpm = 70; bpm <= 180; bpm += 0.5) {
    const lag = (60 / bpm) * fps;
    let s = 0;
    // Sum correlation at 1x, 2x and 4x the beat lag so the bar structure reinforces it
    for (const mult of [1, 2, 4]) {
      const L = lag * mult, l0 = Math.floor(L), frac = L - l0;
      if (l0 + 1 >= n) continue;
      for (let f = 0; f + l0 + 1 < n; f++) s += onset[f] * (onset[f + l0] * (1 - frac) + onset[f + l0 + 1] * frac);
    }
    const weight = bpm >= 125 && bpm <= 160 ? 1.06 : 1; // Jersey club lives here
    s *= weight;
    total += s; count++;
    if (s > bestScore) { bestScore = s; best = bpm; }
  }
  // Prefer the double tempo when the half tempo wins (a 70 BPM read of a 140 loop)
  if (best < 100) best *= 2;
  const avg = total / count;
  const confidence = bestScore > 0 ? Math.max(0, Math.min(1, (bestScore - avg) / (Math.abs(bestScore) + 1e-9))) : 0;
  return { bpm: Math.round(best * 10) / 10, confidence: Math.round(confidence * 100) / 100 };
}

// ── MIDI ─────────────────────────────────────────────────────────────────────

const PPQ = 96;
const vlq = (n: number) => { const b = [n & 0x7f]; while ((n >>= 7)) b.unshift((n & 0x7f) | 0x80); return b; };

/** Standard MIDI file (format 0, channel 10) of the pattern with its velocities, `loops` times */
export function toMidi(p: Pattern, bpm: number, opts: { loops?: number; swing?: number; roll?: boolean } = {}): Uint8Array {
  const loops = opts.loops ?? 4, tick16 = PPQ / 4;
  const msgs: { t: number; d: number[] }[] = [];
  for (let l = 0; l < loops; l++) for (const e of events(p, { swing: opts.swing, roll: opts.roll })) {
    const t = Math.round((l * p.kick.length + e.at) * tick16), note = MIDI_NOTES[e.lane];
    msgs.push({ t, d: [0x99, note, e.vel] }, { t: t + tick16 / 2, d: [0x89, note, 0] });
  }
  msgs.sort((a, b) => a.t - b.t || (a.d[0] === 0x89 ? -1 : 1));
  const usPerQ = Math.round(60_000_000 / bpm);
  const body: number[] = [0x00, 0xff, 0x51, 0x03, (usPerQ >> 16) & 0xff, (usPerQ >> 8) & 0xff, usPerQ & 0xff, 0x00, 0xff, 0x58, 0x04, 4, 2, 24, 8];
  let last = 0;
  for (const m of msgs) { body.push(...vlq(m.t - last), ...m.d); last = m.t; }
  body.push(0x00, 0xff, 0x2f, 0x00);
  const len = body.length;
  return new Uint8Array([
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, (PPQ >> 8) & 0xff, PPQ & 0xff,
    0x4d, 0x54, 0x72, 0x6b, (len >>> 24) & 0xff, (len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff,
    ...body,
  ]);
}

// ── MIDI import ──────────────────────────────────────────────────────────────

export type MidiNote = { at: number; note: number; vel: number; len?: number }; // at and len: 16th notes; len is missing when the file never ends the note

/** Read the note-ons and first tempo of a standard MIDI file (format 0 or 1) */
export function parseMidi(b: Uint8Array): { notes: MidiNote[]; bpm: number | null } {
  const str = (i: number) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
  const u32 = (i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  if (str(0) !== 'MThd') throw new Error('Not a MIDI file');
  const div = (b[12] << 8) | b[13];
  if (div & 0x8000) throw new Error('SMPTE-timed MIDI is not supported');
  const notes: MidiNote[] = [];
  let bpm: number | null = null, i = 8 + u32(4);
  while (i + 8 <= b.length && str(i) === 'MTrk') {
    const end = i + 8 + u32(i + 4);
    let j = i + 8, t = 0, run = 0;
    const open = new Map<number, MidiNote[]>(); // notes still held, by channel and pitch
    const vlq = () => { let v = 0, c; do { c = b[j++]; v = (v << 7) | (c & 0x7f); } while (c & 0x80 && j < end); return v; };
    while (j < end) {
      t += vlq();
      let st = b[j];
      if (st < 0x80) st = run; else j++;
      if (st === 0xff) {
        const type = b[j++], len = vlq();
        if (type === 0x51 && bpm === null) bpm = Math.round((60_000_000 / ((b[j] << 16) | (b[j + 1] << 8) | b[j + 2])) * 10) / 10;
        j += len;
      } else if (st === 0xf0 || st === 0xf7) { j += vlq(); }
      else {
        run = st;
        const hi = st & 0xf0;
        const id = ((st & 0x0f) << 7) | b[j];
        if (hi === 0x90 && b[j + 1] > 0) {
          const x: MidiNote = { at: (t / div) * 4, note: b[j], vel: b[j + 1] };
          notes.push(x); open.set(id, [...(open.get(id) ?? []), x]);
        } else if (hi === 0x80 || hi === 0x90) {
          const x = open.get(id)?.shift();
          if (x) x.len = (t / div) * 4 - x.at;
        }
        j += hi === 0xc0 || hi === 0xd0 ? 1 : 2;
      }
    }
    i = end;
  }
  return { notes: notes.sort((x, y) => x.at - y.at), bpm };
}

const GM_LANE: Record<number, Lane> = { 35: 'kick', 36: 'kick', 37: 'snare', 38: 'snare', 40: 'snare', 39: 'clap', 42: 'hat', 44: 'hat', 54: 'hat', 69: 'hat', 70: 'hat', 46: 'openhat' };
const NAME_LANE: [RegExp, Lane][] = [
  [/kick|\bbd\b|808/i, 'kick'], [/clap|snap/i, 'clap'], [/snare|rim/i, 'snare'], [/open/i, 'openhat'],
  [/hat|hh|shaker|shake|perc|tamb/i, 'hat'], [/squeak|bed/i, 'squeak'], [/vox|vocal|chop/i, 'vox'],
];
/** Which lane a file's notes belong on: the file name first ("Cobra Kick.mid"), then the GM drum map */
export function laneFor(fileName: string, note: number): Lane {
  for (const [re, lane] of NAME_LANE) if (re.test(fileName)) return lane;
  return GM_LANE[note] ?? (note === 62 ? 'vox' : note === 60 ? 'squeak' : 'kick');
}

/**
 * Build a pattern from one or more MIDI files (one per drum, or one with GM drum notes).
 * Notes on the 16th grid land on steps; notes on 16th-note triplets turn that beat of that
 * lane into triplets. The pattern is as long as the file needs (2, 4 or 8 bars); a file that only
 * plays the same bars again comes in as one pass of them. `bars` is the file's own length, and
 * anything past 8 bars is left out.
 */
export function fromMidi(files: { name: string; bytes: Uint8Array }[]): { pattern: Pattern; bpm: number | null; bars: number } {
  let bpm: number | null = null, last = 0;
  const parsed = files.map(f => ({ name: f.name, m: parseMidi(f.bytes) }));
  for (const { m } of parsed) { bpm ??= m.bpm; for (const n of m.notes) last = Math.max(last, n.at); }
  const bars = Math.max(1, Math.ceil((last + 0.01) / 16));
  let size = [2, 4, 8].find(b => b >= bars) ?? 8;
  const steps = size * 16, p = emptyPattern(size);
  const tripHits: { lane: Lane; beat: number; k: number; vel: number }[] = [];
  const straight: { lane: Lane; step: number; vel: number }[] = [];
  for (const f of parsed) {
    const m = f.m;
    for (const n of m.notes) {
      if (n.at >= steps - 0.15) continue;
      const lane = laneFor(f.name, n.note), beat = Math.floor((n.at + 0.15) / 4);
      const k = Math.round((n.at - beat * 4) / TRIP);
      const onTrip = k >= 1 && k <= 2 && Math.abs(n.at - (beat * 4 + k * TRIP)) < 0.15;
      if (onTrip) tripHits.push({ lane, beat, k, vel: n.vel });
      else straight.push({ lane, step: Math.round(n.at) % steps, vel: n.vel });
    }
  }
  for (const s of straight) p[s.lane][s.step] = Math.max(p[s.lane][s.step], s.vel);
  let out = p;
  for (const h of tripHits) {
    if (!tripOf(out, h.lane, h.beat)) out = toggleTrip(out, h.lane, h.beat);
    out = setTrip(out, h.lane, h.beat, h.k, Math.max(tripOf(out, h.lane, h.beat)![h.k], h.vel));
  }
  const repeats = (q: Pattern, half: number) => LANES.every(l =>
    q[l].slice(0, half).every((v, i) => v === q[l][half + i])
    && Array.from({ length: half / 4 }, (_, b) => b).every(b => JSON.stringify(tripOf(q, l, b) ?? null) === JSON.stringify(tripOf(q, l, b + half / 4) ?? null)));
  while (size > 2 && repeats(out, size * 8)) out = resizePattern(out, (size /= 2));
  return { pattern: out, bpm, bars };
}

// ── Time-stretch (tempo change without pitch change) ─────────────────────────

/**
 * WSOLA time-stretch: plays audio `speed` times faster (1.04 = 4% faster) at the same pitch.
 * Overlapping 40 ms windows are each nudged up to 8 ms to line up with the audio before them,
 * which keeps drums tight and tones clean at the small tempo changes loops usually need.
 */
export function stretch(ch: Float32Array[], speed: number, sampleRate: number): Float32Array[] {
  const len = ch[0].length;
  if (Math.abs(speed - 1) < 1e-4) return ch.map(c => c.slice());
  const N = 2 * Math.round(sampleRate * 0.02), H = N / 2, tol = Math.round(sampleRate * 0.008);
  const outLen = Math.floor(len / speed);
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const mono = new Float32Array(len);
  for (const c of ch) for (let i = 0; i < len; i++) mono[i] += c[i];
  const out = ch.map(() => new Float32Array(outLen + N)), norm = new Float32Array(outLen + N);
  let prev = 0;
  for (let k = 0; k * H < outLen; k++) {
    const nominal = Math.round(k * H * speed);
    let pos = Math.min(nominal, Math.max(0, len - 1));
    if (k > 0) {
      // Pick the window whose start best continues the previous window's tail
      const target = prev + H;
      let best = -Infinity;
      for (let d = -tol; d <= tol; d += 2) {
        const c = nominal + d;
        if (c < 0 || c + H >= len || target + H >= len) continue;
        let s = 0;
        for (let i = 0; i < H; i += 4) s += mono[c + i] * mono[target + i];
        if (s > best) { best = s; pos = c; }
      }
    }
    const o = k * H;
    for (let i = 0; i < N && pos + i < len; i++) {
      const w = win[i];
      for (let c = 0; c < ch.length; c++) out[c][o + i] += w * ch[c][pos + i];
      norm[o + i] += w;
    }
    prev = pos;
  }
  return out.map(c => { const r = c.subarray(0, outLen); for (let i = 0; i < outLen; i++) if (norm[i] > 1e-3) r[i] /= norm[i]; return r.slice(); });
}

// ── The site's sound library ─────────────────────────────────────────────────

export const LOOP_URL = '/sounds/jersey-club-loops';
export const MIDI_URL = '/sounds/jersey-club-midi';
/** root and minor are set on stems that carry notes, so they can follow the project key; drums have none */
export type LibLoop = { id: string; kit: string; name: string; url: string; bpm: number; bars: number; root?: number; minor?: boolean };
const HARBOR = ['808', 'accent', 'bell', 'crash', 'hi-hat', 'percussion', 'piano', 'reload', 'texture'];
/** Harbor Static is in F minor (4A). These stems play notes; the rest are drums and noise. */
const HARBOR_PITCHED = ['808', 'accent', 'bell', 'piano', 'texture'];
const title = (s: string) => s.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()).replace(/^Hi Hat$/, 'Hi-hat');
/** Loop stems: each is 4 bars at its tempo, so they line up from bar 1 */
export const LOOPS: LibLoop[] = HARBOR.map(s => ({ id: `harbor-static-${s}`, kit: 'Harbor Static', name: title(s), url: `${LOOP_URL}/jcr-harbor-static-140bpm-${s}.wav`, bpm: 140, bars: 4, ...(HARBOR_PITCHED.includes(s) ? { root: 5, minor: true } : {}) }));
export type LibPattern = { id: string; name: string; bpm: number; note: string; files: string[] };
/** Drum patterns as MIDI, one file per drum */
export const MIDI_PATTERNS: LibPattern[] = [
  { id: 'cobra', name: 'Cobra', bpm: 145, note: 'Triplet kicks on beats 3 and 7 and a triplet clap roll into the turnaround.', files: ['kick', 'clap', 'hat'].map(d => `${MIDI_URL}/jcr-cobra-145bpm-${d}.mid`) },
  { id: 'overpass', name: 'Overpass', bpm: 145, note: 'The classic Jersey kick with a snap and a shaker pickup.', files: ['kick', 'snap', 'shaker'].map(d => `${MIDI_URL}/jcr-overpass-145bpm-${d}.mid`) },
];

// ── Arrangement: tracks hold events (clips) painted on whole bars ────────────

/** A clip on a track, in bars. Drum and chop clips sit on whole bars; audio and instrument clips can
 *  start and end on any grid step (see SNAPS). `off` is how far into its source the clip begins, so a
 *  split or trimmed clip carries on from where it was cut instead of starting over. `grp` ties clips
 *  together: clips with the same number are selected, moved and deleted as one. */
export type Ev = {
  start: number; len: number; off?: number; grp?: number;
  /** Audio clips only. semis: this clip's own transpose, on top of the track's. fi / fo: fade-in and
   *  fade-out lengths in bars, with the shape of each. */
  semis?: number; fi?: number; fo?: number; fic?: FadeShape; foc?: FadeShape;
};
export const evAt = (evs: Ev[], bar: number) => evs.find(e => bar >= e.start && bar < e.start + e.len);
/** Every clip that plays some part of the stretch from a to b (in bars) */
export const evsIn = (evs: Ev[], a: number, b: number) => evs.filter(e => e.start < b && e.start + e.len > a);

// ── The grid, markers and groups ─────────────────────────────────────────────

/** Grid steps for audio and instrument clips, in bars. Each is a power of two, so sums of them stay exact. */
export const SNAPS: [number, string][] = [[1, 'Bar'], [1 / 2, '1/2 bar'], [1 / 4, 'Beat'], [1 / 8, '1/8'], [1 / 16, '1/16']];
export const snapTo = (x: number, q: number) => Math.round(x / q) * q;
export const floorTo = (x: number, q: number) => Math.floor(x / q + 1e-9) * q;
/** A position as a musician reads it: "bar 3", "bar 3.2" (its second beat), "bar 3.2.3" (the third 16th of that beat) */
export function posLabel(x: number): string {
  const s = Math.max(0, Math.round(x * 16)), beat = Math.floor((s % 16) / 4), six = s % 4;
  return `bar ${Math.floor(s / 16) + 1}${beat || six ? `.${beat + 1}` : ''}${six ? `.${six + 1}` : ''}`;
}
/** A length in the biggest unit that fits it exactly: bars, beats or 16ths */
export function lenLabel(len: number): string {
  const of = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (Number.isInteger(len)) return of(len, 'bar');
  if (Number.isInteger(len * 4)) return of(len * 4, 'beat');
  if (Number.isInteger(len * 16)) return of(len * 16, 'sixteenth');
  return `${+len.toFixed(3)} bars`;
}

/** A named place in the song, on the ruler */
export type Mark = { id: string; at: number; name: string };
/** Markers in song order, with anything unusable left out (a saved project can hold anything) */
export function tidyMarks(raw: unknown, bars = 128): Mark[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  return raw.flatMap((m, i): Mark[] => {
    const at = Number(m?.at);
    if (!Number.isFinite(at) || at < 0 || at >= bars) return [];
    let id = typeof m?.id === 'string' && m.id ? m.id : `m${i + 1}`;
    while (seen.has(id)) id += 'x';
    seen.add(id);
    return [{ id, at: snapTo(at, 1 / 16), name: typeof m?.name === 'string' ? m.name.slice(0, 40) : '' }];
  }).sort((a, b) => a.at - b.at).slice(0, 99);
}
/** Add a marker. Null when one already sits there, or the song has its 99. */
export function addMark(marks: Mark[], at: number, name = ''): { marks: Mark[]; id: string } | null {
  if (marks.length >= 99 || marks.some(m => m.at === at)) return null;
  let n = marks.length + 1; while (marks.some(m => m.id === `m${n}`)) n++;
  return { marks: [...marks, { id: `m${n}`, at, name }].sort((a, b) => a.at - b.at), id: `m${n}` };
}
/** What a marker shows: its name, or its number in the song */
export const markLabel = (marks: Mark[], m: Mark) => m.name || String([...marks].sort((a, b) => a.at - b.at).findIndex(x => x.id === m.id) + 1);
/** The next marker after `pos` (dir 1) or the last one before it (dir -1) */
export function nextMark(marks: Mark[], pos: number, dir: 1 | -1): Mark | null {
  const s = [...marks].sort((a, b) => a.at - b.at);
  return (dir > 0 ? s.find(m => m.at > pos + 1e-9) : s.reverse().find(m => m.at < pos - 1e-9)) ?? null;
}
/** A number no group on these tracks uses yet */
export const freeGroup = (rows: Ev[][]) => 1 + Math.max(0, ...rows.flat().map(e => e.grp ?? 0));
/** Drop settings left at their defaults, so untouched clips stay { start, len } */
const tidy = (e: Ev): Ev => {
  const n: Ev = { ...e };
  if (!n.off) delete n.off;
  if (!n.grp) delete n.grp;
  if (!n.semis) delete n.semis;
  if (!n.fi) { delete n.fi; delete n.fic; }
  if (!n.fo) { delete n.fo; delete n.foc; }
  return n;
};
/** Which bar of an n-bar repeating source (the drum pattern, the chop pattern) plays at song bar b */
export const phase = (b: number, ev: Ev, n: number) => ((((b - ev.start + (ev.off ?? 0)) % n) + n) % n);

// ── Fades ────────────────────────────────────────────────────────────────────

export type FadeShape = 'linear' | 'smooth' | 'fast' | 'slow';
export const FADE_SHAPES: [FadeShape, string][] = [['linear', 'Linear'], ['smooth', 'Smooth'], ['fast', 'Fast'], ['slow', 'Slow']];
/** Fade lengths on offer, in bars */
export const FADE_LENGTHS: [number, string][] = [[0, 'None'], [1 / 16, '1/16'], [1 / 8, '1/8'], [1 / 4, '1 beat'], [1 / 2, '2 beats'], [1, '1 bar'], [2, '2 bars'], [4, '4 bars']];

/** Gain 0..1 at x (0..1) through a fade. Fast moves most at the start of the fade, slow at its end;
 *  smooth eases both ends. A fade-out runs from 1 down to 0 with the same feel. */
export function fadeGain(shape: FadeShape = 'linear', x: number, out = false): number {
  const c = Math.min(1, Math.max(0, x));
  const rise = (u: number, s: FadeShape) => (s === 'smooth' ? 0.5 - 0.5 * Math.cos(Math.PI * u) : s === 'fast' ? Math.sin((Math.PI / 2) * u) : s === 'slow' ? u * u : u);
  // going down, "fast" is the mirror of a slow rise: it drops most at the start
  return out ? rise(1 - c, shape === 'fast' ? 'slow' : shape === 'slow' ? 'fast' : shape) : rise(c, shape);
}
/** A clip's fade lengths in bars, kept inside the clip so they never overlap */
export function fadesOf(ev: Ev) {
  const fi = Math.min(Math.max(0, ev.fi ?? 0), ev.len), fo = Math.min(Math.max(0, ev.fo ?? 0), ev.len - fi);
  return { fi, fo };
}
/** The clip's own gain at `pos` bars into it */
export function clipGain(ev: Ev, pos: number): number {
  const { fi, fo } = fadesOf(ev);
  if (fi > 0 && pos < fi) return fadeGain(ev.fic, pos / fi);
  if (fo > 0 && pos > ev.len - fo) return fadeGain(ev.foc, (pos - (ev.len - fo)) / fo, true);
  return 1;
}
/** Gain values for part of a fade (x from a to b), ready for an AudioParam value curve */
export function fadeCurve(shape: FadeShape | undefined, a: number, b: number, out: boolean, n = 48): Float32Array {
  return Float32Array.from({ length: n }, (_, i) => fadeGain(shape, a + ((b - a) * i) / (n - 1), out));
}

/** Cut bars [start, start+len) out of a track; what is left of a cut clip keeps its place in the audio */
export function erase(evs: Ev[], start: number, len: number): Ev[] {
  const s = start, e = start + len;
  return evs.flatMap(x => {
    const xs = x.start, xe = x.start + x.len, off = x.off ?? 0;
    if (len <= 0 || xe <= s || xs >= e) return [{ ...x }];
    // the piece before the cut keeps the fade-in, the piece after it keeps the fade-out
    return [...(xs < s ? [tidy({ ...x, len: s - xs, fo: 0 })] : []), ...(xe > e ? [tidy({ ...x, start: e, len: xe - e, off: off + (e - xs), fi: 0 })] : [])];
  });
}
/** Paint a clip onto a track: it replaces whatever it covers, like painting over */
export function paint(evs: Ev[], ev: Ev): Ev[] {
  const out = erase(evs, ev.start, ev.len);
  if (ev.len > 0) out.push(tidy({ ...ev }));
  return out.sort((a, b) => a.start - b.start);
}
/** Split the clip under `bar` into two at that point (no change if it is a clip's start, or empty).
 *  `bar` can be any point in the song, not only a bar line. */
export function split(evs: Ev[], bar: number): Ev[] {
  return evs.flatMap(x => (bar > x.start && bar < x.start + x.len
    ? [tidy({ ...x, len: bar - x.start, fo: 0 }), tidy({ ...x, start: bar, len: x.start + x.len - bar, off: (x.off ?? 0) + (bar - x.start), fi: 0 })]
    : [{ ...x }]));
}
/** Copy a clip to start right where it ends, painting over what is there */
export function duplicate(evs: Ev[], start: number, maxBars: number): { evs: Ev[]; at: number } | null {
  const x = evs.find(e => e.start === start);
  if (!x || x.start + x.len >= maxBars) return null;
  const at = x.start + x.len;
  // the copy stands alone: it does not join the group its original is in
  return { evs: paint(evs, { ...x, grp: undefined, start: at, len: Math.min(x.len, maxBars - at) }), at };
}

/** The drum hits for one bar of the pattern (bar 0 is its first), in 16ths from that bar's start */
export function barHits(p: Pattern, bar: number, opts: Parameters<typeof events>[1] = {}): Hit[] {
  const lo = (bar % patternBars(p)) * 16;
  return events(p, opts).filter(h => h.at >= lo - 1e-9 && h.at < lo + 16 - 1e-9).map(h => ({ ...h, at: h.at - lo }));
}

// ── Master: honest levels ────────────────────────────────────────────────────

/** A DynamicsCompressorNode turns itself up as it compresses ("makeup gain": the gain it gives a
 *  full-scale signal, inverted, to the power 0.6). This is that gain for a hard knee, so it can be undone. */
export const compMakeup = (thresholdDb: number, ratio: number) => 10 ** ((-0.6 * thresholdDb * (1 - 1 / ratio)) / 20);

/**
 * Soft clipper curve for a WaveShaper fed through a 1/range gain: straight up to `knee`, then it
 * bends and never passes `ceiling`. It catches the peaks a limiter lets through in its first
 * milliseconds, which would otherwise crackle as hard digital clipping.
 */
export function softClipCurve(range = 4, n = 8193, knee = 0.8, ceiling = 0.98): Float32Array {
  const c = new Float32Array(n), room = ceiling - knee;
  for (let i = 0; i < n; i++) {
    const x = ((i / (n - 1)) * 2 - 1) * range, a = Math.abs(x);
    c[i] = Math.sign(x) * (a <= knee ? a : knee + room * Math.tanh((a - knee) / room));
  }
  return c;
}

// ── Keys ─────────────────────────────────────────────────────────────────────

export const KEY_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** Smallest transpose (semitones, -5..+6) that moves a loop's root note to the project key */
export function keyShift(root: number, key: number) { const d = (((key - root) % 12) + 12) % 12; return d > 6 ? d - 12 : d; }

// ── ACIDized WAV loops ───────────────────────────────────────────────────────
// An "acid" chunk in a WAV stores a loop's beats, tempo and root note, so a DAW can fit it
// to the project tempo and key with no guessing. Layout (24 bytes, little-endian):
// u32 flags (1 one-shot, 2 root set, 4 stretch, 8 disk-based), u16 root MIDI note, u16, f32,
// u32 beats, u16 meter denominator, u16 meter numerator, f32 tempo.

export type AcidInfo = { oneShot: boolean; root: number | null; beats: number; tempo: number };

const fourcc = (b: Uint8Array, o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

/** Read a WAV file's acid chunk. With the file's length, the tempo comes from its beat count. */
export function readAcid(bytes: Uint8Array, durationSec?: number): AcidInfo | null {
  if (bytes.length < 12 || fourcc(bytes, 0) !== 'RIFF' || fourcc(bytes, 8) !== 'WAVE') return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let o = 12; o + 8 <= bytes.length;) {
    const size = dv.getUint32(o + 4, true);
    if (fourcc(bytes, o) === 'acid' && size >= 24 && o + 32 <= bytes.length) {
      const flags = dv.getUint32(o + 8, true), note = dv.getUint16(o + 12, true), beats = dv.getUint32(o + 20, true), stored = dv.getFloat32(o + 28, true);
      const fromLen = beats > 0 && durationSec ? (beats / durationSec) * 60 : 0;
      const tempo = Math.round((fromLen || stored || 0) * 100) / 100;
      return { oneShot: !!(flags & 1), root: flags & 2 ? note % 12 : null, beats, tempo };
    }
    o += 8 + size + (size & 1);
  }
  return null;
}

/** Add an acid chunk (before the data chunk) so other DAWs read the loop's tempo, beats and key */
export function withAcid(wav: Uint8Array, info: { tempo: number; beats: number; root?: number | null; oneShot?: boolean }): Uint8Array {
  const dv = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  let at = -1;
  for (let o = 12; o + 8 <= wav.length;) { if (fourcc(wav, o) === 'data') { at = o; break; } const s = dv.getUint32(o + 4, true); o += 8 + s + (s & 1); }
  if (at < 0) throw new Error('No data chunk');
  const c = new DataView(new ArrayBuffer(32));
  'acid'.split('').forEach((ch, i) => c.setUint8(i, ch.charCodeAt(0)));
  c.setUint32(4, 24, true);
  c.setUint32(8, (info.oneShot ? 1 : 0) | (info.root != null ? 2 : 0) | 4, true);
  c.setUint16(12, 60 + (info.root ?? 0), true); c.setUint16(14, 0x8000, true); c.setFloat32(16, 0, true);
  c.setUint32(20, Math.round(info.beats), true); c.setUint16(24, 4, true); c.setUint16(26, 4, true); c.setFloat32(28, info.tempo, true);
  const out = new Uint8Array(wav.length + 32);
  out.set(wav.subarray(0, at)); out.set(new Uint8Array(c.buffer), at); out.set(wav.subarray(at), at + 32);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}
