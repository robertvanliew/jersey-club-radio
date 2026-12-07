// The Studio's parametric EQ: six standing bands and up to six more you add, each a bell, a shelf,
// a cut or a notch, with its own frequency, gain and width. Any band can be listened to on its own.
// A band can work on the whole stereo sound, on the middle only or on
// the sides only, and a bell can be dynamic: it only moves when its own frequencies get loud.
// This file is the maths: what each band is as Web Audio filters, and the exact curve those
// filters make, so the drawing on screen is what you hear.

export type EqType = 'bell' | 'lowshelf' | 'highshelf' | 'highpass' | 'lowpass' | 'notch';
/** Which part of the stereo picture a band works on: all of it, what is in the middle (the same in
 *  both speakers), or the sides (what differs between them) */
export type EqChan = 'st' | 'mid' | 'side';
/** A dynamic bell: once the band's own level passes thr (dB), it moves by up to range dB
 *  (below zero turns it down when it gets loud, above zero turns it up) */
export type EqDyn = { on: boolean; thr: number; range: number };
/** hz: centre or corner. gain: dB (bells and shelves). q: width of a bell or notch, resonance of a
 *  cut (0.71 is flat), slope of a shelf. steep: a cut falls at 24 dB an octave, not 12. */
export type EqBand = { on: boolean; type: EqType; hz: number; gain: number; q: number; steep?: boolean; ch?: EqChan; dyn?: EqDyn };
export type Eq = { on: boolean; bands: EqBand[] };

/** The bands every EQ has, and the most it can have once more are added */
export const EQ_BANDS = 6, EQ_MAX = 12;
export const EQ_HZ: [number, number] = [20, 20000], EQ_GAIN = 18, EQ_Q: [number, number] = [0.1, 40];
/** A shelf's slope: gentle (its rise spread over four octaves) to steep */
export const EQ_SLOPE: [number, number] = [0.35, 1.41];
/** Dynamic bands: threshold range, the most a band can move, and how many dB over the threshold it takes to get there */
export const DYN_THR: [number, number] = [-48, 0], DYN_RANGE = 18, DYN_KNEE = 12;
export const DYN0: EqDyn = { on: false, thr: -24, range: -6 };
export const EQ_CHANS: [EqChan, string][] = [['st', 'Stereo'], ['mid', 'Mid'], ['side', 'Side']];
export const EQ_TYPES: [EqType, string][] = [['bell', 'Bell'], ['lowshelf', 'Low shelf'], ['highshelf', 'High shelf'], ['highpass', 'High-pass (low cut)'], ['lowpass', 'Low-pass (high cut)'], ['notch', 'Notch']];
export const EQ_COLORS = ['#FF6EC7', '#FFB020', '#9BE15D', '#3EE6B0', '#5AA9FF', '#C77DFF', '#FF8A5C', '#F5E663', '#5CE0E6', '#8C9CFF', '#F58CD9', '#B8E08A'];
const FLAT_Q = Math.SQRT1_2;

export const isShelf = (t: EqType) => t === 'lowshelf' || t === 'highshelf';
export const isCut = (t: EqType) => t === 'highpass' || t === 'lowpass';
export const hasGain = (t: EqType) => t === 'bell' || isShelf(t);
/** Only a bell can be dynamic */
export const canDyn = (t: EqType) => t === 'bell';
/** What a band's third control is, and how far it goes */
export const qName = (t: EqType) => (isShelf(t) ? 'slope' : isCut(t) ? 'resonance' : 'width');
export const qRange = (t: EqType) => (isShelf(t) ? EQ_SLOPE : EQ_Q);
export const qDefault = (t: EqType) => (t === 'notch' ? 4 : isCut(t) ? FLAT_Q : 1);
const band = (type: EqType, hz: number, on = true, gain = 0, q = qDefault(type)): EqBand => ({ on, type, hz, gain, q });
/** A flat EQ: a low cut waiting to be switched on, a low shelf, three bells and a high shelf */
export const eqDefault = (): Eq => ({ on: false, bands: [band('highpass', 30, false), band('lowshelf', 100), band('bell', 250), band('bell', 1000), band('bell', 4000), band('highshelf', 10000)] });

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
export const tidyBand = (b: EqBand): EqBand => {
  const type = EQ_TYPES.some(([t]) => t === b.type) ? b.type : 'bell', [qLo, qHi] = qRange(type);
  const dyn = b.dyn && typeof b.dyn === 'object' && canDyn(type) ? { on: !!b.dyn.on, thr: clamp(b.dyn.thr, DYN_THR[0], DYN_THR[1]), range: clamp(b.dyn.range, -DYN_RANGE, DYN_RANGE) } : null;
  return {
    on: !!b.on, type, hz: clamp(b.hz, EQ_HZ[0], EQ_HZ[1]), gain: clamp(b.gain, -EQ_GAIN, EQ_GAIN), q: clamp(b.q, qLo, qHi),
    ...(b.steep ? { steep: true } : {}), ...(b.ch === 'mid' || b.ch === 'side' ? { ch: b.ch } : {}), ...(dyn ? { dyn } : {}),
  };
};

