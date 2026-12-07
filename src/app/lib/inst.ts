// Instrument tracks: a pattern of notes (the piano roll) played by a built-in synth, or by one of
// your own sounds pitched across the keys. Nothing here is a recording: every built-in sound is
// made from oscillators as it plays. The note maths at the top is pure (tested in inst.test.ts);
// startVoice at the bottom is the Web Audio part, and works the same live and in an export.

/** Time is counted in ticks: 96 to a beat, 384 to a bar. That divides evenly into 32nds and triplets. */
export const BEAT_TICKS = 96, BAR_TICKS = 384;
/** t: where the note starts in the pattern, len: how long it is (both in ticks). n: MIDI note (60 is C4). v: velocity 0..1 */
export type Note = { t: number; len: number; n: number; v: number };
export type InstKind = 'sub808' | 'bass' | 'pluck' | 'keys' | 'pad' | 'lead' | 'organ' | 'sampler';
/** atk, rel: seconds. tone: 0 (dark) to 1 (bright). bars: the pattern's length; it repeats along the track's clips.
 *  A sampler plays the audio of track srcId, which sounds at its own pitch on note `root`. */
export type Inst = { kind: InstKind; atk: number; rel: number; tone: number; bars: number; notes: Note[]; srcId?: string | null; root?: number };

/** The piano roll's range: C1 to C7 */
export const NOTE_LO = 24, NOTE_HI = 96;
export const INST_BARS = [1, 2, 4, 8];
export const ATK: [number, number] = [0, 2], REL: [number, number] = [0.005, 4];
/** Grid sizes for drawing, recording and Quantize: ticks and what it is called */
export const SNAPS: [number, string][] = [[96, '1/4'], [48, '1/8'], [24, '1/16'], [12, '1/32'], [64, '1/4 triplet'], [32, '1/8 triplet'], [16, '1/16 triplet']];

type Shape = { name: string; /** what a new track with this sound is called */ short: string; about: string; atk: number; rel: number; tone: number; /** seconds to fall to the held level, and that level (0: it dies away like a plucked string) */ dec: number; sus: number; gain: number };
export const INSTS: Record<InstKind, Shape> = {
  sub808: { name: '808 sub bass', short: '808', about: 'A sine with a knock at the front. Tone adds grit so it cuts through on small speakers.', atk: 0, rel: 0.12, tone: 0.3, dec: 2.2, sus: 0, gain: 0.55 },
  bass: { name: 'Saw bass', short: 'Bass', about: 'Two saws a little out of tune over a sub. Tone opens the filter.', atk: 0.004, rel: 0.1, tone: 0.35, dec: 0.4, sus: 0.75, gain: 0.3 },
  pluck: { name: 'Pluck', short: 'Pluck', about: 'A short, bright hit that closes down fast. Good for club stabs and melodies.', atk: 0.002, rel: 0.15, tone: 0.55, dec: 0.28, sus: 0, gain: 0.34 },
  keys: { name: 'Electric keys', short: 'Keys', about: 'A soft bell-like piano. Tone makes the strike brighter.', atk: 0.002, rel: 0.3, tone: 0.4, dec: 1.4, sus: 0.12, gain: 0.34 },
  pad: { name: 'Pad', short: 'Pad', about: 'Three saws, slow in and slow out. Tone opens the filter.', atk: 0.25, rel: 0.7, tone: 0.4, dec: 0.5, sus: 0.9, gain: 0.2 },
  lead: { name: 'Lead', short: 'Lead', about: 'A square wave with a little vibrato once the note is held.', atk: 0.006, rel: 0.12, tone: 0.6, dec: 0.3, sus: 0.85, gain: 0.22 },
  organ: { name: 'Organ', short: 'Organ', about: 'Stacked sines, held at full level for as long as the note lasts.', atk: 0.004, rel: 0.08, tone: 0.5, dec: 0.2, sus: 1, gain: 0.26 },
  sampler: { name: 'Your sound on the keys', short: 'Sampler', about: 'One of your own sounds, pitched across the keyboard. Pick the note the sound is in.', atk: 0, rel: 0.08, tone: 1, dec: 0.2, sus: 1, gain: 0.9 },
};
export const INST_KINDS = Object.keys(INSTS) as InstKind[];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
export const instDefault = (kind: InstKind = 'sub808'): Inst => ({ kind, atk: INSTS[kind].atk, rel: INSTS[kind].rel, tone: INSTS[kind].tone, bars: 1, notes: [], ...(kind === 'sampler' ? { srcId: null, root: 60 } : {}) });
export const tidyNote = (x: Note, total: number): Note => ({ t: clamp(Math.round(x.t), 0, total - 1), len: clamp(Math.round(x.len), 1, total), n: clamp(Math.round(x.n), NOTE_LO, NOTE_HI), v: clamp(x.v, 0.05, 1) });
/** Any saved instrument, repaired: a known sound, settings in range, notes inside the pattern */
export function tidyInst(x: Partial<Inst> | null | undefined): Inst {
  const kind = x && INST_KINDS.includes(x.kind as InstKind) ? (x.kind as InstKind) : 'sub808', d = instDefault(kind);
  const bars = INST_BARS.includes(x?.bars as number) ? (x!.bars as number) : 1, total = bars * BAR_TICKS;
  return {
    ...d, atk: clamp(x?.atk ?? d.atk, ATK[0], ATK[1]), rel: clamp(x?.rel ?? d.rel, REL[0], REL[1]), tone: clamp(x?.tone ?? d.tone, 0, 1), bars,
    notes: (Array.isArray(x?.notes) ? x!.notes : []).filter(n => n && Number.isFinite(n.t) && n.t < total).map(n => tidyNote(n, total)).sort((a, b) => a.t - b.t || a.n - b.n),
    ...(kind === 'sampler' ? { srcId: typeof x?.srcId === 'string' ? x.srcId : null, root: clamp(Math.round(x?.root ?? 60), 0, 127) } : {}),
  };
}

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = (n: number) => `${NAMES[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 1}`;
export const isBlack = (n: number) => [1, 3, 6, 8, 10].includes(((n % 12) + 12) % 12);
export const midiHz = (n: number) => 440 * 2 ** ((n - 69) / 12);
/** True when note n belongs to the key (root 0..11; minor, major, or just the root when the mode is not known) */
export function inKey(n: number, root: number | null, minor: boolean | null | undefined) {
  if (root == null) return false;
  const d = (((n - root) % 12) + 12) % 12;
  return minor == null ? d === 0 : (minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11]).includes(d);
}
/** Where a time (ticks) lands on the grid */
export const snapTo = (t: number, snap: number) => Math.round(t / snap) * snap;
/** Move notes onto the grid. strength 1 puts them right on it, 0.5 half way there. A note pulled
 *  past the end of the pattern lands on its first beat, where the loop comes round. */
