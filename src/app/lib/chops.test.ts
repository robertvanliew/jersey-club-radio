import { describe, it, expect } from 'vitest';
import { onsets, evenMarks, chopHits, starterChops, emptyChops, sliceOf, stepAt, CHOP_STEPS, type ChopKit } from './chops';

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
});