/** Any saved EQ as the six-band kind. The first Studio EQ had three knobs (low, mid, high); those carry over. */
export function eqOf(x: unknown): Eq {
  const d = eqDefault(), e = x as (Partial<Eq> & { low?: number; mid?: number; midHz?: number; high?: number }) | null | undefined;
  if (!e || typeof e !== 'object') return d;
  // the six standing bands, then any that were added (bells unless they say otherwise)
  if (Array.isArray(e.bands)) return { on: !!e.on, bands: [...d.bands.map((b, i) => (e.bands![i] ? tidyBand({ ...b, ...e.bands![i] }) : b)), ...e.bands.slice(EQ_BANDS, EQ_MAX).filter(b => b && typeof b === 'object').map(b => tidyBand({ ...band('bell', 1000), ...b }))] };
  d.on = !!e.on;
  d.bands[1] = tidyBand({ ...d.bands[1], hz: 110, gain: e.low ?? 0 });
  d.bands[3] = tidyBand({ ...d.bands[3], hz: e.midHz ?? 1000, gain: e.mid ?? 0, q: 0.9 });
  d.bands[5] = tidyBand({ ...d.bands[5], hz: 8000, gain: e.high ?? 0 });
  return d;
}
/** True when the EQ changes the sound at all */
export const eqActive = (eq: Eq | undefined | null) => !!eq?.on && eq.bands.some(b => b.on && (!hasGain(b.type) || Math.abs(b.gain) > 0.05 || (!!b.dyn?.on && canDyn(b.type) && Math.abs(b.dyn.range) > 0.05)));
/** True when a band works on the middle or the sides only, so the sound has to be split into the two */
export const eqUsesMs = (eq: Eq | undefined | null) => !!eq?.on && eq.bands.some(b => b.on && (b.ch === 'mid' || b.ch === 'side'));
/** The bands that are dynamic right now, by number */
export const dynBands = (eq: Eq | undefined | null) => (eq?.on ? eq.bands.flatMap((b, i) => (b.on && b.dyn?.on && canDyn(b.type) ? [i] : [])) : []);
/** How many bands the audio graph makes room for: six, or twelve once a seventh is added */
export const eqSlots = (eq: Eq | undefined | null) => ((eq?.bands.length ?? 0) > EQ_BANDS ? EQ_MAX : EQ_BANDS);
/** What decides how an EQ is wired. Everything else is a knob that can turn while the song plays. */
export const eqWiring = (eq: Eq | undefined | null) => [eqUsesMs(eq), dynBands(eq).map(i => [i, eq!.bands[i].ch ?? 'st']), eqSlots(eq)];
/** A new bell at that frequency and gain, after the bands already there. Null when the EQ is full. */
export function addBand(eq: Eq, hz: number, gain = 0): Eq | null {
  if (eq.bands.length >= EQ_MAX) return null;
  return { on: true, bands: [...eq.bands, tidyBand({ on: true, type: 'bell', hz, gain, q: 1 })] };
}
/** Take an added band away. The six standing bands stay: those are switched off instead. */
export const removeBand = (eq: Eq, i: number): Eq | null => (i < EQ_BANDS || i >= eq.bands.length ? null : { ...eq, bands: eq.bands.filter((_, k) => k !== i) });

// ── As Web Audio filters ─────────────────────────────────────────────────────

