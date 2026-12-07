// The piano roll: an instrument track's notes, its sound, and the grid they sit on.
// Mouse: click to add a note (drag for its length), drag a note to move it, drag its right edge to
// stretch it, double-click or right-click to remove it. Touch: tap to add, drag a note to move it.
// Keys (with the roll in focus): A W S E D F... play the instrument, Z and X change octave, arrows
// move the chosen notes, Delete removes them.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FileMusic } from 'lucide-react';
import { ATK, BAR_TICKS, INSTS, INST_BARS, INST_KINDS, NOTE_HI, NOTE_LO, PIANO_KEYS, REL, SNAPS, inKey, instDefault, isBlack, noteName, notesFromMidi, onGrid, quantize, resizeNotes, snapTo, type Inst, type InstKind, type Note } from '../../lib/inst';
import { KEY_NAMES, evAt, parseMidi, phase } from '../../lib/studio';
import { C, Toggle, clamp, toolBtn, toolStyle, type AudioTrack } from './ui';
import { Dial } from './EqPanel';

const KEYW = 44, ROWS = NOTE_HI - NOTE_LO + 1;
const field = { background: C.well, border: `1px solid ${C.line}` };
const secText = (v: number) => (v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`);
/** Knob position (0..1) to seconds and back, with most of the travel on the short times */
const curve = (lo: number, hi: number) => ({ to: (x: number) => lo + (hi - lo) * x ** 3, from: (s: number) => Math.cbrt(clamp((s - lo) / (hi - lo), 0, 1)) });
const atkCurve = curve(ATK[0], ATK[1]), relCurve = curve(REL[0], REL[1]);
const snapName = (ticks: number) => SNAPS.find(([t]) => t === ticks)?.[1] ?? '1/16';
const whereText = (t: number) => `bar ${Math.floor(t / BAR_TICKS) + 1}, beat ${(Math.floor((t % BAR_TICKS) / 96) + 1)}${t % 96 ? ` and ${+((t % 96) / 24).toFixed(2)} sixteenths` : ''}`;
const noteText = (x: Note) => `${noteName(x.n)}, ${whereText(x.t)}, ${+(x.len / 24).toFixed(2)} sixteenths long, velocity ${Math.round(x.v * 100)}%`;

export function PianoRoll({ track, update, mark, projectKey, projectMinor = null, sources, play, getPos, playing, onHint, compact = false, rename }: {
  track: AudioTrack;
  /** Change the instrument. A function is given the instrument as it is at that moment. */
  update: (patch: Partial<Inst> | ((now: Inst) => Partial<Inst>)) => void;
  /** Call before a change so it can be undone: 'step' for one edit, 'knob' while a control is being turned */
  mark: (kind: 'step' | 'knob') => void;
  projectKey: number | null; projectMinor?: boolean | null;
  /** Audio tracks the sampler can play */
  sources: { id: string; name: string; root: number | null }[];
  /** Sound a note now. dur null holds it until the returned function is called. */
  play: (midi: number, vel?: number, dur?: number | null) => () => void;
  /** Where the song is, in bars, as it is heard; null when stopped */
  getPos: () => number | null;
  playing: boolean; onHint: (t: string) => void; compact?: boolean;
  /** Give the track another name */
  rename?: (name: string) => void;
}) {
  const inst = track.inst!, total = inst.bars * BAR_TICKS, shape = INSTS[inst.kind], name = track.name;
  const ROW = compact ? 18 : 14;
  const [snap, setSnap] = useState(24);
  const [sel, setSel] = useState<number[]>([]);
  const [rec, setRec] = useState(false);
  const [auto, setAuto] = useState(true);
  /** How hard new notes are played, until one is chosen and given its own */
  const [newVel, setNewVel] = useState(0.8);
  const [oct, setOct] = useState(inst.kind === 'sub808' || inst.kind === 'bass' ? 2 : 4);
  const [w, setW] = useState(900);
  const scroller = useRef<HTMLDivElement>(null), grid = useRef<HTMLDivElement>(null), head = useRef<HTMLDivElement>(null);
  const lastLen = useRef(24);
  useEffect(() => {
    const el = scroller.current; if (!el) return;
    const fit = () => setW(el.clientWidth);
    const ro = new ResizeObserver(fit); ro.observe(el); fit();
    return () => ro.disconnect();
  }, []);
  // A bar is at least 480px wide; one or two bars fill the panel
  const ppb = Math.max(compact ? 420 : 480, (w - KEYW - 2) / Math.min(inst.bars, 2)), px = ppb / BAR_TICKS;
  // Open on the notes that are there, or on the octave this sound is usually played in
  useLayoutEffect(() => {
    const el = scroller.current; if (!el) return;
    const mid = inst.notes.length ? inst.notes.reduce((s, x) => s + x.n, 0) / inst.notes.length : oct * 12 + 18;
    el.scrollTop = Math.max(0, (NOTE_HI - mid) * ROW - el.clientHeight / 2);
    setSel([]);
  }, [track.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setSel(s => s.filter(i => i < inst.notes.length)); }, [inst.notes.length]);

  const live = useRef({ inst, sel, snap, rec, auto, oct, playing, newVel }); live.current = { inst, sel, snap, rec, auto, oct, playing, newVel };
  const put = (notes: Note[]) => update({ notes });
  const audition = (n: number, v = 0.8) => { play(n, v, 0.22); };

  // The playhead, while the song plays over one of this track's clips
  useEffect(() => {
    if (!playing) { if (head.current) head.current.style.opacity = '0'; return; }
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const el = head.current, t = patTick(); if (!el) return;
      el.style.opacity = t == null ? '0' : '1';
      if (t != null) el.style.transform = `translateX(${(t * ppb) / BAR_TICKS}px)`;
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [playing, ppb, track.events, inst.bars]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Where the pattern is right now, in ticks; null when stopped or when no clip of this track is under the playhead */
  const patTick = () => {
    const pos = getPos(); if (pos == null) return null;
    const bar = Math.floor(pos), ev = evAt(track.events, bar); if (!ev) return null;
    return (phase(bar, ev, live.current.inst.bars) + (pos - bar)) * BAR_TICKS;
  };

  // ── Mouse and touch ──
  const at = (e: { clientX: number; clientY: number }) => {
    const r = grid.current!.getBoundingClientRect();
    return { t: clamp(((e.clientX - r.left) / ppb) * BAR_TICKS, 0, total - 1), n: clamp(NOTE_HI - Math.floor((e.clientY - r.top) / ROW), NOTE_LO, NOTE_HI) };
  };
  const dragging = (move: (m: PointerEvent) => void, done?: () => void) => {
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); done?.(); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
  };
  const addAt = (t: number, n: number, len = lastLen.current) => {
    const s = live.current.snap, start = clamp(Math.floor(t / s) * s, 0, total - s), note: Note = { t: start, len: clamp(len, 1, total - start), n, v: live.current.newVel };
    mark('step'); put([...live.current.inst.notes, note]); setSel([live.current.inst.notes.length]); audition(n, note.v);
    return note;
  };
  const gridDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('[data-note]')) return;
    scroller.current?.focus({ preventScroll: true });
    const p0 = at(e), x0 = e.clientX, y0 = e.clientY;
    if (e.pointerType !== 'mouse') {
      // A finger scrolls the roll; a tap that does not move adds a note
      let moved = false;
      dragging(m => { if (Math.abs(m.clientX - x0) + Math.abs(m.clientY - y0) > 8) moved = true; }, () => { if (!moved) addAt(p0.t, p0.n); });
      return;
    }
    e.preventDefault();
    const base = live.current.inst.notes, note = addAt(p0.t, p0.n), i = base.length, s = live.current.snap;
    dragging(m => {
      const len = clamp(Math.max(s, snapTo(at(m).t - note.t + s / 2, s)), s, total - note.t);
      lastLen.current = len; put([...base, { ...note, len }]); setSel([i]);
    });
  };
  const noteDown = (i: number, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation(); e.preventDefault(); scroller.current?.focus({ preventScroll: true });
    const base = live.current.inst.notes, me = base[i], box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const stretch = e.pointerType === 'mouse' && box.right - e.clientX < Math.min(7, box.width / 2), s = live.current.snap;
    const chosen = e.shiftKey ? (live.current.sel.includes(i) ? live.current.sel.filter(x => x !== i) : [...live.current.sel, i]) : live.current.sel.includes(i) ? live.current.sel : [i];
    setSel(chosen); if (!stretch) audition(me.n, me.v);
    const p0 = at(e); let moved = false, heard = me.n;
    dragging(m => {
      const p = at(m), dt = snapTo(p.t - p0.t, s), dn = p.n - p0.n;
      if (!moved) { if (!dt && !dn) return; moved = true; mark('step'); }
      const group = chosen.includes(i) ? chosen : [i];
      if (stretch) { put(base.map((x, k) => (group.includes(k) ? { ...x, len: clamp(x.len + dt, Math.min(s, x.len), total - x.t) } : x))); lastLen.current = clamp(me.len + dt, s, total); return; }
      // the whole group moves together and stops at the edges together
      const lo = Math.min(...group.map(k => base[k].t)), hi = Math.max(...group.map(k => base[k].t)), top = Math.max(...group.map(k => base[k].n)), bot = Math.min(...group.map(k => base[k].n));
      const mt = clamp(dt, -lo, total - s - hi), mn = clamp(dn, NOTE_LO - bot, NOTE_HI - top);
      put(base.map((x, k) => (group.includes(k) ? { ...x, t: x.t + mt, n: x.n + mn } : x)));
      if (me.n + mn !== heard) { heard = me.n + mn; audition(heard, me.v); }
    });
  };
  const remove = (ids: number[]) => { if (!ids.length) return; mark('step'); put(inst.notes.filter((_, k) => !ids.includes(k))); setSel([]); onHint(`${ids.length === 1 ? 'Note' : `${ids.length} notes`} removed. Undo brings ${ids.length === 1 ? 'it' : 'them'} back.`); };

  // ── Keys ──
  const held = useRef(new Map<string, { stop: () => void; n: number; from: number | null }>());
  const letGo = (k: string) => {
    const h = held.current.get(k); if (!h) return;
    held.current.delete(k); h.stop();
    if (h.from == null) return;
    const { snap: s, auto: q } = live.current, len = total, end = patTick() ?? h.from;
    let dur = end - h.from; if (dur <= 0) dur += len;
    const t = (((q ? snapTo(h.from, s) : Math.round(h.from)) % len) + len) % len;
    const note: Note = { t, len: clamp(q ? Math.max(s, snapTo(dur, s)) : Math.max(6, Math.round(dur)), 1, len), n: h.n, v: live.current.newVel };
    mark('step'); update(i => ({ notes: [...i.notes, note] })); // several keys can be let go at once: each adds to what is there
  };
  useEffect(() => () => { held.current.forEach(h => h.stop()); held.current.clear(); }, []);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey) {
      if (e.key.toLowerCase() === 'a') { e.preventDefault(); e.stopPropagation(); setSel(inst.notes.map((_, i) => i)); }
      return;
    }
    const el = e.target as HTMLElement;
    if (e.altKey || el.closest('select, input, textarea')) return;
    const k = e.key.toLowerCase(), eat = () => { e.preventDefault(); e.stopPropagation(); };
    const pi = PIANO_KEYS.indexOf(k);
    if (pi >= 0) {
      eat(); if (e.repeat || held.current.has(k)) return;
      const n = clamp(oct * 12 + 12 + pi, NOTE_LO, NOTE_HI), from = rec && playing ? patTick() : null;
      if (rec && playing && from == null) onHint(`Paint a clip of ${name} on the timeline under the playhead to record notes there.`);
      held.current.set(k, { stop: play(n, newVel, null), n, from });
      return;
    }
    if (k === 'z' || k === 'x') { eat(); const o = clamp(oct + (k === 'x' ? 1 : -1), 1, 6); setOct(o); onHint(`Typing keyboard: A is ${noteName(o * 12 + 12)}.`); return; }
    // Delete never reaches the song from here: it would remove the clip, not a note
    if (e.key === 'Delete' || e.key === 'Backspace') { eat(); if (sel.length) remove(sel); else onHint('Click a note first, then Delete removes it.'); return; }
    if (e.key === 'Escape' && sel.length) { eat(); setSel([]); return; }
    if (e.key.startsWith('Arrow') && sel.length && !el.closest('[role=slider]')) {
      eat();
      const dt = e.key === 'ArrowLeft' ? -snap : e.key === 'ArrowRight' ? snap : 0, dn = e.key === 'ArrowUp' ? (e.shiftKey ? 12 : 1) : e.key === 'ArrowDown' ? (e.shiftKey ? -12 : -1) : 0;
      mark('knob');
      const next = inst.notes.map((x, i) => (sel.includes(i) ? { ...x, t: clamp(x.t + dt, 0, total - 1), n: clamp(x.n + dn, NOTE_LO, NOTE_HI) } : x));
      put(next); if (dn) audition(next[sel[0]].n);
    }
  };
  const onKeyUp = (e: React.KeyboardEvent) => { const k = e.key.toLowerCase(); if (held.current.has(k)) { e.stopPropagation(); letGo(k); } };

  // ── The sound, the grid and the pattern ──
  const setKind = (kind: InstKind) => {
    // a track still called after its sound ("808", "Pluck 2") takes the new sound's name
    const was = INSTS[inst.kind].short, renamed = !!rename && (name === was || (name.startsWith(`${was} `) && /^\d+$/.test(name.slice(was.length + 1))));
    const called = renamed ? INSTS[kind].short + name.slice(was.length) : name;
    if (renamed) rename!(called);
    mark('step'); const d = instDefault(kind); update({ kind, atk: d.atk, rel: d.rel, tone: d.tone, ...(kind === 'sampler' ? { srcId: inst.srcId ?? sources[0]?.id ?? null, root: inst.root ?? 60 + (sources[0]?.root ?? 0) } : {}) }); onHint(`${called}: ${INSTS[kind].name}. ${INSTS[kind].about}`); };
  const doQuantize = () => {
    const some = sel.length ? sel : inst.notes.map((_, i) => i), off = some.filter(i => inst.notes[i].t % snap).length;
    if (!inst.notes.length) { onHint('There are no notes to quantize yet.'); return; }
    if (!off) { onHint(`${sel.length ? 'Those notes are' : 'Every note is'} already on the ${snapName(snap)} grid.`); return; }
    mark('step'); put(quantize(inst.notes, snap, inst.bars, 1, sel.length ? i => sel.includes(i) : undefined));
    onHint(`${off} ${off === 1 ? 'note' : 'notes'} moved onto the ${snapName(snap)} grid. Undo puts ${off === 1 ? 'it' : 'them'} back.`);
  };
  const importMidi = async (f: File | undefined) => {
    if (!f) return;
    try {
      const m = notesFromMidi(parseMidi(new Uint8Array(await f.arrayBuffer())).notes);
      if (!m.notes.length) { onHint(`${f.name} has no notes in it.`); return; }
      mark('step'); update({ notes: m.notes, bars: m.bars }); setSel([]);
      onHint(`${m.notes.length} notes from ${f.name}, in a ${m.bars}-bar pattern.`);
    } catch { onHint(`${f.name} could not be read as a MIDI file.`); }
  };
  const vel = sel.length ? inst.notes[sel[0]]?.v ?? newVel : newVel;
  /** On phones the controls wrap as one strip; on a wide screen they are a column of rows beside the notes */
  const row = compact ? 'contents' : 'flex items-center gap-2';
  const src = inst.kind === 'sampler' ? sources.find(s => s.id === inst.srcId) : undefined;
  const loose = !onGrid(inst.notes, snap);
  const snapPx = snap * px;

  return (
    <div data-piano="" className={`h-full flex min-h-0 ${compact ? 'flex-col' : ''}`} style={compact ? { height: 520 } : undefined} onKeyDown={onKeyDown} onKeyUp={onKeyUp}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) [...held.current.keys()].forEach(letGo); }}>
      <div data-piano-controls="" className={compact ? 'shrink-0 flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2' : 'shrink-0 w-[252px] flex flex-col gap-2 p-2.5 overflow-y-auto'} style={compact ? { borderBottom: `1px solid ${C.line}` } : { borderRight: `1px solid ${C.line}` }}>
        <div className={row}>
          {rename && <input data-track-name="" value={name} onChange={e => rename(e.target.value.slice(0, 60))} aria-label="Track name" title="The track’s name" className={`h-7 px-2 rounded text-xs text-white min-w-0 ${compact ? 'w-28' : 'w-[92px]'}`} style={field} />}
          <select value={inst.kind} onChange={e => setKind(e.target.value as InstKind)} aria-label={`${name} instrument`} className="h-7 px-1.5 rounded text-xs text-white min-w-0 flex-1" style={field} title={shape.about}>
            {INST_KINDS.map(k => <option key={k} value={k}>{INSTS[k].name}</option>)}
          </select>
        </div>
        {inst.kind === 'sampler' && <div className={row}>
          <select value={inst.srcId ?? ''} onChange={e => { mark('step'); const s = sources.find(x => x.id === e.target.value); update({ srcId: e.target.value || null, ...(s?.root != null ? { root: 60 + s.root } : {}) }); }} aria-label={`${name} sound to play`} className="h-7 px-1.5 rounded text-xs text-white min-w-0 flex-1 max-w-[150px]" style={field}>
            <option value="">Pick a sound…</option>
            {sources.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <label className="flex items-center gap-1.5 text-[11px] text-[#A99DBF] shrink-0">Its note
            <select value={(inst.root ?? 60) % 12} onChange={e => { mark('step'); update({ root: 60 + Number(e.target.value) }); }} aria-label={`The note ${name}’s sound is in`} className="h-7 px-1 rounded text-xs text-white" style={field} title="The note the sound itself plays. On that key it sounds as recorded; other keys pitch it up or down.">
              {KEY_NAMES.map((k, i) => <option key={k} value={i}>{k}</option>)}
            </select>
          </label>
        </div>}
        {inst.kind === 'sampler' && !src && <p className="basis-full text-[11px] leading-snug" style={{ color: C.amber }}>{sources.length ? 'Pick which of your sounds this track plays.' : 'Import a sound first (+ Track, then Import audio), then pick it here.'}</p>}
        <div className="flex items-start justify-between gap-1">
          <Dial name="Attack" text={secText(inst.atk)} value={atkCurve.from(inst.atk)} min={0} max={1} reset={atkCurve.from(shape.atk)} onChange={v => { mark('knob'); update({ atk: atkCurve.to(v) }); }} label={`${name} attack`} color={C.lcd} format={v => `${secText(atkCurve.to(v))}: how long a note takes to reach full level`} onHint={onHint} />
          <Dial name="Release" text={secText(inst.rel)} value={relCurve.from(inst.rel)} min={0} max={1} reset={relCurve.from(shape.rel)} onChange={v => { mark('knob'); update({ rel: relCurve.to(v) }); }} label={`${name} release`} color="#8FA8FF" format={v => `${secText(relCurve.to(v))}: how long a note rings on after it is let go`} onHint={onHint} />
          <Dial name="Tone" text={`${Math.round(inst.tone * 100)}%`} value={inst.tone} min={0} max={1} reset={shape.tone} onChange={v => { mark('knob'); update({ tone: v }); }} label={`${name} tone`} color={C.amber} format={v => `${Math.round(v * 100)}%`} onHint={onHint} />
          <Dial name="Velocity" text={`${Math.round(vel * 100)}%`} value={vel} min={0.05} max={1} reset={0.8} onChange={v => { if (!sel.length) { setNewVel(v); return; } mark('knob'); put(inst.notes.map((x, i) => (sel.includes(i) ? { ...x, v } : x))); }} label={sel.length ? `${name} velocity of the chosen notes` : `${name} velocity of new notes`} color={C.hot} format={v => `${Math.round(v * 100)}%: how hard ${sel.length ? 'the chosen notes are' : 'new notes are'} played`} onHint={onHint} />
        </div>
        <div className={row}>
          <label className="flex items-center gap-1.5 text-[11px] text-[#A99DBF]">Pattern
            <select value={inst.bars} onChange={e => { const b = Number(e.target.value); mark('step'); update({ bars: b, notes: resizeNotes(inst, b) }); setSel([]); onHint(`${name}: a ${b}-bar pattern. It repeats along the track’s clips.`); }} aria-label={`${name} pattern length`} className="h-7 px-1 rounded text-xs text-white" style={field}>
              {INST_BARS.map(b => <option key={b} value={b}>{b} {b === 1 ? 'bar' : 'bars'}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-[11px] text-[#A99DBF] min-w-0">Grid
            <select value={snap} onChange={e => { const s = Number(e.target.value); setSnap(s); lastLen.current = s; }} aria-label="Piano roll grid" className="h-7 px-1 rounded text-xs text-white min-w-0" style={field} title="The grid notes are drawn on, recorded to, and quantized to">
              {SNAPS.map(([t, l]) => <option key={t} value={t}>{l}</option>)}
            </select>
          </label>
        </div>
        <div className={row}>
          <button onClick={doQuantize} className={`${toolBtn} h-7`} style={{ ...toolStyle, ...(loose ? { border: `1px solid ${C.amber}`, color: C.amber } : {}) }} aria-label={`Quantize ${sel.length ? 'the chosen notes' : 'every note'} to ${snapName(snap)}`} title={`Move ${sel.length ? 'the chosen notes' : 'every note'} onto the ${snapName(snap)} grid`}>Quantize</button>
          <Toggle on={rec} onClick={() => { setRec(r => !r); scroller.current?.focus({ preventScroll: true }); onHint(rec ? 'Key recording off.' : `Key recording on. Press play, then play ${name} on the keys A W S E D F… and the notes are written where you play them.`); }} label="Record the keys you play into the pattern" color={C.hot}>Rec keys</Toggle>
          <Toggle on={auto} onClick={() => setAuto(a => !a)} label="Quantize notes as they are recorded" title="On: notes you play in land on the grid. Off: they stay exactly where you played them, and Quantize tidies them later." color={C.amber}>Auto</Toggle>
        </div>
        <div className={row}>
          <label className={`${toolBtn} h-7 cursor-pointer focus-within:outline focus-within:outline-2 focus-within:outline-white`} style={toolStyle} title="Replace this pattern with the notes of a MIDI file">
            <FileMusic className="w-3.5 h-3.5" aria-hidden="true" /> Import MIDI
            <input type="file" accept=".mid,.midi,audio/midi" aria-label={`Import MIDI into ${name}`} className="sr-only" onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; importMidi(f); }} />
          </label>
          <button onClick={() => { if (!inst.notes.length) return; mark('step'); put([]); setSel([]); onHint(`${name}: every note cleared. Undo brings them back.`); }} disabled={!inst.notes.length} className={`${toolBtn} h-7 disabled:opacity-40`} style={toolStyle}>Clear notes</button>
        </div>
        {!compact && inst.kind !== 'sampler' && <p className="mt-auto text-[10px] leading-snug" style={{ color: C.faint }}>Keys A W S E D F… play it, Z and X change octave (A is {noteName(oct * 12 + 12)}).</p>}
      </div>

      <div ref={scroller} tabIndex={0} role="group" aria-label={`${name} piano roll. ${inst.notes.length} ${inst.notes.length === 1 ? 'note' : 'notes'}.`} data-piano-scroll=""
        className="relative flex-1 min-h-0 overflow-auto outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-white focus-visible:-outline-offset-2" style={{ background: C.well }}
        >
        <div className="relative flex" style={{ width: KEYW + inst.bars * ppb, height: ROWS * ROW }}>
          {/* The keyboard */}
          <div className="sticky left-0 z-20 shrink-0" style={{ width: KEYW, background: C.panel, borderRight: `1px solid ${C.line}` }}>
            {Array.from({ length: ROWS }, (_, r) => {
              const n = NOTE_HI - r, black = isBlack(n), root = projectKey != null && n % 12 === projectKey;
              return (
                <button key={n} tabIndex={-1} aria-label={`Play ${noteName(n)}`} data-key={n} onPointerDown={e => { e.preventDefault(); scroller.current?.focus({ preventScroll: true }); const stop = play(n, 0.8, null); dragging(() => { }, stop); }}
                  className="block w-full text-right pr-1 font-mono leading-none active:brightness-150"
                  style={{ height: ROW, fontSize: 9, background: black ? '#0E0A16' : '#D9D2E8', color: black ? C.dim : '#241A38', borderBottom: `1px solid ${black ? '#000' : '#9F95B5'}`, boxShadow: root ? `inset 3px 0 0 ${track.color}` : undefined }}>
                  {n % 12 === 0 || root ? noteName(n) : ''}
                </button>
              );
            })}
          </div>
          {/* The grid */}
          <div ref={grid} data-piano-grid="" className="relative flex-1" onPointerDown={gridDown} onContextMenu={e => e.preventDefault()}
            style={{ cursor: 'crosshair', touchAction: 'pan-x pan-y' }}>
            {Array.from({ length: ROWS }, (_, r) => {
              const n = NOTE_HI - r, key = inKey(n, projectKey, projectMinor), root = projectKey != null && n % 12 === projectKey;
              return <div key={n} className="absolute left-0 right-0 pointer-events-none" style={{ top: r * ROW, height: ROW, background: root ? `${track.color}26` : key ? `${track.color}12` : isBlack(n) ? '#0B0812' : '#120D1C', borderBottom: `1px solid ${n % 12 === 0 ? C.line : C.lineSoft}` }} />;
            })}
            <div aria-hidden="true" className="absolute inset-0 pointer-events-none" style={{
              backgroundImage: `linear-gradient(to right, #5A4B7C 1px, transparent 1px), linear-gradient(to right, ${C.line} 1px, transparent 1px), linear-gradient(to right, ${C.lineSoft} 1px, transparent 1px)`,
              backgroundSize: `${ppb}px 100%, ${ppb / 4}px 100%, ${snapPx}px 100%`,
            }} />
            {/* Bar numbers, which stay at the top while the notes scroll */}
            <div aria-hidden="true" className="sticky top-0 h-0 z-[13] pointer-events-none">
              {Array.from({ length: inst.bars }, (_, b) => <span key={b} className="absolute top-0.5 px-0.5 rounded-sm text-[10px] font-mono leading-none" style={{ left: b * ppb + 3, color: C.dim, background: 'rgba(7,5,12,0.7)' }}>{b + 1}</span>)}
            </div>
            {inst.notes.map((x, i) => {
              const picked = sel.includes(i);
              return (
                <div key={i} role="button" tabIndex={0} data-note={i} aria-label={noteText(x)} aria-pressed={picked} title={`${noteText(x)}. Drag to move, drag the right edge to stretch, double-click to remove.`}
                  className="absolute rounded-[3px] outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
                  style={{ left: x.t * px, top: (NOTE_HI - x.n) * ROW + 1, width: Math.max(4, x.len * px - 1), height: ROW - 2, background: track.color, opacity: 0.45 + 0.55 * x.v, border: `1px solid ${picked ? '#fff' : 'rgba(0,0,0,0.45)'}`, boxShadow: picked ? '0 0 0 1px #fff' : undefined, cursor: 'grab', touchAction: 'none', zIndex: picked ? 11 : 10 }}
                  onPointerDown={e => noteDown(i, e)} onFocus={() => setSel(s => (s.includes(i) ? s : [i]))}
                  onDoubleClick={e => { e.stopPropagation(); remove([i]); }} onContextMenu={e => { e.preventDefault(); e.stopPropagation(); remove([i]); }}>
                  {x.len * px > 34 && <span className="absolute left-1 top-0 text-[9px] font-bold leading-none pointer-events-none" style={{ color: '#08050E', lineHeight: `${ROW - 2}px` }}>{noteName(x.n)}</span>}
                  <span aria-hidden="true" className="absolute right-0 top-0 bottom-0 w-[6px]" style={{ cursor: 'ew-resize' }} />
                </div>
              );
            })}
            <div ref={head} aria-hidden="true" data-piano-head="" className="absolute top-0 bottom-0 left-0 w-px pointer-events-none z-[12]" style={{ background: '#fff', opacity: 0 }} />
            {!inst.notes.length && <p className="sticky left-16 top-3 inline-block text-xs pointer-events-none px-2 py-1 rounded" style={{ color: C.dim, background: 'rgba(7,5,12,0.8)' }}>{compact ? 'Tap the grid to add a note.' : 'Click the grid to add a note, or switch on Rec keys and play it in on A W S E D F…'}</p>}
          </div>
        </div>
      </div>
    </div>
  );
}
