// The Chops tab: a sample sliced onto 16 pads, a zoomed view where the slice points can be dragged,
// and a 2-bar chop pattern with stutters. Pads play from the keyboard (1-4, Q-R, A-F, Z-V).
import { useEffect, useMemo, useRef, useState } from 'react';
import { Scissors, Upload, Circle, Wand2, Trash2, FlipHorizontal2, Grid2x2Check } from 'lucide-react';
import { C, Toggle, clamp, toolBtn, toolStyle } from './ui';
import { Dial } from './EqPanel';
import {
  PADS, PAD_KEYS, PAD_COLORS, PAD_ATK, PAD_REL, PAD_SNAPS, CHOP_STEPS, sliceOf, windowPeaks, defaultWindow, newPad, starterChops, emptyChops, quantizeSteps,
  type ChopKit, type ChopStep, type ChopMode, type Pad,
} from '../../lib/chops';
import { NOTE_NAMES, camelot, keyLabel } from '../../lib/key';

// Attack and release knobs: most of the travel is on the short times, where the ear hears the difference
const fadeKnob = (max: number) => ({ to: (x: number) => max * x ** 3, from: (s: number) => Math.cbrt(clamp(s / max, 0, 1)) });
const ATK_KNOB = fadeKnob(PAD_ATK), REL_KNOB = fadeKnob(PAD_REL);
const fadeText = (s: number) => (s < 0.0005 ? 'off' : s < 1 ? `${Math.round(s * 1000)} ms` : `${s.toFixed(2)} s`);
const MODES: [ChopMode, string][] = [['transients', 'By word'], ['1/8', 'Every 8th'], ['1/4', 'Every beat'], ['1/16', 'Every 16th']];
const WINDOWS = [1, 2, 4, 8];

/** Peaks drawn as a mirrored bar waveform on a canvas that fills its box */
function Peaks({ peaks, color, className = 'absolute inset-0 w-full h-full' }: { peaks: number[]; color: string; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    const w = (c.width = Math.max(1, c.clientWidth * devicePixelRatio)), h = (c.height = Math.max(1, c.clientHeight * devicePixelRatio)), g = c.getContext('2d')!;
    g.clearRect(0, 0, w, h); g.fillStyle = color;
    const top = Math.max(1e-6, ...peaks), bw = w / Math.max(1, peaks.length);
    peaks.forEach((p, i) => { const ph = Math.max(1, (p / top) * h * 0.9); g.fillRect(i * bw, (h - ph) / 2, Math.max(1, bw - 0.6), ph); });
  });
  return <canvas ref={ref} aria-hidden="true" className={className} />;
}