/** One BiquadFilterNode's settings. For low-pass and high-pass, Web Audio reads Q in decibels. */
export type Stage = { type: 'peaking' | 'lowshelf' | 'highshelf' | 'highpass' | 'lowpass' | 'notch' | 'bandpass'; hz: number; gain: number; q: number };
const THROUGH: Stage = { type: 'peaking', hz: 1000, gain: 0, q: 1 }; // a bell with no gain passes audio untouched
const qDb = (q: number) => 20 * Math.log10(q);
/** Each band is two filters in a row. A steep cut uses both, and so does a shelf (two half-height
 *  shelves, moved apart for a gentler slope); a band that is off (or the whole EQ off) is two
 *  filters that do nothing. So the wiring never changes. `only` gives the filters for the middle
 *  or the sides alone: a band set to the other one does nothing there. */
export const STAGES_PER_BAND = 2;
/** How far apart, in octaves, a shelf's two halves sit */
export const shelfSpread = (q: number) => clamp(2 * Math.log2(EQ_SLOPE[1] / q), 0, 4);
/** What you hear while listening to one band: just the part of the sound it works on. For a bell or
 *  a notch that is the band itself; for a shelf, everything on its side of the corner; for a cut,
 *  what the cut takes away. */
export const listenStage = (b: EqBand): Stage => (b.type === 'bell' || b.type === 'notch' ? { type: 'bandpass', hz: b.hz, gain: 0, q: Math.max(0.5, b.q) }
  : { type: b.type === 'lowshelf' || b.type === 'highpass' ? 'lowpass' : 'highpass', hz: b.hz, gain: 0, q: qDb(FLAT_Q) });
/** `slots`: how many bands to give filters for (the graph's own count). `listen`: the number of a
 *  band to hear on its own, whether or not it or the EQ is switched on. */
export function eqStages(eq: Eq | null | undefined, only?: 'mid' | 'side', opts: { slots?: number; listen?: number | null } = {}): Stage[] {
  const out: Stage[] = [], slots = opts.slots ?? eqSlots(eq), heard = opts.listen != null ? eq?.bands[opts.listen] : undefined;
  for (let i = 0; i < slots; i++) {
    if (heard) { out.push(i === opts.listen ? listenStage(heard) : THROUGH, THROUGH); continue; }
    const b = eq?.on ? eq.bands[i] : undefined;
    if (!b?.on || (only && (b.ch === 'mid' || b.ch === 'side') && b.ch !== only)) { out.push(THROUGH, THROUGH); continue; }
    if (b.type === 'bell') out.push({ type: 'peaking', hz: b.hz, gain: b.gain, q: b.q }, THROUGH);
    else if (b.type === 'notch') out.push({ type: 'notch', hz: b.hz, gain: 0, q: b.q }, THROUGH);
    else if (!isCut(b.type)) { const k = 2 ** (shelfSpread(b.q) / 2); out.push({ type: b.type, hz: b.hz / k, gain: b.gain / 2, q: 1 }, { type: b.type, hz: b.hz * k, gain: b.gain / 2, q: 1 }); }
    // steep: a fourth-order Butterworth pair, with your resonance on the second filter
    else if (b.steep) out.push({ type: b.type, hz: b.hz, gain: 0, q: qDb(0.5412) }, { type: b.type, hz: b.hz, gain: 0, q: qDb(1.3066 * (b.q / FLAT_Q)) });
    else out.push({ type: b.type, hz: b.hz, gain: 0, q: qDb(b.q) }, THROUGH);
  }
  return out;
}

