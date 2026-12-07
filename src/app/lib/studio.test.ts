import { describe, it, expect } from 'vitest';
import { PRESETS as KICK_PRESETS } from './jerseyDrums';
import { readFileSync } from 'node:fs';
import { notesFromMidi } from './inst';
import { SNAPS, snapTo, floorTo, posLabel, lenLabel, evsIn, tidyMarks, addMark, markLabel, nextMark, freeGroup, split as cut, erase as rub, paint as lay, duplicate as dupe, type Ev as Clip } from './studio';
import { fromGrid, events, emptyPattern, toMidi, detectBpm, velGain, velCutoff, MIDI_NOTES, STEPS, PRESETS, toggleTrip, setTrip, tripOf, fromMidi, parseMidi, laneFor, stretch, MIDI_PATTERNS, LOOPS, paint, erase, evAt, split, duplicate, barHits, keyShift, readAcid, withAcid, PATTERN_BARS, patternBars, resizePattern, phase, FADE_SHAPES, FADE_LENGTHS, fadeGain, fadesOf, clipGain, fadeCurve, compMakeup, softClipCurve } from './studio';

describe('fromGrid', () => {
  it('keeps every hit and gives downbeats the most weight', () => {
    const p = fromGrid(KICK_PRESETS[0].grid);
    const kicks = p.kick.map((v, i) => (v ? i : -1)).filter(i => i >= 0);
    expect(kicks).toEqual([0, 4, 8, 11, 14, 16, 20, 24, 27, 30]);
    expect(p.kick[0]).toBeGreaterThan(p.kick[11]);
    expect(p.hat.every(v => v === 0 || v < p.clap[4])).toBe(true);
  });
  it('builds a preset for every kick-page preset', () => expect(PRESETS.map(p => p.id)).toEqual(KICK_PRESETS.map(p => p.id)));
});

describe('events', () => {
  const p = emptyPattern();
  p.hat = Array.from({ length: STEPS }, (_, i) => (i < 4 ? 100 : 0));

  it('plays straight at swing 50 and pushes only offbeat 16ths when swung', () => {
    expect(events(p).map(e => e.at)).toEqual([0, 1, 2, 3]);
    expect(events(p, { swing: 66 }).map(e => +e.at.toFixed(2))).toEqual([0, 1.32, 2, 3.32]);
  });
  it('keeps velocities in 1..127 and is repeatable for a seed when humanized', () => {
    const a = events(p, { humanize: 1, seed: 7 }), b = events(p, { humanize: 1, seed: 7 });
    expect(a).toEqual(b);
    for (const e of a) { expect(e.vel).toBeGreaterThanOrEqual(1); expect(e.vel).toBeLessThanOrEqual(127); expect(Math.abs(e.jitter)).toBeLessThanOrEqual(0.006); }
  });
  it('replaces the last beat with a rising six-kick roll', () => {
    const k = emptyPattern(); k.kick[30] = 100; k.kick[0] = 100;
    const roll = events(k, { roll: true }).filter(e => e.at >= 28);
    expect(roll).toHaveLength(6);
    expect(roll.map(e => e.vel)).toEqual([...roll.map(e => e.vel)].sort((a, b) => a - b));
  });
});

describe('velocity response', () => {
  it('is a curve: half velocity is well under half level, and softer is darker', () => {
    expect(velGain(127)).toBeCloseTo(1);
    expect(velGain(64)).toBeLessThan(0.4);
    expect(velCutoff(40)).toBeLessThan(velCutoff(120));
  });
});

describe('toMidi', () => {
  it('writes each hit with its own velocity on channel 10', () => {
    const p = emptyPattern(); p.kick[0] = 127; p.kick[4] = 45;
    const bytes = Array.from(toMidi(p, 140, { loops: 1 }));
    const noteOns = [];
    for (let i = 0; i < bytes.length - 2; i++) if (bytes[i] === 0x99 && bytes[i + 1] === MIDI_NOTES.kick) noteOns.push(bytes[i + 2]);
    expect(noteOns).toEqual([127, 45]);
  });
});

