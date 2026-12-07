import { describe, expect, it } from 'vitest';
import { autoAt, autoCurve, autoGain, autoBipolar, autoText, autoParam, setPt, movePt, removePts, hasAuto, tidyAuto } from './auto';

const line = [{ at: 2, v: 0.2 }, { at: 6, v: 1 }];

describe('automation lines', () => {
  it('holds flat before the first point and after the last, and runs straight between', () => {
    expect(autoAt(line, 0)).toBe(0.2);
    expect(autoAt(line, 2)).toBe(0.2);
    expect(autoAt(line, 4)).toBeCloseTo(0.6);
    expect(autoAt(line, 6)).toBe(1);
    expect(autoAt(line, 50)).toBe(1);
    expect(autoAt([], 1)).toBeNaN();
  });
  it('reads an unsorted line in order', () => {
    expect(autoAt([line[1], line[0]], 4)).toBeCloseTo(0.6);
  });
  it('samples a value curve evenly from one bar to the next', () => {
    const c = autoCurve(line, 2, 6, 5);
    expect(c).toBeInstanceOf(Float32Array);
    expect(Array.from(c).map(v => +v.toFixed(2))).toEqual([0.2, 0.4, 0.6, 0.8, 1]);
  });
  it('maps volume so the middle is 0 dB, the top about +5 dB and the bottom silence', () => {
    expect(autoGain(0.75)).toBe(1);
    expect(20 * Math.log10(autoGain(1))).toBeCloseTo(5, 0);
    expect(autoGain(0)).toBe(0);
    expect(autoText('vol', 0.75)).toBe('+0.0 dB');
    expect(autoText('vol', 0)).toBe('-inf dB');
  });
  it('maps pan and filter to the knobs\' own -1..1 range', () => {
    expect(autoBipolar(0.5)).toBe(0);
    expect(autoBipolar(0)).toBe(-1);
    expect(autoBipolar(1)).toBe(1);
    expect(autoText('pan', 0.5)).toBe('centre');
    expect(autoText('pan', 0.3)).toBe('40% left');
    expect(autoText('filter', 0.5)).toBe('open');
    expect(autoText('filter', 0.2)).toBe('low-pass 60%');
    expect(autoText('filter', 0.8)).toBe('high-pass 60%');
  });
  it('reads a send line out as a percentage', () => {
    expect(autoText('verb', 0.5)).toBe('50%');
    expect(autoText('delay', 1.4)).toBe('100%');
    expect(autoParam('delay').neutral).toBe(0);
  });
});

describe('editing a line', () => {
  it('adds a point in order, replaces one at the same place, and clamps the value', () => {
    const a = setPt(line, 4, 0.5);
    expect(a.map(p => p.at)).toEqual([2, 4, 6]);
    const b = setPt(a, 4, 1.7);
    expect(b.length).toBe(3);
    expect(b[1].v).toBe(1);
    expect(setPt(line, 2, -1)[0].v).toBe(0);
  });
  it('moves a point to a new place and value', () => {
    const m = movePt(line, 0, 7, 0.1);
    expect(m.map(p => p.at)).toEqual([6, 7]);
    expect(m[1].v).toBe(0.1);
  });
  it('removes the points inside a range, whichever way it is given', () => {
    const three = setPt(line, 4, 0.5);
    expect(removePts(three, 3, 5).map(p => p.at)).toEqual([2, 6]);
    expect(removePts(three, 5, 3).map(p => p.at)).toEqual([2, 6]);
    expect(removePts(three, 4, 4).map(p => p.at)).toEqual([2, 6]);
    expect(removePts(three, 0, 10)).toEqual([]);
  });
  it('knows when a track has any automation', () => {
    expect(hasAuto(undefined)).toBe(false);
    expect(hasAuto({ vol: [] })).toBe(false);
    expect(hasAuto({ pan: [{ at: 0, v: 1 }] })).toBe(true);
  });
});

describe('tidyAuto', () => {
  it('keeps good points, drops bad ones, dedupes and sorts', () => {
    const t = tidyAuto({ vol: [{ at: 6, v: 2 }, { at: 'x', v: 1 }, { at: -1, v: 1 }, { at: 200, v: 1 }, { at: 6, v: 0.1 }, { at: 1, v: 0.5 }], pan: 'nope', extra: [{ at: 0, v: 0 }] });
    expect(t).toEqual({ vol: [{ at: 1, v: 0.5 }, { at: 6, v: 1 }] });
  });
  it('returns nothing for empty or broken input', () => {
    expect(tidyAuto(null)).toBeUndefined();
    expect(tidyAuto('vol')).toBeUndefined();
    expect(tidyAuto({ vol: [], filter: [{ at: NaN, v: 1 }] })).toBeUndefined();
  });
});
