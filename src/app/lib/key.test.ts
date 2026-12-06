import { describe, it, expect } from 'vitest';
import { detectKey, analyzeKey, camelot, keyLabel, keyShiftFull, keyFromName } from './key';

const SR = 22050;
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
/** Notes with a few harmonics, like a soft synth pad, for `sec` seconds */
function chord(midis: number[], sec = 3, sr = SR) {
  const d = new Float32Array(Math.round(sec * sr));
  for (const m of midis) for (let h = 1; h <= 4; h++) {
    const f = hz(m) * h, a = 0.2 / h;
    for (let i = 0; i < d.length; i++) d[i] += a * Math.sin((2 * Math.PI * f * i) / sr);
  }
  return d;
}
const concat = (...parts: Float32Array[]) => { const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
/** Deterministic white noise */
function noise(sec: number, sr = SR) { let s = 7; const d = new Float32Array(Math.round(sec * sr)); for (let i = 0; i < d.length; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; d[i] = (s / 0x7fffffff) * 2 - 1; } return d; }

describe('key detection', () => {
  it('finds C major in a C major chord', () => {
    const k = detectKey(chord([60, 64, 67]), SR);
    expect(k).toMatchObject({ root: 0, minor: false });
  });
  it('finds A minor in an A minor chord', () => {
    const k = detectKey(chord([57, 60, 64]), SR);
    expect(k).toMatchObject({ root: 9, minor: true });
  });
  it('finds the key of a progression at a 44.1 kHz rate (I IV V I in G major)', () => {
    const sr = 44100, g = (m: number[]) => chord(m, 1, sr);
    const k = detectKey(concat(g([55, 59, 62]), g([60, 64, 67]), g([62, 66, 69]), g([55, 59, 62])), sr);
    expect(k).toMatchObject({ root: 7, minor: false });
  });
  it('leaves a noise burst without a key', () => {
    expect(detectKey(noise(3), SR)).toBeNull();
    expect(analyzeKey(noise(3), SR).flatness).toBeGreaterThan(0.18);
  });
  it('leaves drum one-shots without a key', () => {
    // A kick: a pitched sine sweep with a fast decay
    const kick = new Float32Array(Math.round(0.5 * SR)); let ph = 0;
    for (let i = 0; i < kick.length; i++) { const t = i / SR; ph += (2 * Math.PI * (50 + 120 * Math.exp(-t * 30))) / SR; kick[i] = Math.sin(ph) * Math.exp(-t * 8); }
    expect(detectKey(kick, SR)).toBeNull();
    // A squeak: one short pitched blip
    expect(detectKey(chord([84], 0.3), SR)).toBeNull();
    // A clap or hat: a noise burst
    expect(detectKey(noise(0.2), SR)).toBeNull();
  });
  it('leaves a single held note without a key (no tonal centre to judge)', () => {
    expect(detectKey(chord([69], 3), SR)).toBeNull();
  });
  it('finishes a 30 second loop quickly', () => {
    const d = concat(...Array.from({ length: 10 }, () => chord([57, 60, 64], 3)));
    const t0 = performance.now(); detectKey(d, SR);
    expect(performance.now() - t0).toBeLessThan(1500);
  });
});

describe('keys and Camelot codes', () => {
  it('names keys on the Camelot wheel', () => {
    expect(camelot(0, false)).toBe('8B'); expect(camelot(9, true)).toBe('8A');
    expect(camelot(7, false)).toBe('9B'); expect(camelot(4, true)).toBe('9A');
    expect(camelot(5, false)).toBe('7B'); expect(camelot(11, false)).toBe('1B'); expect(camelot(8, true)).toBe('1A');
    expect(keyLabel({ root: 9, minor: true })).toBe('A minor (8A)');
    expect(keyLabel({ root: 9, minor: null })).toBe('A');
  });
  it('transposes by the full key, so relative major and minor do not shift', () => {
    expect(keyShiftFull({ root: 9, minor: true }, { root: 0, minor: false })).toBe(0);
    expect(keyShiftFull({ root: 0, minor: false }, { root: 9, minor: true })).toBe(0);
    expect(keyShiftFull({ root: 9, minor: true }, { root: 7, minor: true })).toBe(-2);
    expect(keyShiftFull({ root: 0, minor: true }, { root: 0, minor: false })).toBe(-3);
    // Mode unknown on either side: roots only, as before
    expect(keyShiftFull({ root: 9, minor: null }, { root: 0, minor: false })).toBe(3);
  });
  it('reads keys from file names', () => {
    expect(keyFromName('Vocal Gmin 140')).toEqual({ root: 7, minor: true });
    expect(keyFromName('Pad F#maj')).toEqual({ root: 6, minor: false });
    expect(keyFromName('Keys Bbm_140')).toEqual({ root: 10, minor: true });
    expect(keyFromName('Cobra Drum Loop')).toBeNull();
  });
});