export function quantize(notes: Note[], snap: number, bars: number, strength = 1, only?: (i: number) => boolean): Note[] {
  const total = bars * BAR_TICKS;
  return notes.map((x, i) => {
    if (only && !only(i)) return x;
    const t = Math.round(x.t + (snapTo(x.t, snap) - x.t) * clamp(strength, 0, 1));
    return { ...x, t: ((t % total) + total) % total };
  });
}
/** True when every note already starts on the grid */
export const onGrid = (notes: Note[], snap: number) => notes.every(x => x.t % snap === 0);
/** The notes that start in one bar of the pattern, with their start counted from that bar */
export const barNotes = (inst: Inst, bar: number) => inst.notes.filter(x => Math.floor(x.t / BAR_TICKS) === bar).map(x => ({ ...x, t: x.t - bar * BAR_TICKS }));
/** Change the pattern's length. Longer: the notes there already are repeated to fill it. Shorter: what no longer fits is left out. */
export function resizeNotes(inst: Inst, bars: number): Note[] {
  const total = bars * BAR_TICKS, old = inst.bars * BAR_TICKS;
  if (bars <= inst.bars) return inst.notes.filter(x => x.t < total).map(x => ({ ...x, len: Math.min(x.len, total) }));
  return Array.from({ length: Math.ceil(bars / inst.bars) }, (_, k) => inst.notes.map(x => ({ ...x, t: x.t + k * old }))).flat().filter(x => x.t < total);
}
/** Notes from a MIDI file (times in 16ths) as a pattern: as many bars as they need, up to 8 */
export function notesFromMidi(notes: { at: number; note: number; vel: number; len?: number }[]): { notes: Note[]; bars: number } {
  const last = notes.reduce((m, x) => Math.max(m, x.at), 0), bars = INST_BARS.find(b => b * 16 > last) ?? 8, total = bars * BAR_TICKS;
  return { bars, notes: notes.filter(x => x.at * 24 < total).map(x => tidyNote({ t: x.at * 24, len: (x.len ?? 1) * 24, n: clamp(x.note, NOTE_LO, NOTE_HI), v: x.vel / 127 }, total)) };
}
/** The typing keyboard as a piano: A is C, W is C#, and so on up to P */
export const PIANO_KEYS = ['a', 'w', 's', 'e', 'd', 'f', 't', 'g', 'y', 'h', 'u', 'j', 'k', 'o', 'l', 'p'];

// ── Sound ────────────────────────────────────────────────────────────────────

let driveCurve: Float32Array | null = null;
const organWaves = new WeakMap<BaseAudioContext, PeriodicWave>();
/**
 * Start one note at time t. dur is how long the key is held (seconds); with dur null the note
 * holds until stop() is called. `sample` is the sampler's audio. Returns stop(at): let go at that time.
 */