/** A filter's gain in dB at frequency f, by the formulas the Web Audio spec gives for BiquadFilterNode */
export function stageDb(s: Stage, f: number, sr = 48000): number {
  const w0 = (2 * Math.PI * clamp(s.hz, 1, sr / 2 - 1)) / sr, cos = Math.cos(w0), sin = Math.sin(w0), A = 10 ** (s.gain / 40);
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  if (s.type === 'peaking') {
    const al = sin / (2 * s.q);
    b0 = 1 + al * A; b1 = -2 * cos; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cos; a2 = 1 - al / A;
  } else if (s.type === 'notch') {
    const al = sin / (2 * s.q);
    b0 = 1; b1 = -2 * cos; b2 = 1; a0 = 1 + al; a1 = -2 * cos; a2 = 1 - al;
  } else if (s.type === 'bandpass') {
    const al = sin / (2 * s.q);
    b0 = al; b1 = 0; b2 = -al; a0 = 1 + al; a1 = -2 * cos; a2 = 1 - al;
  } else if (s.type === 'lowpass' || s.type === 'highpass') {
    const al = sin / (2 * 10 ** (s.q / 20)), k = s.type === 'lowpass' ? 1 - cos : 1 + cos;
    b0 = k / 2; b1 = s.type === 'lowpass' ? k : -k; b2 = k / 2; a0 = 1 + al; a1 = -2 * cos; a2 = 1 - al;
  } else {
    const al = (sin / 2) * Math.SQRT2, r = 2 * Math.sqrt(A) * al, lo = s.type === 'lowshelf' ? 1 : -1;
    b0 = A * ((A + 1) - lo * (A - 1) * cos + r); b1 = lo * 2 * A * ((A - 1) - lo * (A + 1) * cos); b2 = A * ((A + 1) - lo * (A - 1) * cos - r);
    a0 = (A + 1) + lo * (A - 1) * cos + r; a1 = -lo * 2 * ((A - 1) + lo * (A + 1) * cos); a2 = (A + 1) + lo * (A - 1) * cos - r;
  }
  const w = (2 * Math.PI * f) / sr, c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
  const num = (b0 + b1 * c1 + b2 * c2) ** 2 + (b1 * s1 + b2 * s2) ** 2, den = (a0 + a1 * c1 + a2 * c2) ** 2 + (a1 * s1 + a2 * s2) ** 2;
  return 10 * Math.log10(Math.max(1e-12, num / den));
}
/** The whole EQ's gain in dB at each frequency: for the middle of the stereo picture, or with
 *  `only` set to 'side', for its sides. (They differ only when a band is set to one of them.) */
export function eqCurve(eq: Eq, freqs: number[], sr = 48000, only: 'mid' | 'side' = 'mid'): number[] {
  const stages = eqStages(eq, only).filter(s => s !== THROUGH);
  return freqs.map(f => stages.reduce((sum, s) => sum + stageDb(s, f, sr), 0));
}

// ── Dynamic bands ────────────────────────────────────────────────────────────
// A dynamic bell is the sound plus (or minus) some of a band-pass copy of itself: with all of the
// copy taken away the band is gone, with as much again added it is 6 dB up. How much is set by the
// band's own level, followed with a rectifier and a smoothing filter, so nothing is delayed.

