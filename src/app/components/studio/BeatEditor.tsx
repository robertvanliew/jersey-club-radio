// The Studio's beat editor: a step grid with per-hit velocity, triplet beats and a velocity
// lane, plus each drum's mute, solo, volume, pan and sound. The pattern is 1, 2, 4 or 8 bars
// long (two are shown at a time) and repeats wherever the Beat track has clips; its length
// is its own and never changes the length of the song.
import { useRef, useState } from 'react';
import { Upload, RotateCcw, FileMusic, SlidersVertical } from 'lucide-react';
import {
  LANES, TRIP, LANE_LABEL, LANE_COLOR, PRESETS, MIDI_PATTERNS, DEFAULT_VEL, ACCENT_VEL, GHOST_VEL, PATTERN_BARS,
  clonePattern, emptyPattern, patternBars, tripOf, toggleTrip, setTrip, hasBuiltIn, events,
  type Lane, type Pattern,
} from '../../lib/studio';
import { C, Knob, Toggle, clamp, toolBtn, toolStyle } from './ui';

type Addr = { b: number; k: number; trip: boolean };
const cellOf = (p: Pattern, lane: Lane, a: Addr) => (a.trip ? tripOf(p, lane, a.b)?.[a.k] ?? 0 : p[lane][a.b * 4 + a.k]);
const withCell = (p: Pattern, lane: Lane, a: Addr, v: number) => {
  if (a.trip) return setTrip(p, lane, a.b, a.k, v);
  const n = clonePattern(p); n[lane][a.b * 4 + a.k] = v; return n;
};
const cellName = (lane: Lane, a: Addr) => (a.trip ? `${LANE_LABEL[lane]} beat ${a.b + 1} triplet ${a.k + 1}` : `${LANE_LABEL[lane]} step ${a.b * 4 + a.k + 1}`);
const HEAD = 260;
/** Lane names as text: the two darkest lane colours are lifted a step so they stay readable at this size */
const LANE_TEXT: Partial<Record<Lane, string>> = { kick: '#FF5CAD', hat: '#9C93FF' };

