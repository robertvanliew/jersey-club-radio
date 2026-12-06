import { describe, it, expect } from 'vitest';
import { PRESETS as KICK_PRESETS } from './jerseyDrums';
import { readFileSync } from 'node:fs';
import { fromGrid, events, emptyPattern, toMidi, detectBpm, velGain, velCutoff, MIDI_NOTES, STEPS, PRESETS, toggleTrip, setTrip, tripOf, fromMidi, parseMidi, laneFor, stretch, MIDI_PATTERNS, LOOPS, paint, erase, evAt, split, duplicate, barHits, keyShift, readAcid, withAcid } from './studio';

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