/** 0 to 1: how far a dynamic band has moved when its own level (a sine's peak, in dB) is levelDb */
export const dynAmount = (d: EqDyn, levelDb: number) => clamp((levelDb - d.thr) / DYN_KNEE, 0, 1);
/** How much of the band-pass copy is added when the band has moved all the way */
export const dynFull = (d: EqDyn) => 10 ** (d.range / 20) - 1;
/** The dB a dynamic band has moved by at that level */
export const dynMoveDb = (d: EqDyn, levelDb: number) => 20 * Math.log10(1 + dynAmount(d, levelDb) * dynFull(d));
/** The band-pass filter's Q, set so the band moved all the way is the same shape as a bell of that width */
export const dynQ = (b: EqBand) => b.q * 10 ** ((b.dyn?.range ?? 0) / 40);
/** Gain into the level curve: the smoothed, rectified band comes out as 1 when it is DYN_KNEE over the threshold */
export const dynDrive = (d: EqDyn) => (Math.PI / 2) * 10 ** (-(d.thr + DYN_KNEE) / 20);
/** How fast the level is followed: slower for low bands, so the follower does not ride each wave */
export const dynSmoothHz = (hz: number) => clamp(hz / 4, 8, 40);
/** The level curve (a WaveShaper's): 0 up to the threshold, rising to 1 over the next DYN_KNEE dB */
export function dynShape(n = 2049): Float32Array {
  const c = new Float32Array(n), mid = (n - 1) / 2;
  for (let i = 0; i < n; i++) { const x = Math.abs(i - mid) / mid; c[i] = x > 0 ? clamp(1 + (20 * Math.log10(x)) / DYN_KNEE, 0, 1) : 0; }
  return c;
}
/** What the dynamic bands add, in dB at each frequency, when they have moved by `amount` (1: all the way) */
export function dynCurve(eq: Eq, freqs: number[], amount = 1, sr = 48000, only: 'mid' | 'side' = 'mid'): number[] {
  const bands = dynBands(eq).map(i => eq.bands[i]), groups = [bands.filter(b => !b.ch || b.ch === 'st'), bands.filter(b => b.ch === only)].filter(g => g.length);
  return freqs.map(f => {
    const w = (2 * Math.PI * f) / sr, c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
    let db = 0;
    for (const g of groups) {
      let re = 1, im = 0;
      for (const b of g) {
        const w0 = (2 * Math.PI * clamp(b.hz, 1, sr / 2 - 1)) / sr, al = Math.sin(w0) / (2 * dynQ(b)), k = amount * dynFull(b.dyn!);
        // band-pass: (al - al z^-2) / ((1 + al) - 2 cos(w0) z^-1 + (1 - al) z^-2)
        const nr = al * (1 - c2), ni = al * s2, dr = (1 + al) - 2 * Math.cos(w0) * c1 + (1 - al) * c2, di = 2 * Math.cos(w0) * s1 - (1 - al) * s2, dd = dr * dr + di * di;
        re += (k * (nr * dr + ni * di)) / dd; im += (k * (ni * dr - nr * di)) / dd;
      }
      db += 10 * Math.log10(Math.max(1e-12, re * re + im * im));
    }
    return db;
  });
}
/** What is let through while a band is listened to, in dB at each frequency */
export const listenCurve = (b: EqBand, freqs: number[], sr = 48000) => freqs.map(f => stageDb(listenStage(b), f, sr));
/** One band's own curve, as if the EQ were on and it were the only band */
export const bandCurve = (b: EqBand, freqs: number[], sr = 48000) => eqCurve({ on: true, bands: [{ ...b, on: true }] }, freqs, sr);
/** n frequencies spread evenly by pitch from 20 Hz to 20 kHz, the way an EQ display is drawn */
export const logFreqs = (n: number) => Array.from({ length: n }, (_, i) => EQ_HZ[0] * (EQ_HZ[1] / EQ_HZ[0]) ** (i / (n - 1)));

// ── Starting points ──────────────────────────────────────────────────────────

const preset = (changes: Record<number, Partial<EqBand>>): Eq => {
  const d = eqDefault();
  // a band given a new shape starts from that shape's usual width
  return { on: true, bands: d.bands.map((b, i) => { const c = changes[i]; return c ? tidyBand({ ...b, on: true, ...(c.type && c.q == null ? { q: qDefault(c.type) } : {}), ...c }) : b; }) };
};
export const EQ_PRESETS: { name: string; eq: Eq }[] = [
  { name: 'Clean up the lows', eq: preset({ 0: { hz: 90, steep: true } }) },
  { name: 'Vocal: clear and bright', eq: preset({ 0: { hz: 100 }, 2: { hz: 280, gain: -3, q: 1.2 }, 4: { hz: 3200, gain: 3, q: 1 }, 5: { hz: 11000, gain: 3 } }) },
  { name: '808: more weight', eq: preset({ 1: { hz: 70, gain: 4 }, 2: { hz: 240, gain: -3, q: 1.1 }, 4: { hz: 2500, gain: 2, q: 0.9 } }) },
  { name: 'Kick: punch', eq: preset({ 0: { hz: 30 }, 2: { type: 'bell', hz: 65, gain: 4, q: 1.3 }, 3: { hz: 380, gain: -4, q: 1.4 }, 4: { hz: 4000, gain: 3, q: 1 } }) },
  { name: 'Make room for a vocal', eq: preset({ 3: { hz: 2500, gain: -3.5, q: 0.8 } }) },
  { name: 'Air on top', eq: preset({ 5: { hz: 12000, gain: 4 } }) },
  { name: 'Telephone', eq: preset({ 0: { hz: 400, steep: true }, 3: { hz: 1500, gain: 4, q: 0.8 }, 5: { type: 'lowpass', hz: 3200, steep: true } }) },
];