describe('detectBpm', () => {
  const sr = 22050;
  /** A drum-like loop: a decaying noise burst on every beat, accented on the bar */
  const clickTrack = (bpm: number, secs = 12) => {
    const d = new Float32Array(sr * secs), beat = (60 / bpm) * sr;
    for (let b = 0; b * beat < d.length; b++) {
      const start = Math.round(b * beat), amp = b % 4 === 0 ? 1 : 0.6;
      for (let i = 0; i < 1500 && start + i < d.length; i++) d[start + i] += amp * (Math.random() * 2 - 1) * Math.exp(-i / 250);
    }
    return d;
  };
  it.each([140, 128, 135, 150])('finds %i BPM', bpm => {
    expect(Math.abs(detectBpm(clickTrack(bpm), sr).bpm - bpm)).toBeLessThanOrEqual(1.5);
  });
  it('reads a half-time 70 BPM click as 140', () => {
    expect(Math.abs(detectBpm(clickTrack(70), sr).bpm - 140)).toBeLessThanOrEqual(1.5);
  });
  it('returns 0 for audio too short to judge', () => expect(detectBpm(new Float32Array(1000), sr).bpm).toBe(0));
});

describe('triplet beats', () => {
  it('moves a beat to three triplets and back without losing hits', () => {
    const p = emptyPattern(); p.kick[8] = 120; p.kick[9] = 90; p.kick[11] = 80;
    const t = toggleTrip(p, 'kick', 2);
    expect(tripOf(t, 'kick', 2)).toEqual([120, 90, 80]);
    expect(t.kick.slice(8, 12)).toEqual([0, 0, 0, 0]);
    const back = toggleTrip(t, 'kick', 2);
    expect(back.kick.slice(8, 12)).toEqual([120, 90, 0, 80]);
    expect(back.trip).toBeUndefined();
  });
  it('plays triplets at 0, 1.33 and 2.67 of the beat, untouched by swing', () => {
    const p = setTrip(setTrip(toggleTrip(emptyPattern(), 'kick', 2), 'kick', 2, 0, 100), 'kick', 2, 2, 100);
    expect(events(p, { swing: 70 }).map(e => +e.at.toFixed(2))).toEqual([8, 10.67]);
  });
  it('writes triplets to MIDI on exact triplet ticks', () => {
    const p = setTrip(toggleTrip(emptyPattern(), 'kick', 0), 'kick', 0, 1, 100);
    const b = Array.from(toMidi(p, 140, { loops: 1 }));
    expect(parseMidi(new Uint8Array(b)).notes.map(n => +n.at.toFixed(2))).toEqual([1.33]);
  });
  it('reads how long each MIDI note is held, for the piano roll', () => {
    // 480 ticks a beat. C4 for a beat, then E4 for half a beat ended by a note-on at velocity 0, and a G4 nobody ends.
    const ev = [0, 0x90, 60, 100, 0x83, 0x60, 0x80, 60, 0, 0, 0x90, 64, 90, 0x81, 0x70, 0x90, 64, 0, 0, 0x90, 67, 80, 0, 0xff, 0x2f, 0];
    const file = new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, ev.length, ...ev]);
    const notes = parseMidi(file).notes;
    expect(notes.map(n => [n.note, n.at, n.len])).toEqual([[60, 0, 4], [64, 4, 2], [67, 6, undefined]]);
    const roll = notesFromMidi(notes);
    expect(roll.bars).toBe(1);
    expect(roll.notes.map(n => [n.n, n.t, n.len])).toEqual([[60, 0, 96], [64, 96, 48], [67, 144, 24]]); // a note with no end is a 16th
  });
});

