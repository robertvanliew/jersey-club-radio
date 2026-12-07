import { describe, it, expect } from 'vitest';
import { onsets, evenMarks, chopHits, starterChops, emptyChops, sliceOf, stepAt, padEnv, quantizeSteps, CHOP_STEPS, type ChopKit } from './chops';

describe('vocal chops', () => {
  it('finds where each sound starts', () => {
    const sr = 22050, d = new Float32Array(sr * 2);
    const hits = [0.1, 0.55, 0.9, 1.4];
    for (const h of hits) for (let i = 0; i < sr * 0.12; i++) d[Math.floor(h * sr) + i] = Math.sin(i * 0.3) * Math.exp(-i / (sr * 0.05));
    const found = onsets(d, sr, 0, 2, 16);
    expect(found[0]).toBe(0);
    for (const h of hits) expect(found.some(t => Math.abs(t - h) < 0.03)).toBe(true);
    expect(found.length).toBeLessThanOrEqual(1 + hits.length + 1);
  });
  it('keeps to the pad count and the window', () => {
    const sr = 22050, d = new Float32Array(sr * 4);
    for (let k = 0; k < 30; k++) for (let i = 0; i < 400; i++) d[Math.floor((0.1 + k * 0.12) * sr) + i] = 0.8 * Math.exp(-i / 100);
    const found = onsets(d, sr, 1, 3, 8);
    expect(found.length).toBe(8);
    expect(found.every(t => t >= 1 && t < 3)).toBe(true);
  });
  it('slices evenly by note length at the sample tempo', () => {
    expect(evenMarks(0, 2, 120, '1/4')).toEqual([0, 0.5, 1, 1.5]);
    expect(evenMarks(1, 2, 120, '1/8')).toEqual([1, 1.25, 1.5, 1.75]);
    expect(evenMarks(0, 100, 120, '1/16').length).toBe(16);
  });
  it('turns a step pattern into hits with stutters', () => {
    const s = emptyChops(); s[0] = { pad: 2, rat: 1 }; s[4] = { pad: 1, rat: 3 }; s[17] = { pad: 0, rat: 1 };
    expect(chopHits(s, 0)).toEqual([{ at: 0, pad: 2, len: null }, { at: 4, pad: 1, len: 1 / 3 }, { at: 4 + 1 / 3, pad: 1, len: 1 / 3 }, { at: 4 + 2 / 3, pad: 1, len: 1 / 3 }]);
    expect(chopHits(s, 1, 75)).toEqual([{ at: 1.5, pad: 0, len: null }]);
  });
  it('builds a starter pattern for any pad count', () => {
    const s = starterChops(3);
    expect(s.length).toBe(CHOP_STEPS);
    expect(s.filter(Boolean).every(x => x!.pad < 3)).toBe(true);
    expect(s.some(x => x?.rat === 3)).toBe(true);
  });
  it('runs each slice to the next mark', () => {
    const kit: ChopKit = { srcId: 'a', name: 'x', marks: [0, 0.4, 1], end: 1.6, pads: [], mono: true };
    expect(sliceOf(kit, 0)).toEqual({ start: 0, end: 0.4 }); expect(sliceOf(kit, 2)).toEqual({ start: 1, end: 1.6 });
  });
  it('quantizes a live pad hit to the nearest step', () => {
    expect(stepAt(0)).toBe(0); expect(stepAt(0.26)).toBe(4); expect(stepAt(1.99)).toBe(0); expect(stepAt(3.5)).toBe(24);
  });
  it('records a live pad hit onto a coarser grid when asked', () => {
    // 0.2 bars in is step 3.2: the nearest 16th is 3, the nearest 8th is 4, the nearest quarter is 4
    expect(stepAt(0.2)).toBe(3); expect(stepAt(0.2, 2)).toBe(4); expect(stepAt(0.2, 4)).toBe(4);
    expect(stepAt(1.97, 4)).toBe(0); // the last quarter of the pattern rounds round to the start
  });
  it('quantizes a chop pattern: off-grid steps move, on-grid ones stay, a clash is dropped', () => {
    const s = emptyChops(); s[0] = { pad: 0, rat: 1 }; s[3] = { pad: 1, rat: 2 }; s[5] = { pad: 2, rat: 1 }; s[9] = { pad: 3, rat: 1 }; s[31] = { pad: 4, rat: 1 };
    const q = quantizeSteps(s, 4);
    expect(q.steps[0]).toEqual({ pad: 0, rat: 1 }); // stays; step 31 rounds round to it and is dropped
    expect(q.steps[4]).toEqual({ pad: 1, rat: 2 }); // step 3 got there first, so step 5 is dropped
    expect(q.steps[8]).toEqual({ pad: 3, rat: 1 });
    expect(q.steps.filter(Boolean)).toHaveLength(3);
    expect(q.moved).toBe(2); expect(q.lost).toBe(2);
    expect(quantizeSteps(s, 1)).toEqual({ steps: s, moved: 0, lost: 0 });
  });
  it('shapes a pad with its attack and release', () => {
    // No attack or release: the old 3 ms in and 8 ms out, inside the slice
    const plain = padEnv({ gain: 0.8 }, 0.5, 0.5);
    expect(plain.top).toBeCloseTo(0.8); expect(plain.up).toBeCloseTo(0.003); expect(plain.down).toBeCloseTo(0.492); expect(plain.end).toBeCloseTo(0.5);
    // A whole slice fades out over its last `rel` seconds and never runs past its end
    const whole = padEnv({ gain: 1, atk: 0.1, rel: 0.2 }, 0.5, 0.5);
    expect(whole.up).toBeCloseTo(0.1); expect(whole.down).toBeCloseTo(0.3); expect(whole.end).toBeCloseTo(0.5); expect(whole.top).toBe(1);
    // A stutter repeat rings on after it is let go
    const rep = padEnv({ gain: 1, rel: 0.2 }, 1, 0.1);
    expect(rep.down).toBeCloseTo(0.092); expect(rep.end).toBeCloseTo(0.292);
    // ...but only as far as the slice has sound
    expect(padEnv({ gain: 1, rel: 0.5 }, 0.2, 0.1).end).toBeCloseTo(0.2);
    // Let go before the attack is over: it only gets part of the way up
    const short = padEnv({ gain: 1, atk: 0.4 }, 0.2, 0.2);
    expect(short.top).toBeCloseTo(0.192 / 0.4); expect(short.up).toBeCloseTo(0.192);
  });
});