export function startVoice(ctx: BaseAudioContext, dest: AudioNode, inst: Inst, n: number, vel: number, t: number, dur: number | null, sample?: AudioBuffer | null): { stop: (at: number) => void } {
  const sh = INSTS[inst.kind], hz = midiHz(n), tone = clamp(inst.tone, 0, 1), atk = Math.max(0.002, inst.atk), rel = Math.max(0.005, inst.rel);
  const peak = sh.gain * (0.25 + 0.75 * clamp(vel, 0, 1) ** 1.5);
  const amp = ctx.createGain(), lp = ctx.createBiquadFilter();
  lp.type = 'lowpass'; lp.Q.value = 0.7; amp.gain.value = 0;
  lp.connect(amp).connect(dest);
  const srcs: AudioScheduledSourceNode[] = [];
  const osc = (type: OscillatorType, f: number, cents = 0, level = 1, into: AudioNode = lp) => {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.value = f; o.detune.value = cents; g.gain.value = level;
    o.connect(g).connect(into); srcs.push(o); return o;
  };
  let natural = Infinity; // a sample ends by itself
  if (inst.kind === 'sampler') {
    if (!sample) return { stop: () => { } };
    const s = ctx.createBufferSource(); s.buffer = sample; s.playbackRate.value = 2 ** ((n - (inst.root ?? 60)) / 12);
    s.connect(lp); srcs.push(s); natural = sample.duration / s.playbackRate.value;
    lp.frequency.value = 400 + tone ** 2 * 19600;
  } else if (inst.kind === 'sub808') {
    // The knock: the pitch starts well above the note and drops onto it in a few hundredths of a second
    const shaper = ctx.createWaveShaper(), pre = ctx.createGain();
    if (!driveCurve) { driveCurve = new Float32Array(1025); for (let i = 0; i < 1025; i++) driveCurve[i] = Math.tanh(((i - 512) / 512) * 3) / Math.tanh(3); }
    shaper.curve = driveCurve; pre.gain.value = 0.3 + tone * 0.7; pre.connect(shaper).connect(lp);
    const o = osc('sine', hz, 0, 1, pre);
    o.frequency.setValueAtTime(hz * 2.6, t); o.frequency.exponentialRampToValueAtTime(hz, t + 0.05);
    lp.frequency.value = 180 + tone * 3200;
  } else if (inst.kind === 'bass') {
    osc('sawtooth', hz, -9, 0.5); osc('sawtooth', hz, 9, 0.5); osc('sine', hz / 2, 0, 0.7);
    lp.Q.value = 2.5; lp.frequency.value = 120 + tone ** 2 * 5000;
  } else if (inst.kind === 'pluck') {
    osc('sawtooth', hz, 0, 0.6); osc('square', hz, 5, 0.35);
    const top = 600 + tone * 9000; lp.Q.value = 3;
    lp.frequency.setValueAtTime(top, t); lp.frequency.setTargetAtTime(Math.max(200, top * 0.12), t + 0.005, 0.07);
  } else if (inst.kind === 'keys') {
    // A second sine bends the first one's pitch very fast: bright at the strike, mellow as it rings
    const car = osc('sine', hz), mod = ctx.createOscillator(), depth = ctx.createGain();
    mod.frequency.value = hz * 2; depth.gain.setValueAtTime(hz * (0.6 + tone * 4), t); depth.gain.setTargetAtTime(hz * 0.15, t, 0.12);
    mod.connect(depth).connect(car.frequency); srcs.push(mod);
    osc('sine', hz * 2, 0, 0.12);
    lp.frequency.value = 6000;
  } else if (inst.kind === 'pad') {
    osc('sawtooth', hz, -11, 0.4); osc('sawtooth', hz, 0, 0.4); osc('sawtooth', hz, 11, 0.4);
    lp.frequency.value = 300 + tone ** 2 * 7000;
  } else if (inst.kind === 'lead') {
    const o = osc('square', hz, 0, 0.7), vib = ctx.createOscillator(), amt = ctx.createGain();
    osc('sawtooth', hz, 7, 0.25);
    vib.frequency.value = 5.5; amt.gain.setValueAtTime(0, t); amt.gain.setTargetAtTime(9, t + 0.18, 0.15); // cents, once the note is held
    vib.connect(amt).connect(o.detune); srcs.push(vib);
    lp.frequency.value = 900 + tone ** 2 * 9000;
  } else {
    let w = organWaves.get(ctx);
    if (!w) { w = ctx.createPeriodicWave(new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0]), new Float32Array([0, 1, 0.65, 0.4, 0.22, 0, 0.12, 0, 0.08])); organWaves.set(ctx, w); }
    const o = ctx.createOscillator(); o.setPeriodicWave(w); o.frequency.value = hz; o.connect(lp); srcs.push(o);
    lp.frequency.value = 700 + tone ** 2 * 11000;
  }
  // Attack, then a fall to the held level; the release starts when the key is let go
  const g = amp.gain;
  g.setValueAtTime(0, t); g.linearRampToValueAtTime(peak, t + atk); g.setTargetAtTime(peak * sh.sus, t + atk, Math.max(0.01, sh.dec / 3));
  for (const s of srcs) s.start(t);
  let done = false;
  const stop = (at: number) => {
    if (done) return; done = true;
    const off = Math.max(at, t + atk); // never before the attack has finished, or a short note would be silent
    try { g.cancelScheduledValues(off); g.setTargetAtTime(0, off, rel / 4); } catch { /* the context has closed */ }
    for (const s of srcs) { try { s.stop(off + rel * 1.6 + 0.05); } catch { /* already stopped */ } }
  };
  if (dur != null) stop(t + Math.min(dur, natural));
  return { stop };
}