describe('MIDI import', () => {
  const load = (url: string) => ({ name: url.split('/').pop()!, bytes: new Uint8Array(readFileSync(`public${url}`)) });

  it('maps lanes from the file name, then the GM drum map', () => {
    expect(laneFor('jcr-cobra-145bpm-kick.mid', 60)).toBe('kick');
    expect(laneFor('jcr-overpass-145bpm-snap.mid', 60)).toBe('clap');
    expect(laneFor('jcr-overpass-145bpm-shaker.mid', 60)).toBe('hat');
    expect(laneFor('beat.mid', 38)).toBe('snare');
  });
  it('reads Cobra with its triplet kicks and triplet clap roll', () => {
    const { pattern: p, bpm, bars } = fromMidi(MIDI_PATTERNS[0].files.map(load));
    expect(bpm).toBe(145); expect(bars).toBe(2);
    expect(tripOf(p, 'kick', 2)).toEqual([120, 120, 120]);
    expect(tripOf(p, 'kick', 4)).toEqual([120, 120, 120]);
    expect(tripOf(p, 'kick', 6)).toEqual([120, 120, 120]);
    expect(tripOf(p, 'clap', 7)).toEqual([120, 82, 82]);
    expect(p.kick.map((v, i) => (v ? i : -1)).filter(i => i >= 0)).toEqual([0, 4]);
    expect(p.hat.filter(Boolean)).toHaveLength(8);
  });
  it('reads Overpass as the classic kick with its own velocities', () => {
    const { pattern: p, bars } = fromMidi(MIDI_PATTERNS[1].files.map(load));
    expect(bars).toBe(4);
    expect(p.kick.map((v, i) => (v ? i : -1)).filter(i => i >= 0)).toEqual([0, 4, 8, 11, 14, 16, 20, 24, 27, 30]);
    expect(p.kick[11]).toBe(112);
    expect(p.clap[10]).toBe(112); expect(p.clap[12]).toBe(120);
    expect(p.trip).toBeUndefined();
  });
  it('brings in a longer file as a longer pattern', () => {
    const p = emptyPattern(4); p.kick[0] = 100; p.kick[36] = 90; p.clap[60] = 127;
    const res = fromMidi([{ name: 'beat.mid', bytes: new Uint8Array(toMidi(p, 140, { loops: 1 })) }]);
    expect(res.bars).toBe(4);
    expect(patternBars(res.pattern)).toBe(4);
    expect([res.pattern.kick[0], res.pattern.kick[36], res.pattern.clap[60]]).toEqual([100, 90, 127]);
  });
  it('a file that repeats the same bars comes in as one pass of them', () => {
    const p = emptyPattern(); p.kick[0] = 100; p.kick[20] = 90;
    const res = fromMidi([{ name: 'beat.mid', bytes: new Uint8Array(toMidi(p, 140, { loops: 4 })) }]);
    expect(res.bars).toBe(8);
    expect(patternBars(res.pattern)).toBe(2);
    expect(res.pattern.kick.map((v, i) => (v ? i : -1)).filter(i => i >= 0)).toEqual([0, 20]);
  });
  it('keeps the first 8 bars of a longer file', () => {
    const p = emptyPattern(8); p.kick[0] = 100; p.kick[120] = 90;
    const res = fromMidi([{ name: 'beat.mid', bytes: new Uint8Array(toMidi(p, 140, { loops: 2 })) }]);
    expect(res.bars).toBe(16);
    expect(patternBars(res.pattern)).toBe(8);
    expect(res.pattern.kick[120]).toBe(90);
  });
  it('lists only library loops that exist', () => {
    for (const l of LOOPS) expect(() => readFileSync(`public${l.url}`)).not.toThrow();
  });
});

describe('stretch', () => {
  const sr = 22050;
  const sine = (hz: number, secs: number) => Float32Array.from({ length: sr * secs }, (_, i) => Math.sin((2 * Math.PI * hz * i) / sr));
  const crossings = (d: Float32Array) => { let n = 0; for (let i = 1; i < d.length; i++) if (d[i - 1] < 0 && d[i] >= 0) n++; return n; };
  it.each([1.25, 0.9, 1.036])('changes length by %f and keeps the pitch', speed => {
    const [out] = stretch([sine(440, 2)], speed, sr);
    expect(Math.abs(out.length - Math.floor(sr * 2 / speed))).toBeLessThanOrEqual(1);
    const hz = crossings(out.subarray(sr * 0.1, out.length - sr * 0.1)) / ((out.length - sr * 0.2) / sr);
    expect(Math.abs(hz - 440)).toBeLessThan(440 * 0.02);
  });
});

