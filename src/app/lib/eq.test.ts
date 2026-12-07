import { describe, it, expect } from 'vitest';
import { eqDefault, eqOf, eqStages, eqCurve, eqActive, eqUsesMs, eqWiring, dynBands, dynCurve, dynAmount, dynMoveDb, dynDrive, dynShape, tidyBand, stageDb, logFreqs, EQ_PRESETS, EQ_BANDS, EQ_MAX, STAGES_PER_BAND, DYN_KNEE, addBand, removeBand, eqSlots, listenStage, listenCurve, type Eq } from './eq';

const on = (changes: Record<number, object>): Eq => { const d = eqDefault(); return { on: true, bands: d.bands.map((b, i) => ({ ...b, ...(changes[i] ?? {}) })) }; };
const at = (eq: Eq, hz: number) => eqCurve(eq, [hz])[0];

describe('parametric EQ', () => {
  it('starts flat, and stays flat while it is off', () => {
    const fr = logFreqs(64);
    expect(eqCurve(eqDefault(), fr).every(d => d === 0)).toBe(true);
    expect(eqCurve({ ...on({ 3: { gain: 12 } }), on: false }, fr).every(d => d === 0)).toBe(true);
    expect(eqCurve(on({}), fr).every(d => Math.abs(d) < 1e-9)).toBe(true); // on, nothing turned
    expect(eqActive(eqDefault())).toBe(false);
    expect(eqActive(on({}))).toBe(false);
    expect(eqActive(on({ 3: { gain: 3 } }))).toBe(true);
    expect(eqActive(on({ 0: { on: true } }))).toBe(true);
  });
  it('always wires the same number of filters, so nothing has to be rewired', () => {
    expect(eqStages(null)).toHaveLength(EQ_BANDS * STAGES_PER_BAND);
    expect(eqStages(on({ 0: { on: true, steep: true }, 5: { type: 'lowpass', steep: true } }))).toHaveLength(EQ_BANDS * STAGES_PER_BAND);
    expect(eqStages(eqDefault()).every(s => s.type === 'peaking' && s.gain === 0)).toBe(true);
  });
  it('a bell lifts its own frequency by its gain and leaves far ones alone', () => {
    const eq = on({ 3: { hz: 1000, gain: 9, q: 2 } });
    expect(at(eq, 1000)).toBeCloseTo(9, 2);
    expect(Math.abs(at(eq, 60))).toBeLessThan(0.1);
    expect(Math.abs(at(eq, 15000))).toBeLessThan(0.3);
    // a wider bell reaches further
    expect(at(on({ 3: { hz: 1000, gain: 9, q: 0.5 } }), 2000)).toBeGreaterThan(at(eq, 2000) + 2);
    expect(at(on({ 3: { hz: 1000, gain: -9, q: 2 } }), 1000)).toBeCloseTo(-9, 2);
  });
  it('shelves reach their gain past the corner and are half way at it', () => {
    const lo = on({ 1: { hz: 100, gain: 6 } }), hi = on({ 5: { hz: 8000, gain: -6 } });
    expect(at(lo, 20)).toBeGreaterThan(5.5);
    expect(at(lo, 100)).toBeCloseTo(3, 1);
    expect(Math.abs(at(lo, 5000))).toBeLessThan(0.1);
    expect(at(hi, 19000)).toBeLessThan(-5);
    expect(Math.abs(at(hi, 8000) + 3)).toBeLessThan(0.2);
    expect(Math.abs(at(hi, 100))).toBeLessThan(0.1);
  });
  it('a shelf has a slope: gentle spreads the rise out, steep packs it in', () => {
    const shelf = (q: number) => on({ 1: { hz: 200, gain: 12, q } }), rise = (q: number) => at(shelf(q), 100) - at(shelf(q), 400);
    expect(rise(1.41)).toBeGreaterThan(rise(1) + 0.5);
    expect(rise(1)).toBeGreaterThan(rise(0.35) + 2);
    for (const q of [0.35, 1, 1.41]) {
      expect(at(shelf(q), 200)).toBeCloseTo(6, 1); // always half way at the corner
      expect(at(shelf(q), 20) - 0.01).toBeLessThan(12); // and never more than its gain
      expect(at(shelf(q), 20000)).toBeGreaterThan(-0.01);
    }
    expect(at(shelf(0.35), 20)).toBeGreaterThan(9); // the gentlest is still most of the way up by the bottom
  });
  it('a band on the middle or the sides only leaves the other one alone', () => {
    const eq = on({ 2: { hz: 300, gain: -6, ch: 'mid' }, 4: { hz: 5000, gain: 5, ch: 'side' }, 3: { hz: 1000, gain: 2 } });
    expect(eqUsesMs(eq)).toBe(true);
    expect(eqUsesMs(on({ 3: { gain: 4 } }))).toBe(false);
    expect(eqUsesMs({ ...eq, on: false })).toBe(false);
    const mid = (hz: number) => eqCurve(eq, [hz], 48000, 'mid')[0], side = (hz: number) => eqCurve(eq, [hz], 48000, 'side')[0];
    expect(mid(300)).toBeLessThan(-5); expect(Math.abs(side(300))).toBeLessThan(0.6);
    expect(side(5000)).toBeGreaterThan(4.5); expect(Math.abs(mid(5000))).toBeLessThan(0.6);
    expect(mid(1000)).toBeGreaterThan(1.2); expect(side(1000)).toBeGreaterThan(1.2); // the stereo band is in both
    expect(eqStages(eq, 'mid')).toHaveLength(EQ_BANDS * STAGES_PER_BAND);
    expect(tidyBand({ on: true, type: 'bell', hz: 500, gain: 0, q: 1, ch: 'st' })).not.toHaveProperty('ch');
  });
  it('a dynamic band moves by its range once its level is over the threshold, and not before', () => {
    const d = { on: true, thr: -24, range: -9 };
    expect(dynAmount(d, -40)).toBe(0);
    expect(dynMoveDb(d, -30)).toBeCloseTo(0, 9);
    expect(dynMoveDb(d, -24 + DYN_KNEE)).toBeCloseTo(-9, 6);
    expect(dynMoveDb(d, 0)).toBeCloseTo(-9, 6); // never past its range
    expect(dynMoveDb(d, -18)).toBeLessThan(-2); expect(dynMoveDb(d, -18)).toBeGreaterThan(-9);
    expect(dynMoveDb({ ...d, range: 6 }, 0)).toBeCloseTo(6, 6);
    // the level curve: nothing up to the threshold, all the way DYN_KNEE dB later
    const c = dynShape(), mid = (c.length - 1) / 2, drive = dynDrive(d), env = (peakDb: number) => (2 / Math.PI) * 10 ** (peakDb / 20), look = (x: number) => c[Math.round(mid + Math.min(1, x) * mid)];
    expect(c[mid]).toBe(0);
    expect(look(env(-24) * drive)).toBeLessThan(0.01);
    expect(look(env(-24 + DYN_KNEE) * drive)).toBeCloseTo(1, 2);
    expect(look(env(-18) * drive)).toBeCloseTo(0.5, 1);
    expect(c[0]).toBe(1); expect(c[c.length - 1]).toBe(1);
  });
  it('a dynamic band, moved all the way, is a bell of its range at its frequency', () => {
    const eq = on({ 3: { hz: 1000, gain: 2, q: 2, dyn: { on: true, thr: -30, range: -8 } } });
    expect(dynBands(eq)).toEqual([3]);
    expect(dynCurve(eq, [1000])[0]).toBeCloseTo(-8, 3);
    expect(dynCurve(eq, [1000], 0)[0]).toBeCloseTo(0, 9);
    expect(Math.abs(dynCurve(eq, [60])[0])).toBeLessThan(0.2);
    expect(Math.abs(dynCurve(eq, [15000])[0])).toBeLessThan(0.3);
    // the same shape as a plain bell of that gain and width
    const bell = on({ 3: { hz: 1000, gain: -8, q: 2 } });
    for (const f of [500, 800, 1000, 1300, 2500]) expect(dynCurve(eq, [f])[0]).toBeCloseTo(at(bell, f), 1);
    expect(eqActive(on({ 3: { dyn: { on: true, thr: -30, range: -8 } } }))).toBe(true);
    // only a bell can be dynamic, and switching it on or off (or to the sides) is a rewire
    expect(tidyBand({ on: true, type: 'lowshelf', hz: 100, gain: 3, q: 1, dyn: { on: true, thr: -20, range: -6 } })).not.toHaveProperty('dyn');
    expect(tidyBand({ on: true, type: 'bell', hz: 100, gain: 3, q: 1, dyn: { on: true, thr: -99, range: 40 } }).dyn).toEqual({ on: true, thr: -48, range: 18 });
    expect(JSON.stringify(eqWiring(eq))).not.toBe(JSON.stringify(eqWiring(on({ 3: { hz: 1000, gain: 2, q: 2 } }))));
    expect(JSON.stringify(eqWiring(eq))).toBe(JSON.stringify(eqWiring(on({ 3: { hz: 3000, gain: -4, q: 1, dyn: { on: true, thr: -10, range: 3 } } }))));
    // a mid-only dynamic band is not in the sides' curve
    const m = on({ 3: { hz: 1000, q: 2, ch: 'mid', dyn: { on: true, thr: -30, range: -8 } } });
    expect(dynCurve(m, [1000], 1, 48000, 'mid')[0]).toBeCloseTo(-8, 3);
    expect(dynCurve(m, [1000], 1, 48000, 'side')[0]).toBe(0);
  });
  it('a low cut is 3 dB down at its corner, 12 dB an octave below it, 24 when steep', () => {
    const cut = on({ 0: { on: true, hz: 200 } }), steep = on({ 0: { on: true, hz: 200, steep: true } });
    expect(at(cut, 200)).toBeCloseTo(-3.01, 1);
    expect(at(cut, 50) - at(cut, 25)).toBeCloseTo(12, 0);
    expect(at(steep, 200)).toBeCloseTo(-3.01, 1);
    expect(at(steep, 50) - at(steep, 25)).toBeCloseTo(24, 0);
    expect(Math.abs(at(cut, 5000))).toBeLessThan(0.1);
    // resonance: a bump at the corner
    expect(at(on({ 0: { on: true, hz: 200, q: 2 } }), 200)).toBeCloseTo(6.02, 1);
    const top = on({ 5: { type: 'lowpass', hz: 4000, q: Math.SQRT1_2 } });
    expect(at(top, 4000)).toBeCloseTo(-3.01, 1);
    expect(at(top, 16000)).toBeLessThan(-20);
  });
  it('a notch removes its frequency', () => {
    const eq = on({ 3: { type: 'notch', hz: 1000, q: 4 } });
    expect(at(eq, 1000)).toBeLessThan(-60);
    expect(Math.abs(at(eq, 250))).toBeLessThan(0.5);
  });
  it('bands add up', () => {
    const a = on({ 2: { hz: 300, gain: 4 } }), b = on({ 4: { hz: 3000, gain: -5 } }), both = on({ 2: { hz: 300, gain: 4 }, 4: { hz: 3000, gain: -5 } });
    for (const f of [100, 300, 1000, 3000, 9000]) expect(at(both, f)).toBeCloseTo(at(a, f) + at(b, f), 6);
    expect(stageDb({ type: 'peaking', hz: 500, gain: 0, q: 1 }, 500)).toBeCloseTo(0, 9);
  });
  it('carries over the first three-knob EQ, and repairs anything out of range', () => {
    const old = eqOf({ on: true, low: 4, mid: -3, midHz: 800, high: 2 });
    expect(old.on).toBe(true);
    expect(old.bands).toHaveLength(EQ_BANDS);
    expect([old.bands[1].type, old.bands[1].hz, old.bands[1].gain]).toEqual(['lowshelf', 110, 4]);
    expect([old.bands[3].hz, old.bands[3].gain]).toEqual([800, -3]);
    expect([old.bands[5].hz, old.bands[5].gain]).toEqual([8000, 2]);
    expect(at(old, 800)).toBeCloseTo(-3 + at({ ...old, bands: old.bands.map((b, i) => (i === 3 ? { ...b, gain: 0 } : b)) }, 800), 1);
    expect(eqOf(undefined)).toEqual(eqDefault());
    const odd = eqOf({ on: true, bands: [{ on: true, type: 'bell', hz: 5, gain: 99, q: 0 }] });
    expect([odd.bands[0].hz, odd.bands[0].gain, odd.bands[0].q]).toEqual([20, 18, 0.1]);
    expect(odd.bands).toHaveLength(EQ_BANDS);
  });
  it('every preset is a real change inside the limits', () => {
    for (const p of EQ_PRESETS) {
      expect(eqActive(p.eq), p.name).toBe(true);
      expect(p.eq.bands, p.name).toHaveLength(EQ_BANDS);
      expect(eqOf(p.eq), p.name).toEqual(p.eq);
    }
  });
});

