import { describe, it, expect } from 'vitest';
import { BAR_TICKS, INSTS, INST_KINDS, NOTE_HI, NOTE_LO, SNAPS, barNotes, inKey, instDefault, isBlack, midiHz, noteName, notesFromMidi, onGrid, quantize, resizeNotes, snapTo, tidyInst, type Inst, type Note } from './inst';

const note = (t: number, n = 60, len = 24, v = 0.8): Note => ({ t, len, n, v });
const inst = (notes: Note[], bars = 1): Inst => ({ ...instDefault('lead'), bars, notes });

describe('instrument tracks', () => {
  it('names notes the usual way', () => {
    expect(noteName(60)).toBe('C4'); expect(noteName(69)).toBe('A4'); expect(noteName(24)).toBe('C1'); expect(noteName(61)).toBe('C#4');
    expect(midiHz(69)).toBeCloseTo(440, 6); expect(midiHz(57)).toBeCloseTo(220, 6);
    expect(isBlack(61)).toBe(true); expect(isBlack(60)).toBe(false);
  });
  it('knows which notes are in the project key', () => {
    const fMinor = [5, 7, 8, 10, 0, 1, 3]; // F G Ab Bb C Db Eb
    for (let n = 48; n < 60; n++) expect(inKey(n, 5, true), noteName(n)).toBe(fMinor.includes(n % 12));
    expect(inKey(64, 0, false)).toBe(true); expect(inKey(63, 0, false)).toBe(false);
    expect(inKey(60, 0, null)).toBe(true); expect(inKey(62, 0, null)).toBe(false); // only the root when the mode is unknown
    expect(inKey(60, null, null)).toBe(false);
  });
  it('every grid size divides the bar', () => {
    for (const [ticks] of SNAPS) expect(BAR_TICKS % ticks).toBe(0);
    expect(snapTo(35, 24)).toBe(24); expect(snapTo(37, 24)).toBe(48); expect(snapTo(15, 32)).toBe(0); expect(snapTo(17, 32)).toBe(32);
  });
  it('quantize puts notes on the grid, part of the way with less strength', () => {
    const loose = [note(5), note(30), note(100), note(BAR_TICKS - 4)];
    const tight = quantize(loose, 24, 1);
    expect(tight.map(x => x.t)).toEqual([0, 24, 96, 0]); // the last one was nearest the loop's first beat
    expect(onGrid(tight, 24)).toBe(true); expect(onGrid(loose, 24)).toBe(false);
    expect(tight.map(x => [x.n, x.len, x.v])).toEqual(loose.map(x => [x.n, x.len, x.v])); // only the start moves
    expect(quantize([note(10)], 24, 1, 0.5)[0].t).toBe(5);
    expect(quantize([note(10)], 24, 1, 0)[0].t).toBe(10);
    expect(quantize(loose, 24, 1, 1, i => i === 1).map(x => x.t)).toEqual([5, 24, 100, BAR_TICKS - 4]); // just the chosen notes
    expect(quantize([note(20)], 64, 1)[0].t).toBe(0); expect(quantize([note(40)], 64, 1)[0].t).toBe(64); // triplets
    expect(quantize([note(2 * BAR_TICKS - 3)], 96, 2)[0].t).toBe(0);
  });
  it('plays each bar of the pattern in turn', () => {
    const two = inst([note(0, 60), note(200, 62), note(BAR_TICKS + 48, 64)], 2);
    expect(barNotes(two, 0).map(x => [x.t, x.n])).toEqual([[0, 60], [200, 62]]);
    expect(barNotes(two, 1).map(x => [x.t, x.n])).toEqual([[48, 64]]);
    expect(barNotes(two, 2)).toEqual([]);
  });
  it('a longer pattern repeats what was there, a shorter one keeps what fits', () => {
    const one = inst([note(0, 60), note(96, 62)], 1);
    expect(resizeNotes(one, 2).map(x => [x.t, x.n])).toEqual([[0, 60], [96, 62], [BAR_TICKS, 60], [BAR_TICKS + 96, 62]]);
    const four = inst([note(0), note(BAR_TICKS + 10), note(3 * BAR_TICKS)], 4);
    expect(resizeNotes(four, 2).map(x => x.t)).toEqual([0, BAR_TICKS + 10]);
    expect(resizeNotes(four, 4)).toEqual(four.notes);
  });
  it('repairs a saved instrument', () => {
    const t = tidyInst({ kind: 'nope' as never, atk: -1, rel: 99, tone: 4, bars: 3, notes: [note(9999), { t: 10.4, len: 0, n: 200, v: 3 }] });
    expect(t.kind).toBe('sub808'); expect(t.atk).toBe(0); expect(t.rel).toBe(4); expect(t.tone).toBe(1); expect(t.bars).toBe(1);
    expect(t.notes).toEqual([{ t: 10, len: 1, n: NOTE_HI, v: 1 }]);
    expect(tidyInst(null)).toEqual(instDefault('sub808'));
    expect(tidyInst({ kind: 'sampler', srcId: 'a1' }).srcId).toBe('a1');
    expect(tidyInst({ kind: 'sampler' }).root).toBe(60);
    expect(tidyInst({ kind: 'pad' })).not.toHaveProperty('srcId');
    for (const k of INST_KINDS) { expect(instDefault(k).atk).toBe(INSTS[k].atk); expect(INSTS[k].name.length).toBeGreaterThan(2); }
  });
  it('reads a MIDI file\u2019s notes into a pattern long enough to hold them', () => {
    const r = notesFromMidi([{ at: 0, note: 60, vel: 100, len: 4 }, { at: 6, note: 10, vel: 127 }, { at: 20, note: 64, vel: 64, len: 2 }]);
    expect(r.bars).toBe(2);
    expect(r.notes).toEqual([{ t: 0, len: 96, n: 60, v: 100 / 127 }, { t: 144, len: 24, n: NOTE_LO, v: 1 }, { t: 480, len: 48, n: 64, v: 64 / 127 }]);
    expect(notesFromMidi([{ at: 3, note: 60, vel: 90 }]).bars).toBe(1);
    expect(notesFromMidi([{ at: 500, note: 60, vel: 90 }, { at: 1, note: 60, vel: 90 }]).notes).toHaveLength(1); // past 8 bars is left out
  });
});