describe('arrangement events', () => {
  it('paints over what an event covers, splitting around it', () => {
    expect(paint([{ start: 0, len: 8 }], { start: 2, len: 2 })).toEqual([{ start: 0, len: 2 }, { start: 2, len: 2 }, { start: 4, len: 4, off: 4 }]);
    expect(paint([{ start: 0, len: 2 }], { start: 4, len: 2 })).toEqual([{ start: 0, len: 2 }, { start: 4, len: 2 }]);
  });
  it('erases a range and finds the event under a bar', () => {
    const evs = erase([{ start: 0, len: 8 }], 3, 2);
    expect(evs).toEqual([{ start: 0, len: 3 }, { start: 5, len: 3, off: 5 }]);
    expect(evAt(evs, 4)).toBeUndefined(); expect(evAt(evs, 6)).toEqual({ start: 5, len: 3, off: 5 });
  });
  it('splits a clip so the second half carries on in the audio', () => {
    expect(split([{ start: 2, len: 6, off: 1 }], 5)).toEqual([{ start: 2, len: 3, off: 1 }, { start: 5, len: 3, off: 4 }]);
    expect(split([{ start: 2, len: 6 }], 2)).toEqual([{ start: 2, len: 6 }]);
  });
  it('duplicates a clip right after itself, keeping its offset', () => {
    expect(duplicate([{ start: 0, len: 4, off: 2 }, { start: 5, len: 2 }], 0, 16)).toEqual({ evs: [{ start: 0, len: 4, off: 2 }, { start: 4, len: 4, off: 2 }], at: 4 });
    expect(duplicate([{ start: 12, len: 4 }], 12, 16)).toBeNull();
  });
  it('splits the 2-bar pattern into bars', () => {
    const p = emptyPattern(); p.kick[0] = 100; p.kick[20] = 90;
    expect(barHits(p, 0).map(h => h.at)).toEqual([0]);
    expect(barHits(p, 1).map(h => h.at)).toEqual([4]);
  });
});