describe('bands of your own', () => {
  it('adds bells past the six standing bands, up to twelve, and only those can be removed', () => {
    let eq = eqDefault();
    expect(eqSlots(eq)).toBe(EQ_BANDS);
    eq = addBand(eq, 600, -4)!;
    expect(eq.on).toBe(true);
    expect(eq.bands).toHaveLength(7);
    expect([eq.bands[6].type, eq.bands[6].hz, eq.bands[6].gain, eq.bands[6].on]).toEqual(['bell', 600, -4, true]);
    expect(eqSlots(eq)).toBe(EQ_MAX);
    expect(at(eq, 600)).toBeCloseTo(-4, 1);
    while (eq.bands.length < EQ_MAX) eq = addBand(eq, 1000)!;
    expect(addBand(eq, 1000)).toBeNull();
    expect(removeBand(eq, 2)).toBeNull();
    expect(removeBand(eq, 6)!.bands).toHaveLength(EQ_MAX - 1);
    expect(removeBand(eq, 6)!.bands[6].hz).toBe(1000);
  });
  it('a saved EQ keeps its extra bands, and the filter chain has a stage pair for every slot', () => {
    const eq = addBand(addBand(eqDefault(), 300, 3)!, 5000, -6)!;
    const back = eqOf(JSON.parse(JSON.stringify(eq)));
    expect(back.bands).toHaveLength(8);
    expect(back).toEqual(eq);
    expect(eqStages(eq, undefined, { slots: eqSlots(eq) })).toHaveLength(EQ_MAX * STAGES_PER_BAND);
    expect(eqStages(eqDefault())).toHaveLength(EQ_BANDS * STAGES_PER_BAND);
    // adding the first extra band is a change of wiring (more filters); turning one is not
    expect(eqWiring(eq)).not.toEqual(eqWiring(eqDefault()));
    expect(eqWiring({ ...eq, bands: eq.bands.map((b, i) => (i === 6 ? { ...b, gain: 9 } : b)) })).toEqual(eqWiring(eq));
  });
  it('a low boost and a mid cut stay two separate moves', () => {
    const eq = on({ 1: { gain: 6 }, 3: { gain: -6, q: 1.4 } });
    expect(at(eq, 40)).toBeGreaterThan(5);
    expect(at(eq, 1000)).toBeLessThan(-5);
    expect(Math.abs(at(eq, 9000))).toBeLessThan(0.5);
    // the mid cut leaves the low boost alone
    expect(at(eq, 40)).toBeCloseTo(at(on({ 1: { gain: 6 } }), 40), 0);
  });
});