export function BeatEditor(props: {
  pattern: Pattern; setPattern: (fn: (p: Pattern) => Pattern) => void; checkpoint: () => void; setHint: (t: string) => void;
  selected: Lane; setSelected: (l: Lane) => void; step: number;
  samples: Partial<Record<Lane, { name: string; from: 'kit' | 'yours' }>>;
  laneVol: Record<Lane, number>; setLaneVol: (fn: (x: Record<Lane, number>) => Record<Lane, number>) => void;
  lanePan: Record<Lane, number>; setLanePan: (fn: (x: Record<Lane, number>) => Record<Lane, number>) => void;
  laneMute: Record<Lane, boolean>; setLaneMute: (fn: (x: Record<Lane, boolean>) => Record<Lane, boolean>) => void;
  laneSolo: Record<Lane, boolean>; setLaneSolo: (fn: (x: Record<Lane, boolean>) => Record<Lane, boolean>) => void;
  controls?: React.ReactNode;
  onAudition: (l: Lane) => void; onLoadSound: (l: Lane, f?: File) => void; onResetSound: (l: Lane) => void; onLoadPreset: (id: string) => void;
  /** Make the pattern this many bars long */
  onResize: (bars: number) => void;
  /** Replace the pattern with one read from MIDI files (one per drum, or one with drum-map notes) */
  onImportMidi: (files: File[]) => void;
  /** Open a drum's own EQ in the Mixer, and which drums have one doing something */
  onEq?: (l: Lane) => void; laneEqOn?: Partial<Record<Lane, boolean>>;
  /** Phones: one drum at a time, its two bars as big touch cells */
  compact?: boolean;
}) {
  const { pattern, setPattern, checkpoint, setHint, selected, setSelected, step, samples } = props;
  const setCell = (lane: Lane, a: Addr, v: number) => setPattern(p => withCell(p, lane, a, v));
  const drag = useRef<{ lane: Lane; a: Addr; y: number; from: number; moved: boolean; wasOn: boolean } | null>(null);
  const anySolo = LANES.some(l => props.laneSolo[l]);
  // Two bars on screen at a time; longer patterns page through theirs
  const pb = patternBars(pattern), pages = Math.ceil(pb / 2);
  const [page, setPage] = useState(0);
  const pg = Math.min(page, pages - 1), from = pg * 8, to = Math.min(pb * 4, from + 8), cols = (to - from) * 4;

  const toggleBeat = (lane: Lane, b: number) => {
    checkpoint(); setSelected(lane);
    const toTrip = !tripOf(pattern, lane, b);
    setPattern(p => toggleTrip(p, lane, b));
    setHint(`${LANE_LABEL[lane]} beat ${b + 1}: ${toTrip ? 'three triplets' : 'four 16ths'}`);
  };
  const onDown = (lane: Lane, a: Addr, ev: React.PointerEvent) => {
    if (ev.button === 2) return; // right-click switches triplets
    (ev.target as HTMLElement).setPointerCapture(ev.pointerId);
    checkpoint(); setSelected(lane);
    const cur = cellOf(pattern, lane, a), v = cur || (ev.shiftKey ? ACCENT_VEL : ev.altKey ? GHOST_VEL : DEFAULT_VEL);
    if (!cur) setCell(lane, a, v);
    drag.current = { lane, a, y: ev.clientY, from: v, moved: false, wasOn: !!cur };
    setHint(`${cellName(lane, a)}: velocity ${v}`);
  };
  const onMove = (ev: React.PointerEvent) => {
    const d = drag.current; if (!d) return;
    const dy = d.y - ev.clientY;
    if (Math.abs(dy) > 3) d.moved = true;
    if (d.moved) { const v = clamp(Math.round(d.from + dy * 1.4), 1, 127); setCell(d.lane, d.a, v); setHint(`${cellName(d.lane, d.a)}: velocity ${v}`); }
  };
  const onUp = () => { const d = drag.current; drag.current = null; if (d && d.wasOn && !d.moved) setCell(d.lane, d.a, 0); };
  const onKey = (lane: Lane, a: Addr, ev: React.KeyboardEvent) => {
    if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
      ev.preventDefault(); checkpoint();
      setCell(lane, a, clamp((cellOf(pattern, lane, a) || DEFAULT_VEL) + (ev.key === 'ArrowUp' ? 8 : -8), 1, 127));
    }
    if (ev.key === 't' || ev.key === 'T') { ev.preventDefault(); toggleBeat(lane, a.b); }
  };

  const velBox = useRef<HTMLDivElement>(null);
  const paintVel = (ev: React.PointerEvent) => {
    const r = velBox.current!.getBoundingClientRect();
    const at = from * 4 + clamp(((ev.clientX - r.left) / r.width) * cols, 0, cols - 0.001), b = Math.floor(at / 4), trip = !!tripOf(pattern, selected, b);
    const a: Addr = trip ? { b, k: clamp(Math.floor((at - b * 4) / TRIP), 0, 2), trip } : { b, k: Math.floor(at) % 4, trip };
    if (!cellOf(pattern, selected, a)) return;
    const v = clamp(Math.round((1 - (ev.clientY - r.top) / r.height) * 127), 1, 127);
    setCell(selected, a, v); setHint(`${cellName(selected, a)}: velocity ${v}`);
  };

  const cell = (lane: Lane, a: Addr, v: number, ml = 0) => {
    const lit = step >= 0 && Math.floor(step / 4) === a.b && (a.trip ? Math.min(2, Math.floor((step % 4) / TRIP)) : step % 4) === a.k;
    return (
      <button key={`${a.b}${a.trip ? 't' : 's'}${a.k}`}
        onPointerDown={e => onDown(lane, a, e)} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
        onContextMenu={e => { e.preventDefault(); toggleBeat(lane, a.b); }} onKeyDown={e => onKey(lane, a, e)}
        onClick={e => { if (e.detail === 0) { checkpoint(); setCell(lane, a, v ? 0 : DEFAULT_VEL); } }}
        aria-label={`${cellName(lane, a)}${v ? `, velocity ${v}` : ', off'}`} aria-pressed={!!v}
        className={`relative ${props.compact ? 'h-12 rounded-md' : 'h-8 rounded-[3px]'} overflow-hidden`}
        style={{
          background: a.trip ? '#2C2040' : a.b % 2 ? '#1A1426' : '#261E37',
          boxShadow: `inset 0 1px 0 rgba(255,255,255,0.05), inset 0 -1px 0 rgba(0,0,0,0.5)${lit ? ', inset 0 0 0 1.5px rgba(255,255,255,0.85)' : ''}`,
          marginLeft: ml,
        }}>
        {v > 0 && <span aria-hidden="true" className="absolute inset-x-[2px] bottom-[2px] rounded-[2px]"
          style={{ height: `calc(${Math.max(16, (v / 127) * 100)}% - 4px)`, background: LANE_COLOR[lane], opacity: 0.4 + 0.6 * (v / 127), boxShadow: `0 0 8px ${LANE_COLOR[lane]}55` }} />}
      </button>
    );
  };
  const beatsOf = (lane: Lane, render: (a: Addr, v: number, ml: number) => React.ReactNode, lo = from, hi = to) =>
    Array.from({ length: hi - lo }, (_, i) => {
      const b = lo + i, t = tripOf(pattern, lane, b), ml = i === 4 && hi - lo === 8 ? 8 : 0; // a gap between the two bars
      if (t) return (
        <div key={`t${b}`} className="grid gap-[3px]" style={{ gridColumn: 'span 4', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', marginLeft: ml }}>
          {t.map((v, k) => render({ b, k, trip: true }, v, 0))}
        </div>
      );
      return [0, 1, 2, 3].map(k => render({ b, k, trip: false }, pattern[lane][b * 4 + k], k === 0 ? ml : 0));
    });
  const grid = { gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` };
  const lengthPicker = (
    <label className="flex items-center gap-1.5 text-[11px] text-[#A99DBF] shrink-0" title="How long the pattern runs before it repeats. A longer pattern gives you room for variety. The song's length doesn't change.">Pattern
      <select value={pb} onChange={e => { props.onResize(Number(e.target.value)); setPage(0); }} aria-label="Pattern length"
        className={`${props.compact ? 'h-8' : 'h-6'} px-1 rounded text-xs text-white`} style={{ background: C.well, border: `1px solid ${C.line}` }}>
        {PATTERN_BARS.map(n => <option key={n} value={n}>{n} bar{n > 1 ? 's' : ''}</option>)}
      </select>
    </label>
  );
  const pager = pages > 1 && (
    <div role="group" aria-label="Which bars of the pattern are shown" className="flex items-center gap-1 shrink-0">
      {Array.from({ length: pages }, (_, i) => {
        const on = pg === i, here = step >= 0 && Math.floor(step / 32) === i;
        return (
          <button key={i} onClick={() => setPage(i)} aria-pressed={on} title={`Show bars ${i * 2 + 1} and ${i * 2 + 2} of the pattern`}
            className={`${props.compact ? 'h-8' : 'h-6'} px-2 rounded text-[11px] font-bold font-mono`}
            style={{ background: on ? C.raisedHover : 'transparent', color: on ? C.text : C.faint, border: `1px solid ${here ? '#fff' : on ? C.lcd : C.line}` }}>{i * 2 + 1}-{i * 2 + 2}</button>
        );
      })}
    </div>
  );

  const importMidi = (
    <label className={`${toolBtn} ${props.compact ? 'h-8' : 'h-6'} cursor-pointer shrink-0`} style={toolStyle} title="Load a drum pattern from MIDI files: one file with drum-map notes, or one file per drum. It replaces the pattern; Undo brings the old one back.">
      <FileMusic className="w-3.5 h-3.5" aria-hidden="true" /> Import MIDI
      <input type="file" accept=".mid,.midi,audio/midi" multiple aria-label="Import MIDI into the beat editor" className="sr-only"
        onChange={e => { if (e.target.files?.length) { props.onImportMidi(Array.from(e.target.files)); setPage(0); } e.target.value = ''; }} />
    </label>
  );

  const presetSelect = (
    <select value="" onChange={e => { if (e.target.value) props.onLoadPreset(e.target.value); }} aria-label="Load a pattern"
      className="h-8 px-1.5 rounded text-xs text-white min-w-0" style={{ background: C.well, border: `1px solid ${C.line}` }}>
      <option value="">Load a pattern…</option>
      <optgroup label="Jersey Club Radio patterns">{MIDI_PATTERNS.map(p => <option key={p.id} value={`midi:${p.id}`}>{p.name} ({p.bpm} BPM)</option>)}</optgroup>
      <optgroup label="Classic kick patterns">{PRESETS.map(pr => <option key={pr.id} value={pr.id}>{pr.name}</option>)}</optgroup>
    </select>
  );

  if (props.compact) {
    const lane = selected, s = samples[lane], col = LANE_COLOR[lane];
    return (
      <div className="p-3 flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {presetSelect}{importMidi}
          <button onClick={() => { checkpoint(); setPattern(() => emptyPattern(pb)); }} className={`${toolBtn} h-8`} style={toolStyle}>Clear</button>
          {lengthPicker}{pager}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">{props.controls}</div>
        {/* Drum chips: pick one, hear it */}
        <div className="flex gap-1.5 overflow-x-auto pb-1 -mx-3 px-3" role="tablist" aria-label="Drums">
          {LANES.map(l => {
            const on = l === lane, audible = !props.laneMute[l] && (!anySolo || props.laneSolo[l]), count = events(pattern).filter(e => e.lane === l).length;
            return (
              <button key={l} role="tab" aria-selected={on} onClick={() => { setSelected(l); props.onAudition(l); }}
                className="h-9 px-3 rounded-full text-xs font-bold shrink-0 flex items-center gap-1.5"
                style={{ background: on ? `${LANE_COLOR[l]}2E` : C.raised, border: `1px solid ${on ? LANE_COLOR[l] : C.line}`, color: on ? '#fff' : C.dim, opacity: audible ? 1 : 0.5 }}>
                <span aria-hidden="true" className="w-2 h-2 rounded-full" style={{ background: LANE_COLOR[l] }} />{LANE_LABEL[l]}
                {count > 0 && <span className="text-[10px] font-mono" style={{ color: LANE_COLOR[l] }}>{count}</span>}
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Toggle on={props.laneMute[lane]} onClick={() => props.setLaneMute(m => ({ ...m, [lane]: !m[lane] }))} label={`Mute ${LANE_LABEL[lane]}`} color={C.hot}>Mute</Toggle>
          <Toggle on={props.laneSolo[lane]} onClick={() => props.setLaneSolo(m => ({ ...m, [lane]: !m[lane] }))} label={`Solo ${LANE_LABEL[lane]}`} color={C.amber}>Solo</Toggle>
          <Knob size={28} value={props.laneVol[lane]} min={0} max={1} reset={0.8} onChange={v => props.setLaneVol(x => ({ ...x, [lane]: v }))} label={`${LANE_LABEL[lane]} volume`} color={col} format={v => `${Math.round(v * 100)}%`} onHint={setHint} />
          <label className={`${toolBtn} h-8 cursor-pointer`} style={toolStyle}>
            <Upload className="w-3.5 h-3.5" aria-hidden="true" /> {s?.from === 'yours' ? s.name : 'Your sound'}
            <input type="file" accept="audio/*,.mid,.midi" className="sr-only" onChange={e => { props.onLoadSound(lane, e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          {s?.from === 'yours' && <button onClick={() => props.onResetSound(lane)} aria-label={`Back to the built-in ${LANE_LABEL[lane]}`} className="w-8 h-8 rounded flex items-center justify-center text-[#A99DBF]" style={toolStyle}><RotateCcw className="w-3.5 h-3.5" aria-hidden="true" /></button>}
          {props.onEq && <button onClick={() => props.onEq!(lane)} aria-label={`EQ for ${LANE_LABEL[lane]}${props.laneEqOn?.[lane] ? ' (on)' : ''}`} title={`${LANE_LABEL[lane]}: its own EQ, in the Mixer`} className={`${toolBtn} h-8`} style={{ ...toolStyle, borderColor: props.laneEqOn?.[lane] ? col : C.line }}>
            <SlidersVertical className="w-3.5 h-3.5" aria-hidden="true" /> EQ{props.laneEqOn?.[lane] && <span aria-hidden="true" className="w-1.5 h-1.5 rounded-sm" style={{ background: col }} />}
          </button>}
        </div>
        {Array.from({ length: (to - from) / 4 }, (_, i) => from / 4 + i).map(bar => (
          <div key={bar} className="flex flex-col gap-1.5">
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-bold text-white w-10">Bar {bar + 1}</span>
              <span className="text-[10px] text-[#8F82A8]">Triplets</span>
              {[0, 1, 2, 3].map(q => {
                const b = bar * 4 + q, on = !!tripOf(pattern, lane, b);
                return <button key={b} onClick={() => toggleBeat(lane, b)} aria-pressed={on} aria-label={`${LANE_LABEL[lane]} beat ${b + 1} triplets`}
                  className="h-7 min-w-7 px-1.5 rounded text-[10px] font-bold" style={{ background: on ? col : 'transparent', color: on ? '#08050E' : C.faint, border: `1px solid ${on ? col : C.line}` }}>{q + 1}</button>;
              })}
            </div>
            {/* two beats per row: 8 columns, a triplet beat spans four */}
            <div className="grid gap-1.5 touch-none" style={{ gridTemplateColumns: 'repeat(8, minmax(0, 1fr))' }}>
              {beatsOf(lane, (a, v) => cell(lane, a, v, 0), bar * 4, bar * 4 + 4)}
            </div>
          </div>
        ))}
        <div>
          <div className="text-[11px] text-[#A99DBF] mb-1"><span className="font-bold" style={{ color: col }}>{LANE_LABEL[lane]}</span> velocity: drag across to shape each hit</div>
          <div ref={velBox} className="relative grid gap-[2px] h-20 touch-none rounded" style={{ ...grid, background: C.well }}
            onPointerDown={e => { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); checkpoint(); paintVel(e); }}
            onPointerMove={e => { if (e.buttons) paintVel(e); }} role="group" aria-label={`${LANE_LABEL[lane]} velocity`}>
            {beatsOf(lane, (a, v) => (
              <div key={`${a.b}${a.trip ? 't' : 's'}${a.k}`} className="relative">
                {v > 0 && <span aria-hidden="true" className="absolute inset-x-[1px] bottom-0 rounded-t-sm" style={{ height: `${(v / 127) * 100}%`, background: col, opacity: 0.85 }} />}
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-w-[1000px]">
      <div className="flex items-center gap-2 px-3 h-9" style={{ borderBottom: `1px solid ${C.lineSoft}` }}>
        <select value="" onChange={e => { if (e.target.value) props.onLoadPreset(e.target.value); }} aria-label="Load a pattern"
          className="h-6 px-1.5 rounded text-xs text-white" style={{ background: C.well, border: `1px solid ${C.line}` }}>
          <option value="">Load a pattern…</option>
          <optgroup label="Jersey Club Radio patterns">{MIDI_PATTERNS.map(p => <option key={p.id} value={`midi:${p.id}`}>{p.name} ({p.bpm} BPM)</option>)}</optgroup>
          <optgroup label="Classic kick patterns">{PRESETS.map(pr => <option key={pr.id} value={pr.id}>{pr.name}</option>)}</optgroup>
        </select>
        {importMidi}
        <button onClick={() => { checkpoint(); setPattern(() => emptyPattern(pb)); }} className={`${toolBtn} h-6`} style={toolStyle}>Clear steps</button>
        {lengthPicker}{pager}
        <div className="flex items-center gap-3 ml-3">{props.controls}</div>
        <span className="ml-auto text-[11px] text-[#8F82A8] truncate">Repeats wherever the Beat track has clips. Drop a sound on a drum to replace it.</span>
      </div>

      {/* Beat ruler with triplet switches for the selected drum */}
      <div className="flex items-end h-7 px-3">
        <div style={{ width: HEAD }} className="shrink-0 pb-1 text-[10px] text-[#8F82A8]">Triplets for <span className="font-bold" style={{ color: LANE_COLOR[selected] }}>{LANE_LABEL[selected]}</span></div>
        <div className="grid flex-1 gap-[3px] text-[10px] font-mono text-[#8F82A8]" style={grid}>
          {Array.from({ length: to - from }, (_, i) => from + i).map(b => {
            const on = !!tripOf(pattern, selected, b);
            return (
              <div key={b} className="flex items-center gap-1.5" style={{ gridColumn: 'span 4', marginLeft: b - from === 4 ? 8 : 0, borderLeft: `1px solid ${C.line}` }}>
                <span className="pl-0.5" aria-hidden="true" style={{ color: b % 4 === 0 ? C.text : undefined }}>{b % 4 === 0 ? b / 4 + 1 : `${Math.floor(b / 4) + 1}.${(b % 4) + 1}`}</span>
                <button onClick={() => toggleBeat(selected, b)} aria-pressed={on} aria-label={`${LANE_LABEL[selected]} beat ${b + 1} triplets`}
                  title={on ? 'Back to four 16ths' : 'Split this beat into three triplets'} className="h-4 px-1 rounded text-[9px] font-bold leading-none"
                  style={{ background: on ? LANE_COLOR[selected] : 'transparent', color: on ? '#08050E' : C.faint, border: `1px solid ${on ? LANE_COLOR[selected] : C.line}` }}>3</button>
              </div>
            );
          })}
        </div>
        <div className="w-3 shrink-0" />
      </div>

      <div className="px-3 pb-2 pt-1">
        {LANES.map(lane => {
          const s = samples[lane], silent = !s && !hasBuiltIn(lane), audible = !props.laneMute[lane] && (!anySolo || props.laneSolo[lane]);
          const flash = step >= 0 && events(pattern).some(e => e.lane === lane && Math.floor(e.at) === step);
          return (
            <div key={lane} className="flex items-center mb-[3px]"
              onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
              onDrop={e => { e.preventDefault(); e.stopPropagation(); props.onLoadSound(lane, e.dataTransfer.files[0]); }}>
              <div className="shrink-0 flex items-center gap-1.5 pr-2 h-8" style={{ width: HEAD }}>
                <span aria-hidden="true" className="w-1.5 h-6 rounded-sm shrink-0" style={{ background: flash ? '#fff' : LANE_COLOR[lane], opacity: audible ? 1 : 0.3 }} />
                <Toggle on={props.laneMute[lane]} onClick={() => props.setLaneMute(m => ({ ...m, [lane]: !m[lane] }))} label={`Mute ${LANE_LABEL[lane]}`} color={C.hot}>M</Toggle>
                <Toggle on={props.laneSolo[lane]} onClick={() => props.setLaneSolo(m => ({ ...m, [lane]: !m[lane] }))} label={`Solo ${LANE_LABEL[lane]}`} color={C.amber}>S</Toggle>
                <Knob size={24} value={props.laneVol[lane]} min={0} max={1} reset={0.8} onChange={v => props.setLaneVol(x => ({ ...x, [lane]: v }))} label={`${LANE_LABEL[lane]} volume`} color={LANE_COLOR[lane]} format={v => `${Math.round(v * 100)}%`} onHint={setHint} />
                <Knob size={24} bipolar value={props.lanePan[lane]} min={-1} max={1} reset={0} onChange={v => props.setLanePan(x => ({ ...x, [lane]: Math.abs(v) < 0.04 ? 0 : v }))} label={`${LANE_LABEL[lane]} pan`} color="#8FA8FF" format={v => (Math.abs(v) < 0.04 ? 'centre' : `${Math.round(Math.abs(v) * 100)}% ${v < 0 ? 'left' : 'right'}`)} onHint={setHint} />
                <button onClick={() => { setSelected(lane); props.onAudition(lane); }} aria-pressed={selected === lane}
                  className="flex-1 min-w-0 h-7 px-2 rounded text-left"
                  style={{ background: selected === lane ? C.raisedHover : C.raised, border: `1px solid ${selected === lane ? LANE_COLOR[lane] : C.line}` }}
                  title={`${LANE_LABEL[lane]}${s ? `: ${s.name}` : ''}. Click to hear it and edit its velocity and triplets.`}>
                  <span className="block text-[11px] font-bold leading-tight truncate" style={{ color: LANE_TEXT[lane] ?? LANE_COLOR[lane] }}>{LANE_LABEL[lane]}</span>
                  <span className="block text-[10px] leading-tight text-[#8F82A8] truncate">{s ? (s.from === 'yours' ? s.name : 'Kit sample') : silent ? 'Empty: load a sound' : 'Built-in synth'}</span>
                </button>
                {props.onEq && (
                  <button onClick={() => props.onEq!(lane)} aria-label={`EQ for ${LANE_LABEL[lane]}${props.laneEqOn?.[lane] ? ' (on)' : ''}`} title={`${LANE_LABEL[lane]}: its own EQ, in the Mixer${props.laneEqOn?.[lane] ? ' (on)' : ''}`}
                    className="w-6 h-6 shrink-0 rounded flex items-center justify-center text-[#A99DBF] hover:text-white relative" style={{ ...toolStyle, borderColor: props.laneEqOn?.[lane] ? LANE_COLOR[lane] : C.line }}>
                    <SlidersVertical className="w-3 h-3" aria-hidden="true" />
                    {props.laneEqOn?.[lane] && <span aria-hidden="true" className="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-sm" style={{ background: LANE_COLOR[lane] }} />}
                  </button>
                )}
                <label className="w-6 h-6 shrink-0 rounded flex items-center justify-center text-[#A99DBF] hover:text-white cursor-pointer" style={toolStyle} title={`Load your own ${LANE_LABEL[lane].toLowerCase()} sound`}>
                  <Upload className="w-3 h-3" aria-hidden="true" /><span className="sr-only">Load your own {LANE_LABEL[lane]} sound</span>
                  <input type="file" accept="audio/*,.mid,.midi" className="sr-only" onChange={e => { props.onLoadSound(lane, e.target.files?.[0]); e.target.value = ''; }} />
                </label>
                {s?.from === 'yours' && (
                  <button onClick={() => props.onResetSound(lane)} aria-label={`Back to the built-in ${LANE_LABEL[lane]}`} title="Back to the built-in sound" className="w-6 h-6 shrink-0 rounded flex items-center justify-center text-[#A99DBF] hover:text-white" style={toolStyle}>
                    <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  </button>
                )}
              </div>
              <div className="grid gap-[3px] flex-1 touch-none" style={{ ...grid, opacity: audible && !silent ? 1 : 0.4 }}>
                {beatsOf(lane, (a, v, ml) => cell(lane, a, v, ml))}
              </div>
              <div className="w-3 shrink-0" />
            </div>
          );
        })}
      </div>

      <div className="flex px-3 pt-2 pb-3" style={{ background: C.well, borderTop: `1px solid ${C.lineSoft}` }}>
        <div className="shrink-0 pr-3 text-[11px] text-[#A99DBF]" style={{ width: HEAD }}>
          <span className="font-bold" style={{ color: LANE_COLOR[selected] }}>{LANE_LABEL[selected]}</span> velocity
          <span className="block text-[10px] text-[#8F82A8] mt-1 leading-snug">Drag across the stems to shape how hard each hit lands. Right-click a beat (or press T) for triplets.</span>
        </div>
        <div ref={velBox} className="relative grid gap-[3px] flex-1 h-20 touch-none cursor-ns-resize" style={grid}
          onPointerDown={e => { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); checkpoint(); paintVel(e); }}
          onPointerMove={e => { if (e.buttons) paintVel(e); }} role="group" aria-label={`${LANE_LABEL[selected]} velocity. With a keyboard, focus a step above and use the up and down arrows.`}>
          {[0.25, 0.5, 0.75].map(f => <span key={f} aria-hidden="true" className="absolute inset-x-0 h-px pointer-events-none" style={{ bottom: `${f * 100}%`, background: C.lineSoft }} />)}
          {beatsOf(selected, (a, v, ml) => (
            <div key={`${a.b}${a.trip ? 't' : 's'}${a.k}`} className="relative" style={{ marginLeft: ml }}>
              {v > 0 && <>
                <span aria-hidden="true" className="absolute left-1/2 -ml-px bottom-0 w-[2px]" style={{ height: `${(v / 127) * 100}%`, background: LANE_COLOR[selected] }} />
                <span aria-hidden="true" className="absolute left-1/2 w-2.5 h-2.5 -ml-[5px] -mb-[5px] rounded-full" style={{ bottom: `${(v / 127) * 100}%`, background: LANE_COLOR[selected], boxShadow: `0 0 0 2px ${C.well}` }} />
              </>}
            </div>
          ))}
        </div>
        <div className="w-3 shrink-0" />
      </div>
    </div>
  );
}