describe('keys and ACID loops', () => {
  it('moves a loop the short way to the project key', () => {
    expect(keyShift(7, 0)).toBe(5); // G to C: up 5
    expect(keyShift(0, 7)).toBe(-5); // C to G: down 5
    expect(keyShift(9, 9)).toBe(0);
  });
  it('writes and reads back an acid chunk, taking the tempo from the beat count', () => {
    const sr = 8000, secs = (60 / 140) * 16; // 16 beats at 140
    const n = Math.round(sr * secs), wav = new Uint8Array(44 + n * 2), dv = new DataView(wav.buffer);
    const put = (o: number, s: string) => s.split('').forEach((c, i) => (wav[o + i] = c.charCodeAt(0)));
    put(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); put(8, 'WAVE'); put(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
    dv.setUint16(22, 1, true); dv.setUint32(24, sr, true); dv.setUint32(28, sr * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    put(36, 'data'); dv.setUint32(40, n * 2, true);
    expect(readAcid(wav)).toBeNull();
    const tagged = withAcid(wav, { tempo: 140, beats: 16, root: 7 });
    expect(new DataView(tagged.buffer).getUint32(4, true)).toBe(tagged.length - 8);
    expect(readAcid(tagged, secs)).toEqual({ oneShot: false, root: 7, beats: 16, tempo: 140 });
  });
});

describe('pattern length', () => {
  it('a new pattern is 2 bars and can be made 1, 4 or 8', () => {
    expect(patternBars(emptyPattern())).toBe(2);
    for (const b of PATTERN_BARS) expect(patternBars(resizePattern(emptyPattern(), b))).toBe(b);
  });
  it('growing repeats what is there, shrinking keeps the first bars', () => {
    const p = emptyPattern(); p.kick[0] = 100; p.kick[19] = 80; p.clap[30] = 127;
    const four = resizePattern(p, 4);
    expect(four.kick.length).toBe(64);
    expect([four.kick[0], four.kick[19], four.kick[32], four.kick[51], four.clap[62]]).toEqual([100, 80, 100, 80, 127]);
    const one = resizePattern(four, 1);
    expect(one.kick.length).toBe(16);
    expect(one.kick[0]).toBe(100);
    expect(one.clap.every(v => v === 0)).toBe(true);
    expect(p.kick.length).toBe(32); // the original is left alone
  });
  it('triplet beats repeat with the pattern', () => {
    const p = setTrip(setTrip(toggleTrip(emptyPattern(), 'kick', 1), 'kick', 1, 0, 100), 'kick', 1, 2, 100);
    const four = resizePattern(p, 4);
    expect(tripOf(four, 'kick', 1)).toEqual([100, 0, 100]);
    expect(tripOf(four, 'kick', 9)).toEqual([100, 0, 100]);
    expect(tripOf(four, 'kick', 5)).toBeUndefined();
  });
  it('each bar of a longer pattern plays its own hits', () => {
    const p = emptyPattern(4); p.kick[0] = 100; p.kick[52] = 100; // bar 1 step 1, bar 4 step 5
    expect(barHits(p, 0).map(h => h.at)).toEqual([0]);
    expect(barHits(p, 1)).toEqual([]);
    expect(barHits(p, 3).map(h => h.at)).toEqual([4]);
    expect(barHits(p, 7).map(h => h.at)).toEqual([4]); // and round again
  });
  it('MIDI export covers the whole pattern', () => {
    const p = emptyPattern(4); p.kick[63] = 100;
    expect(parseMidi(new Uint8Array(toMidi(p, 140, { loops: 2 }))).notes.map(n => n.at)).toEqual([63, 127]); // two passes of 4 bars
  });
});

describe('clips', () => {
  it('phase finds the bar of a repeating source under a clip', () => {
    expect(phase(4, { start: 4, len: 8 }, 4)).toBe(0);
    expect(phase(9, { start: 4, len: 8 }, 4)).toBe(1);
    expect(phase(6, { start: 6, len: 2, off: 2 }, 4)).toBe(2); // a split clip carries on
    expect(phase(5, { start: 4, len: 4 }, 1)).toBe(0);
  });
  it('splitting and erasing keep the clip transpose and the outer fades', () => {
    const c = { start: 0, len: 8, semis: 3, fi: 1, fo: 2, fic: 'smooth' as const, foc: 'fast' as const };
    const [a, b] = split([c], 4);
    expect(a).toEqual({ start: 0, len: 4, semis: 3, fi: 1, fic: 'smooth' });
    expect(b).toEqual({ start: 4, len: 4, off: 4, semis: 3, fo: 2, foc: 'fast' });
    const [l, r] = erase([c], 2, 2);
    expect(l).toEqual({ start: 0, len: 2, semis: 3, fi: 1, fic: 'smooth' });
    expect(r).toEqual({ start: 4, len: 4, off: 4, semis: 3, fo: 2, foc: 'fast' });
    expect(paint([], { start: 0, len: 2, semis: 0, fi: 0, off: 0 })).toEqual([{ start: 0, len: 2 }]);
  });
});

describe('fades', () => {
  it('every shape runs from silence to full and back', () => {
    for (const [s] of FADE_SHAPES) {
      expect(fadeGain(s, 0)).toBeCloseTo(0, 6);
      expect(fadeGain(s, 1)).toBeCloseTo(1, 6);
      expect(fadeGain(s, 0, true)).toBeCloseTo(1, 6);
      expect(fadeGain(s, 1, true)).toBeCloseTo(0, 6);
      for (let i = 1; i <= 20; i++) {
        expect(fadeGain(s, i / 20)).toBeGreaterThanOrEqual(fadeGain(s, (i - 1) / 20));
        expect(fadeGain(s, i / 20, true)).toBeLessThanOrEqual(fadeGain(s, (i - 1) / 20, true));
      }
    }
  });
  it('the shapes differ: fast moves most at the start, slow at the end', () => {
    expect(fadeGain('linear', 0.25)).toBeCloseTo(0.25, 6);
    expect(fadeGain('fast', 0.25)).toBeGreaterThan(0.35);
    expect(fadeGain('slow', 0.25)).toBeLessThan(0.1);
    expect(fadeGain('smooth', 0.5)).toBeCloseTo(0.5, 6);
    expect(fadeGain('fast', 0.25, true)).toBeLessThan(0.6);
    expect(fadeGain('slow', 0.25, true)).toBeGreaterThan(0.9);
  });
  it('fades stay inside the clip and never overlap', () => {
    expect(fadesOf({ start: 0, len: 4 })).toEqual({ fi: 0, fo: 0 });
    expect(fadesOf({ start: 0, len: 2, fi: 4, fo: 4 })).toEqual({ fi: 2, fo: 0 });
    expect(fadesOf({ start: 0, len: 4, fi: 1, fo: 4 })).toEqual({ fi: 1, fo: 3 });
  });
  it('clipGain follows the fades through the clip', () => {
    const c = { start: 8, len: 4, fi: 1, fo: 2 };
    expect(clipGain(c, 0)).toBe(0);
    expect(clipGain(c, 0.5)).toBeCloseTo(0.5, 6);
    expect(clipGain(c, 1.5)).toBe(1);
    expect(clipGain(c, 3)).toBeCloseTo(0.5, 6);
    expect(clipGain(c, 4)).toBeCloseTo(0, 6);
    expect(clipGain({ start: 0, len: 4 }, 0)).toBe(1);
  });
  it('fadeCurve gives the part of a fade that falls in one bar', () => {
    const whole = fadeCurve('linear', 0, 1, false, 5);
    expect(Array.from(whole)).toEqual([0, 0.25, 0.5, 0.75, 1]);
    const half = fadeCurve('linear', 0.5, 1, true, 3);
    expect(Array.from(half)).toEqual([0.5, 0.25, 0]);
    expect(FADE_LENGTHS[0][0]).toBe(0);
  });
});

describe('master levels', () => {
  it('compMakeup is the gain a compressor node adds for a hard knee', () => {
    expect(compMakeup(0, 4)).toBe(1);
    expect(compMakeup(-18, 4)).toBeCloseTo(10 ** (8.1 / 20), 6);
    expect(compMakeup(-3, 20)).toBeCloseTo(10 ** (1.71 / 20), 6);
  });
  it('the soft clipper is clean below the knee and never reaches full scale', () => {
    const c = softClipCurve(), n = c.length, at = (x: number) => c[Math.round(((x / 4 + 1) / 2) * (n - 1))];
    expect(at(0)).toBe(0);
    expect(at(0.5)).toBeCloseTo(0.5, 6);
    expect(at(-0.75)).toBeCloseTo(-0.75, 6);
    expect(at(1)).toBeLessThan(0.98);
    expect(at(1)).toBeGreaterThan(0.9);
    expect(Math.max(...c)).toBeLessThan(0.9801); // 0.98 as a 32-bit float
    expect(Math.min(...c)).toBeGreaterThan(-0.9801);
    for (let i = 1; i < n; i++) expect(c[i]).toBeGreaterThanOrEqual(c[i - 1]);
  });
});

describe('library keys', () => {
  it('stems that play notes carry the kit key, drums carry none', () => {
    const by = (s: string) => LOOPS.find(l => l.id === `harbor-static-${s}`)!;
    for (const s of ['808', 'accent', 'bell', 'piano', 'texture']) expect([by(s).root, by(s).minor]).toEqual([5, true]);
    for (const s of ['crash', 'hi-hat', 'percussion', 'reload']) expect(by(s).root).toBeUndefined();
  });
});

describe('the clip grid', () => {
  it('every Snap step is a power of two, so positions built from them stay exact', () => {
    for (const [v] of SNAPS) expect(Number.isInteger(Math.log2(v))).toBe(true);
    let x = 0; for (let i = 0; i < 16 * 128; i++) x += 1 / 16;
    expect(x).toBe(128);
    expect(snapTo(2.3, 1 / 4)).toBe(2.25);
    expect(snapTo(2.4, 1 / 4)).toBe(2.5);
    expect(floorTo(2.49, 1 / 4)).toBe(2.25);
    expect(floorTo(3, 1)).toBe(3);
  });
  it('names a position by bar, beat and 16th, and a length by the biggest unit that fits', () => {
    expect(posLabel(2)).toBe('bar 3');
    expect(posLabel(2.25)).toBe('bar 3.2');
    expect(posLabel(2 + 6 / 16)).toBe('bar 3.2.3');
    expect(posLabel(0.0625)).toBe('bar 1.1.2');
    expect(lenLabel(1)).toBe('1 bar');
    expect(lenLabel(4)).toBe('4 bars');
    expect(lenLabel(0.25)).toBe('1 beat');
    expect(lenLabel(1.5)).toBe('6 beats');
    expect(lenLabel(3 / 16)).toBe('3 sixteenths');
  });
  it('splits, cuts and paints inside a bar, and each piece keeps its place in the audio', () => {
    const one: Clip[] = [{ start: 1, len: 2, fi: 0.5, fo: 0.25 }];
    const halves = cut(one, 2.25);
    expect(halves).toEqual([{ start: 1, len: 1.25, fi: 0.5 }, { start: 2.25, len: 0.75, off: 1.25, fo: 0.25 }]);
    expect(cut(one, 1)).toEqual(one); // a clip's own start is not a split
    expect(rub(one, 1.5, 0.25)).toEqual([{ start: 1, len: 0.5, fi: 0.5 }, { start: 1.75, len: 1.25, off: 0.75, fo: 0.25 }]);
    expect(lay([{ start: 0, len: 4 }], { start: 1.5, len: 0.5, semis: 3 })).toEqual([{ start: 0, len: 1.5 }, { start: 1.5, len: 0.5, semis: 3 }, { start: 2, len: 2, off: 2 }]);
  });
  it('finds every clip that plays in a bar, now that a bar can hold several', () => {
    const evs: Clip[] = [{ start: 0, len: 1.5 }, { start: 1.5, len: 0.25 }, { start: 1.75, len: 2.25 }, { start: 6, len: 1 }];
    expect(evsIn(evs, 1, 2).map(e => e.start)).toEqual([0, 1.5, 1.75]);
    expect(evsIn(evs, 4, 5)).toEqual([]);
    expect(evsIn(evs, 5, 6)).toEqual([]); // a clip that starts on the next bar line is not in this bar
  });
});

describe('markers', () => {
  it('adds them in song order, numbers the unnamed ones, and refuses two in one place', () => {
    let m = addMark([], 8)!.marks;
    m = addMark(m, 4, 'Drop')!.marks;
    m = addMark(m, 12.5)!.marks;
    expect(m.map(x => x.at)).toEqual([4, 8, 12.5]);
    expect(m.map(x => markLabel(m, x))).toEqual(['Drop', '2', '3']);
    expect(new Set(m.map(x => x.id)).size).toBe(3);
    expect(addMark(m, 8)).toBeNull();
  });
  it('steps to the next and the last one from anywhere in the song', () => {
    const m = addMark(addMark(addMark([], 4)!.marks, 8)!.marks, 12)!.marks;
    expect(nextMark(m, 4, 1)?.at).toBe(8);
    expect(nextMark(m, 5, -1)?.at).toBe(4);
    expect(nextMark(m, 4, -1)).toBeNull();
    expect(nextMark(m, 12, 1)).toBeNull();
  });
  it('cleans up whatever a saved project holds', () => {
    const m = tidyMarks([{ id: 'a', at: 8, name: 'B' }, { id: 'a', at: 2.26 }, { at: 'x' }, { at: -1 }, { at: 400 }, null, 5]);
    expect(m.map(x => [x.at, x.name])).toEqual([[2.25, ''], [8, 'B']]);
    expect(new Set(m.map(x => x.id)).size).toBe(2);
    expect(tidyMarks('nope')).toEqual([]);
  });
});

describe('clip groups', () => {
  it('a group number survives a split, a cut and a move, and a copy stands alone', () => {
    const evs: Clip[] = [{ start: 0, len: 2, grp: 3 }];
    expect(cut(evs, 1).map(e => e.grp)).toEqual([3, 3]);
    expect(rub(evs, 0.5, 0.5).map(e => e.grp)).toEqual([3, 3]);
    expect(lay([], { ...evs[0], start: 4 })[0].grp).toBe(3);
    const d = dupe(evs, 0, 16)!;
    expect(d.evs.map(e => e.grp)).toEqual([3, undefined]);
    expect('grp' in d.evs[1]).toBe(false);
    expect(freeGroup([evs, [{ start: 0, len: 1, grp: 7 }], []])).toBe(8);
    expect(freeGroup([[]])).toBe(1);
  });
});