describe('listening to one band', () => {
  it('lets through only the part of the sound that band works on', () => {
    const bell = listenStage({ on: true, type: 'bell', hz: 1000, gain: -6, q: 2 });
    expect(bell.type).toBe('bandpass');
    const c = listenCurve({ on: true, type: 'bell', hz: 1000, gain: -6, q: 2 }, [100, 1000, 10000]);
    expect(Math.abs(c[1])).toBeLessThan(0.5);
    expect(c[0]).toBeLessThan(-12);
    expect(c[2]).toBeLessThan(-12);
    expect(listenStage({ on: true, type: 'lowshelf', hz: 120, gain: 4, q: 0.7 }).type).toBe('lowpass');
    expect(listenStage({ on: true, type: 'highpass', hz: 40, gain: 0, q: 0.7 }).type).toBe('lowpass');
    expect(listenStage({ on: true, type: 'highshelf', hz: 8000, gain: 4, q: 0.7 }).type).toBe('highpass');
  });
  it('replaces the whole EQ while it is on, whatever the bands are set to', () => {
    const eq = on({ 1: { gain: 12 }, 3: { gain: -9 } });
    const live = eqStages(eq, undefined, { listen: 3 }).filter(s => !(s.type === 'peaking' && s.gain === 0));
    expect(live).toHaveLength(1);
    expect(live[0].type).toBe('bandpass');
    expect(live[0].hz).toBe(1000);
    // a band that is switched off can still be listened to; a band that is not there changes nothing
    expect(eqStages({ ...eq, on: false }, undefined, { listen: 3 }).some(s => s.type === 'bandpass')).toBe(true);
    expect(eqStages(eq, undefined, { listen: 9 })).toEqual(eqStages(eq));
  });
});