export function ChopPanel(p: {
  kit: ChopKit | null; buffer: AudioBuffer | null; srcBpm: number;
  sources: { id: string; name: string; bpm: number; buffer: AudioBuffer }[];
  steps: ChopStep[]; setSteps: (fn: (s: ChopStep[]) => ChopStep[]) => void; checkpoint: () => void; step: number;
  selected: number; setSelected: (i: number) => void; padRec: boolean; setPadRec: (v: boolean) => void; playing: boolean;
  /** The grid pads are recorded and quantized to, in 16th steps */
  snap: number; setSnap: (q: number) => void;
  registerPad: (i: number, el: HTMLElement | null) => void; onPad: (i: number) => void;
  onChop: (srcId: string, mode: ChopMode, count: number, win: { from: number; to: number }) => void;
  setKit: (fn: (k: ChopKit) => ChopKit) => void; onDropFiles: (files: File[]) => void; onHint: (t: string) => void;
  /** Phones: pads on top, everything stacked, the pattern in two rows */
  compact?: boolean;
  /** The track highlighted in the song: the sampler shows that one, so the two stay in sync */
  focusId?: string | null;
}) {
  const { kit, buffer, steps } = p;
  const [srcId, setSrcId] = useState(kit?.srcId ?? p.sources[0]?.id ?? '');
  const [mode, setMode] = useState<ChopMode>('transients');
  const [count, setCount] = useState(16);
  const [winBars, setWinBars] = useState(4);
  const [drop, setDrop] = useState(false);
  const [stutter, setStutter] = useState(false); // touch: taps on a filled step cycle its stutter
  const src = p.sources.find(s => s.id === srcId) ?? null;
  // The slice view shows the pads' own slices only while their sample is the one on screen; for any
  // other track it shows that track, ready to chop
  const view = kit && buffer && kit.srcId === srcId ? kit : null;
  const shown = view && buffer ? { buf: buffer, bpm: p.srcBpm } : src ? { buf: src.buffer, bpm: src.bpm } : null;
  const data = useMemo(() => shown?.buf.getChannelData(0) ?? null, [shown?.buf]);
  useEffect(() => { if (kit) setSrcId(kit.srcId); }, [kit?.srcId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (p.focusId && p.sources.some(s => s.id === p.focusId)) setSrcId(p.focusId); }, [p.focusId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!p.sources.some(s => s.id === srcId) && p.sources[0]) setSrcId(p.sources[0].id); }, [p.sources, srcId]);

  // The window being chopped: the kit's own range, or a default from the first sound
  const [win, setWin] = useState<{ from: number; to: number } | null>(null);
  useEffect(() => {
    if (view) { setWin({ from: view.marks[0] ?? 0, to: view.end }); return; }
    if (shown && data) setWin(defaultWindow(data, shown.buf.sampleRate, shown.buf.duration, shown.bpm));
  }, [kit?.srcId, kit?.end, srcId]); // eslint-disable-line react-hooks/exhaustive-deps
  const winLen = (bars: number) => (shown?.bpm ? (60 / shown.bpm) * 4 * bars : bars * 2);

  const overview = useMemo(() => (data && shown ? windowPeaks(data, shown.buf.sampleRate, 0, shown.buf.duration, 360) : []), [data, shown?.buf]);
  const detail = useMemo(() => (data && shown && win ? windowPeaks(data, shown.buf.sampleRate, win.from, win.to, 520) : []), [data, shown?.buf, win?.from, win?.to]);
  const minis = useMemo(() => (kit && data && buffer ? kit.marks.map((_, i) => { const s = sliceOf(kit, i); return windowPeaks(data, buffer.sampleRate, s.start, s.end, 28); }) : []), [kit?.marks, kit?.end, data, buffer]);

  // ── Dragging: the window on the overview, slice points in the zoomed view ──
  const ovRef = useRef<HTMLDivElement>(null), detRef = useRef<HTMLDivElement>(null);
  const follow = (move: (e: PointerEvent) => void, up?: () => void) => {
    const mv = (e: PointerEvent) => move(e), done = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', done); up?.(); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', done);
  };
  const ovDown = (e: React.PointerEvent) => {
    if (!shown || !win || !ovRef.current) return;
    e.preventDefault();
    const r = ovRef.current.getBoundingClientRect(), dur = shown.buf.duration, len = win.to - win.from;
    const at = (x: number) => clamp(((x - r.left) / r.width) * dur - len / 2, 0, Math.max(0, dur - len));
    const set = (x: number) => { const f = at(x); setWin({ from: +f.toFixed(4), to: +Math.min(dur, f + len).toFixed(4) }); };
    set(e.clientX); follow(m => set(m.clientX), () => p.onHint('Window moved. Press Chop to slice this part.'));
  };
  const timeAt = (x: number) => { const r = detRef.current!.getBoundingClientRect(); return win!.from + clamp((x - r.left) / r.width, 0, 1) * (win!.to - win!.from); };
  const markDown = (i: number, e: React.PointerEvent) => {
    if (!kit || !view) return;
    e.preventDefault(); e.stopPropagation(); p.setSelected(i);
    follow(m => {
      const t = timeAt(m.clientX);
      p.setKit(k => {
        const lo = i > 0 ? k.marks[i - 1] + 0.02 : 0, hi = (k.marks[i + 1] ?? k.end) - 0.02, marks = [...k.marks];
        marks[i] = +clamp(t, lo, hi).toFixed(4); return { ...k, marks };
      });
    }, () => p.onHint(`Pad ${i + 1} now starts at ${kit.marks[i].toFixed(3)} s. Double-click a slice point to remove it.`));
  };
  const detDown = (e: React.PointerEvent) => {
    if (!kit || !view || !win) return;
    const t = timeAt(e.clientX), i = kit.marks.findIndex((m, k) => t >= m && t < (kit.marks[k + 1] ?? kit.end));
    if (i >= 0) { p.onPad(i); p.setSelected(i); }
  };
  const addMark = (e: React.MouseEvent) => {
    if (!kit || !view || !win) return;
    if (kit.marks.length >= PADS) { p.onHint('All 16 pads are in use. Double-click a slice point to free one.'); return; }
    const t = +timeAt(e.clientX).toFixed(4);
    if (t <= kit.marks[0] || t >= kit.end) return;
    p.setKit(k => { const marks = [...k.marks, t].sort((a, b) => a - b), at = marks.indexOf(t), pads = [...k.pads]; pads.splice(at, 0, newPad()); return { ...k, marks, pads }; });
    p.onHint('Slice point added. Pads after it moved up one.');
  };
  const removeMark = (i: number, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!kit || kit.marks.length <= 1) return;
    p.setKit(k => ({ ...k, marks: k.marks.filter((_, j) => j !== i), pads: k.pads.filter((_, j) => j !== i) }));
    p.setSteps(s => s.map(x => (!x ? x : x.pad === i ? null : x.pad > i ? { ...x, pad: x.pad - 1 } : x)));
    p.onHint(`Slice point removed. Pad ${i} now runs on to the next one.`);
  };

  // ── Pattern ──
  const cellDown = (i: number, e: React.PointerEvent) => {
    if (!kit) return;
    e.preventDefault(); p.checkpoint();
    if (e.button === 2 || (stutter && steps[i])) {
      p.setSteps(s => { const x = s[i]; if (!x) return s; const n = [...s]; n[i] = { ...x, rat: (x.rat % 4) + 1 as 1 | 2 | 3 | 4 }; return n; });
      return;
    }
    p.setSteps(s => { const n = [...s], x = n[i]; n[i] = x && x.pad === p.selected ? null : { pad: p.selected, rat: x?.rat ?? 1 }; return n; });
  };

  const pad = (i: number) => {
    const live = !!kit && i < kit.marks.length, col = PAD_COLORS[i], on = p.selected === i;
    return (
      <button key={i} type="button" onPointerDown={e => { e.preventDefault(); (e.currentTarget.parentElement as HTMLElement)?.focus(); if (live) { p.onPad(i); p.setSelected(i); } else p.onHint(kit ? 'This pad is empty. Double-click in the slice view to add a slice point.' : 'Chop a sample first.'); }}
        aria-label={`Pad ${i + 1}${live ? '' : ', empty'} (key ${PAD_KEYS[i].toUpperCase()})`} aria-pressed={on}
        className={`relative ${p.compact ? 'aspect-[4/3]' : 'aspect-square'} rounded-md overflow-hidden text-left select-none`}
        style={{
          background: live ? `linear-gradient(180deg, ${col}2E, ${col}12)` : C.well,
          border: `1px solid ${on ? '#fff' : live ? `${col}88` : C.lineSoft}`,
          boxShadow: live ? `inset 0 1px 0 ${col}44, 0 2px 0 #000` : 'inset 0 1px 3px rgba(0,0,0,0.6)',
        }}>
        {live && minis[i] && <div className="absolute inset-x-1.5 top-5 bottom-5 opacity-80"><Peaks peaks={minis[i]} color={col} /></div>}
        <span className="absolute top-1 left-1.5 text-[10px] font-bold font-mono" style={{ color: live ? col : C.faint }}>{i + 1}</span>
        <span className="absolute bottom-1 right-1.5 text-[10px] font-mono" style={{ color: live ? '#ECE6F7CC' : '#7A6F90' }}>{PAD_KEYS[i].toUpperCase()}</span>
        {live && kit.pads[i]?.rev && <span className="absolute top-1 right-1.5 text-[9px] font-bold" style={{ color: col }}>rev</span>}
        <span ref={el => p.registerPad(i, el)} aria-hidden="true" className="absolute inset-0 pointer-events-none" style={{ background: `radial-gradient(circle at 50% 55%, ${col}, ${col}55 60%, transparent 80%)`, opacity: 0 }} />
      </button>
    );
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const i = PAD_KEYS.indexOf(e.key.toLowerCase());
    if (i < 0) return;
    e.preventDefault(); e.stopPropagation();
    if (kit && i < kit.marks.length) { p.onPad(i); p.setSelected(i); }
  };

  const sel: Pad = kit?.pads[p.selected] ?? newPad();
  const setPad = (patch: Partial<Pad>) => p.setKit(k => { const pads = [...k.pads]; while (pads.length <= p.selected) pads.push(newPad()); pads[p.selected] = { ...pads[p.selected], ...patch }; return { ...k, pads }; });
  const snapName = PAD_SNAPS.find(([q]) => q === p.snap)?.[1] ?? '1/16';
  const quantizePattern = () => {
    const q = quantizeSteps(p.steps, p.snap);
    if (!p.steps.some(Boolean)) { p.onHint('The chop pattern is empty: there is nothing to quantize yet.'); return; }
    if (!q.moved && !q.lost) { p.onHint(`Every chop is already on the ${snapName} grid. (The pattern itself is a 1/16 grid: pick 1/8 or 1/4 to tighten it further.)`); return; }
    p.checkpoint(); p.setSteps(() => q.steps);
    p.onHint(`${q.moved} ${q.moved === 1 ? 'chop' : 'chops'} moved onto the ${snapName} grid${q.lost ? `, and ${q.lost} that landed on a step already taken ${q.lost === 1 ? 'was' : 'were'} dropped` : ''}. Undo puts the pattern back.`);
  };
  const field = 'h-7 px-2 rounded text-xs text-white';
  const fieldStyle = { background: C.well, border: `1px solid ${C.line}` };
  const chop = () => {
    if (!src || !win) { p.onHint('Add a vocal or sample first: drop it here, or on the timeline.'); return; }
    p.onChop(src.id, mode, count, win);
  };

  return (
    <div data-chops="" tabIndex={0} onKeyDown={onKey} className={`${p.compact ? 'p-3 flex flex-col gap-3' : 'h-full p-3 grid gap-4'} outline-none focus-visible:ring-1 focus-visible:ring-[#3EE6B0]/40`}
      style={p.compact ? undefined : { gridTemplateColumns: '248px minmax(0, 1fr) 252px' }}
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrop(true); } }}
      onDragLeave={e => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDrop(false); }}
      onDrop={e => { e.preventDefault(); setDrop(false); const f = Array.from(e.dataTransfer.files); if (f.length) p.onDropFiles(f); }}>

      {/* Pads */}
      <div className={`grid grid-cols-4 ${p.compact ? 'gap-2 touch-manipulation' : 'gap-1.5'} content-start outline-none`} tabIndex={-1} aria-label="Chop pads">
        {Array.from({ length: PADS }, (_, i) => pad(i))}
      </div>

      {/* Source, slice view, pattern */}
      <div className="min-w-0 flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <label className={`${toolBtn} h-7 cursor-pointer`} style={toolStyle} title="Load an acapella or sample: it's added as a muted track and chopped onto the pads">
            <Upload className="w-3.5 h-3.5" aria-hidden="true" /> Sample
            <input type="file" accept="audio/*" className="sr-only" onChange={e => { if (e.target.files?.length) p.onDropFiles(Array.from(e.target.files)); e.target.value = ''; }} />
          </label>
          <select value={srcId} onChange={e => setSrcId(e.target.value)} aria-label="Sample to chop" className={`${field} max-w-[150px]`} style={fieldStyle}>
            {!p.sources.length && <option value="">No audio yet</option>}
            {p.sources.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select value={mode} onChange={e => setMode(e.target.value as ChopMode)} aria-label="How to slice" className={field} style={fieldStyle}>
            {MODES.map(([m, l]) => <option key={m} value={m}>{l}</option>)}
          </select>
          <select value={count} onChange={e => setCount(Number(e.target.value))} aria-label="Most pads to fill" title="Most pads to fill" className={field} style={fieldStyle}>
            {[4, 8, 12, 16].map(n => <option key={n} value={n}>{n}</option>)}
          </select>
          <label className="flex items-center" title="How much of the sample to chop, from the highlighted window">
            <select value={winBars} aria-label="Window length in bars" className={field} style={fieldStyle}
              onChange={e => { const b = Number(e.target.value); setWinBars(b); if (win && shown) setWin({ from: win.from, to: +Math.min(shown.buf.duration, win.from + winLen(b)).toFixed(4) }); }}>
              {WINDOWS.map(b => <option key={b} value={b}>{b}-bar window</option>)}
            </select>
          </label>
          <button onClick={chop} disabled={!src} className="h-7 px-3 rounded-md text-xs font-bold flex items-center gap-1.5 text-white disabled:opacity-40" style={{ background: C.hot }}>
            <Scissors className="w-3.5 h-3.5" aria-hidden="true" /> Chop
          </button>
        </div>

        {shown ? <>
          {/* Overview: the whole file, the window to chop */}
          <div ref={ovRef} onPointerDown={ovDown} className="relative h-7 rounded cursor-pointer overflow-hidden touch-none" style={{ background: C.well, border: `1px solid ${C.lineSoft}` }} title="The whole sample. Click or drag to move the window you chop from.">
            <Peaks peaks={overview} color="#5A4F70" />
            {win && <div aria-hidden="true" className="absolute top-0 bottom-0 rounded-sm" style={{ left: `${(win.from / shown.buf.duration) * 100}%`, width: `${((win.to - win.from) / shown.buf.duration) * 100}%`, background: 'rgba(62,230,176,0.16)', border: `1px solid ${C.lcd}` }} />}
          </div>
          {/* Zoomed window with slice points */}
          <div ref={detRef} onPointerDown={detDown} onDoubleClick={addMark} className="relative h-[66px] rounded overflow-hidden cursor-pointer touch-none"
            style={{ background: C.well, border: `1px solid ${C.line}` }} title="Click a slice to hear it. Drag a slice point to move it, double-click to add one, double-click a point to remove it.">
            {view && win && view.marks.map((m, i) => {
              const a = (m - win.from) / (win.to - win.from), b = ((view.marks[i + 1] ?? view.end) - win.from) / (win.to - win.from);
              return <div key={`r${i}`} aria-hidden="true" className="absolute top-0 bottom-0" style={{ left: `${a * 100}%`, width: `${Math.max(0, b - a) * 100}%`, background: `${PAD_COLORS[i]}${p.selected === i ? '30' : '14'}` }} />;
            })}
            <Peaks peaks={detail} color={view ? '#ECE6F7' : '#8F82A8'} />
            {view && win && view.marks.map((m, i) => (
              <div key={`m${i}`} onPointerDown={e => markDown(i, e)} onDoubleClick={e => removeMark(i, e)}
                className="absolute top-0 bottom-0 w-3 -ml-1.5 cursor-ew-resize group" style={{ left: `${((m - win.from) / (win.to - win.from)) * 100}%` }}
                role="slider" aria-label={`Pad ${i + 1} start`} aria-valuemin={0} aria-valuemax={shown.buf.duration} aria-valuenow={m} tabIndex={-1}>
                <span className="absolute left-1/2 top-0 bottom-0 w-px" style={{ background: PAD_COLORS[i] }} />
                <span className="absolute left-1/2 top-0 px-1 text-[9px] font-bold font-mono leading-3 rounded-br" style={{ background: PAD_COLORS[i], color: '#07050C' }}>{i + 1}</span>
              </div>
            ))}
            {!view && <span className="absolute inset-0 flex items-center justify-center text-xs text-[#ECE6F7] pointer-events-none text-center px-2" style={{ background: 'rgba(7,5,12,0.45)' }}>Press Chop to slice {src ? src.name : 'this window'} onto the pads{kit ? ` (they hold ${kit.name} now)` : ''}</span>}
          </div>
        </> : (
          <label className={`flex-1 min-h-[110px] rounded-md flex flex-col items-center justify-center gap-1.5 text-center cursor-pointer`} style={{ border: `1px dashed ${drop ? C.lcd : C.line}`, background: drop ? 'rgba(62,230,176,0.06)' : C.well }}>
            <Upload className="w-5 h-5" aria-hidden="true" style={{ color: drop ? C.lcd : C.dim }} />
            <span className="text-sm font-bold text-white">Drop an acapella or any sample</span>
            <span className="text-xs text-[#A99DBF] max-w-sm">It’s added as a track, its tempo is found, and it’s chopped onto the pads with a Jersey pattern ready to play.</span>
            <input type="file" accept="audio/*" className="sr-only" onChange={e => { if (e.target.files?.length) p.onDropFiles(Array.from(e.target.files)); e.target.value = ''; }} />
          </label>
        )}

        {/* The chop pattern: two bars of 16ths */}
        <div className="flex items-stretch gap-2">
          <div className={`flex-1 grid ${p.compact ? 'gap-y-2 gap-x-[3px]' : 'gap-[3px]'}`} style={{ gridTemplateColumns: `repeat(${p.compact ? 16 : CHOP_STEPS}, minmax(0, 1fr))` }} role="group" aria-label="Chop pattern, two bars">
            {steps.map((s, i) => {
              const col = s ? PAD_COLORS[s.pad] : null;
              return (
                <button key={i} type="button" onPointerDown={e => cellDown(i, e)} onContextMenu={e => e.preventDefault()}
                  aria-label={`Step ${i + 1}: ${s ? `pad ${s.pad + 1}${s.rat > 1 ? `, stutter ${s.rat}` : ''}` : 'empty'}`}
                  className="relative h-9 rounded-[3px] overflow-hidden"
                  style={{
                    background: col ? `${col}CC` : i % 4 === 0 ? C.raised : C.well,
                    border: `1px solid ${p.step === i ? '#fff' : col ?? C.lineSoft}`,
                    marginLeft: i % 4 === 0 && i % (p.compact ? 16 : CHOP_STEPS) ? 3 : 0, opacity: kit ? 1 : 0.5,
                  }}>
                  {s && <span className="absolute inset-x-0 top-0.5 text-[9px] font-bold font-mono text-center" style={{ color: '#07050C' }}>{s.pad + 1}</span>}
                  {s && s.rat > 1 && <span aria-hidden="true" className="absolute inset-x-0.5 bottom-0.5 h-1.5 flex gap-px">{Array.from({ length: s.rat }, (_, k) => <span key={k} className="flex-1 rounded-[1px]" style={{ background: '#07050C99' }} />)}</span>}
                  {p.step === i && <span aria-hidden="true" className="absolute inset-0" style={{ background: 'rgba(255,255,255,0.18)' }} />}
                </button>
              );
            })}
          </div>
        </div>
        {/* Pattern tools: record pads in, stutter, the grid, quantize, start over */}
        <div className="flex flex-wrap items-center gap-1.5" data-chop-tools="">
          <Toggle on={p.padRec} onClick={() => p.setPadRec(!p.padRec)} label="Record pads into the pattern while playing" color="#FF3355" title={`While the song plays, pads you hit are written into the pattern, on the nearest ${snapName} step`}>
            <Circle className="w-2.5 h-2.5" aria-hidden="true" fill={p.padRec ? 'currentColor' : 'none'} />Rec pads
          </Toggle>
          <Toggle on={stutter} onClick={() => setStutter(x => !x)} label="Stutter: tapping a filled step repeats it 2, 3 or 4 times" color={C.amber} title="While on, tapping a filled step cycles its stutter (same as right-click)">Stutter</Toggle>
          <select value={p.snap} onChange={e => p.setSnap(Number(e.target.value))} aria-label="Pad grid" title="Grid: where recorded pads land, and where Quantize moves the pattern to" className={`${field} px-1 ml-1`} style={fieldStyle}>
            {PAD_SNAPS.map(([q, l]) => <option key={q} value={q}>{l} grid</option>)}
          </select>
          <button disabled={!kit} onClick={quantizePattern} className={`${toolBtn} h-7`} style={toolStyle} aria-label={`Quantize the chop pattern to ${snapName}`} title={`Move every chop in the pattern onto the ${snapName} grid`}><Grid2x2Check className="w-3.5 h-3.5" aria-hidden="true" /> Quantize</button>
          <button disabled={!kit} onClick={() => { p.checkpoint(); p.setSteps(() => starterChops(kit?.marks.length ?? PADS)); p.onHint('Starter Jersey chop pattern loaded.'); }} className={`${toolBtn} h-7 ml-auto`} style={toolStyle} aria-label="Starter pattern" title="Load a starter Jersey chop pattern"><Wand2 className="w-3.5 h-3.5" aria-hidden="true" /> Starter</button>
          <button disabled={!kit} onClick={() => { p.checkpoint(); p.setSteps(() => emptyChops()); }} className={`${toolBtn} h-7`} style={toolStyle} aria-label="Clear pattern" title="Empty the chop pattern"><Trash2 className="w-3.5 h-3.5" aria-hidden="true" /> Clear</button>
        </div>
        <p className="text-[11px] text-[#8F82A8]">{p.compact ? 'Tap a step to place the selected pad, tap again to clear. Use Stutter to repeat a step 2, 3 or 4 times.' : 'Click a step to place the selected pad, click again to clear. Right-click a step to stutter it 2, 3 or 4 times. Click the panel, then play pads with 1–4, Q–R, A–F, Z–V.'}</p>
      </div>

      {/* Selected pad */}
      <div className="flex flex-col gap-2 min-w-0 rounded-md p-2.5 self-start w-full" data-pad-box="" style={{ background: C.panel, border: `1px solid ${C.line}` }}>
        <div className="flex items-center gap-2">
          <span className="w-6 h-6 rounded text-xs font-bold font-mono flex items-center justify-center" style={{ background: PAD_COLORS[p.selected], color: '#07050C' }}>{p.selected + 1}</span>
          <span className="text-xs font-bold text-white">Pad {p.selected + 1}</span>
          {kit && p.selected < kit.marks.length && <span className="ml-auto text-[10px] font-mono text-[#8F82A8]">{((sliceOf(kit, p.selected).end - sliceOf(kit, p.selected).start) * 1000).toFixed(0)} ms</span>}
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] text-[#A99DBF] w-9">Pitch</span>
          <button disabled={!kit} onClick={() => setPad({ semis: clamp(sel.semis - 1, -12, 12) })} className="h-7 w-7 rounded text-sm hover:text-white disabled:opacity-40" style={toolStyle} aria-label="Pad pitch down a semitone">−</button>
          <span className="w-9 text-center font-mono text-sm tabular-nums" style={{ color: C.lcd }}>{sel.semis > 0 ? `+${sel.semis}` : sel.semis}</span>
          <button disabled={!kit} onClick={() => setPad({ semis: clamp(sel.semis + 1, -12, 12) })} className="h-7 w-7 rounded text-sm hover:text-white disabled:opacity-40" style={toolStyle} aria-label="Pad pitch up a semitone">+</button>
          <div className="ml-auto"><Toggle on={sel.rev} onClick={() => kit && setPad({ rev: !sel.rev })} label="Play this pad backwards" title="Reverse: plays the slice backwards"><FlipHorizontal2 className="w-3 h-3" aria-hidden="true" />Rev</Toggle></div>
        </div>
        <div className="flex items-start gap-1.5" data-pad-shape="">
          <Dial name="Level" text={`${Math.round(sel.gain * 100)}%`} value={sel.gain} min={0} max={1.5} reset={1} onChange={v => kit && setPad({ gain: v })} label={`Pad ${p.selected + 1} level`} color={PAD_COLORS[p.selected]} format={v => `${Math.round(v * 100)}%`} onHint={p.onHint} />
          <Dial name="Attack" text={fadeText(sel.atk ?? 0)} value={ATK_KNOB.from(sel.atk ?? 0)} min={0} max={1} reset={0} onChange={v => kit && setPad({ atk: ATK_KNOB.to(v) })} label={`Pad ${p.selected + 1} attack`} color={C.lcd} format={v => `${fadeText(ATK_KNOB.to(v))}: how long the chop takes to fade in`} onHint={p.onHint} />
          <Dial name="Release" text={fadeText(sel.rel ?? 0)} value={REL_KNOB.from(sel.rel ?? 0)} min={0} max={1} reset={0} onChange={v => kit && setPad({ rel: REL_KNOB.to(v) })} label={`Pad ${p.selected + 1} release`} color="#8FA8FF" format={v => `${fadeText(REL_KNOB.to(v))}: how long the chop takes to fade out`} onHint={p.onHint} />
          <button disabled={!kit} onClick={() => { p.setKit(k => ({ ...k, pads: k.marks.map((_, i) => ({ ...(k.pads[i] ?? newPad()), atk: sel.atk ?? 0, rel: sel.rel ?? 0 })) })); p.onHint(`Every pad now has pad ${p.selected + 1}’s attack and release.`); }}
            className="ml-auto h-7 px-2 rounded text-[11px] font-semibold whitespace-nowrap hover:text-white disabled:opacity-40 active:translate-y-px" style={{ ...toolStyle, color: C.dim }} aria-label={`Give every pad the attack and release of pad ${p.selected + 1}`} title="Copy this pad’s attack and release to every pad">To all</button>
        </div>
        {kit && <div className="flex flex-wrap items-center gap-1.5">
          <label className="text-[11px] text-[#A99DBF] flex items-center gap-1.5">Key
            <select value={kit.root == null ? '' : kit.minor == null ? `${kit.root}` : `${kit.root}:${kit.minor ? 'm' : 'M'}`} aria-label="Chop key"
              title="Found on the whole sample before slicing. Every pad inherits it."
              onChange={e => { const [r, m] = e.target.value.split(':'); p.setKit(k => ({ ...k, root: r === '' ? null : Number(r), minor: m == null ? null : m === 'm', keyFrom: 'manual' })); }}
              className={`${field} max-w-[120px]`} style={fieldStyle}>
              <option value="">Unknown</option>
              {kit.root != null && kit.minor == null && <option value={`${kit.root}`}>{NOTE_NAMES[kit.root]}</option>}
              {NOTE_NAMES.flatMap((n, i) => [false, true].map(minor => <option key={`${n}${minor}`} value={`${i}:${minor ? 'm' : 'M'}`}>{keyLabel({ root: i, minor }, false)}</option>))}
            </select>
          </label>
          {kit.root != null && kit.minor != null && <span className="font-mono text-xs font-bold" style={{ color: C.lcd }}>{camelot(kit.root, kit.minor)}</span>}
          <Toggle on={kit.followKey !== false} onClick={() => p.setKit(k => ({ ...k, followKey: k.followKey === false }))} label="Pads follow the project key" title="Transpose every pad to the project key (needs a key here and a project key)">Follow key</Toggle>
          <Toggle on={kit.mono} onClick={() => p.setKit(k => ({ ...k, mono: !k.mono }))} label="One chop at a time" title="Each chop cuts off the last one, like a classic sampler">Choke</Toggle>
        </div>}
      </div>
    </div>
  );
}
