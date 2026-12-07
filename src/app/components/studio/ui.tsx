// Shared look and controls for the Studio (/studio): panel colours, knobs, faders, meters
// and waveforms. Every Studio panel draws with these so the workspace reads as one tool.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Ev } from '../../lib/studio';
import { eqDefault, type Eq } from '../../lib/eq';
import type { Inst } from '../../lib/inst';
import type { Auto } from '../../lib/auto';
export type { Eq };

export const C = {
  frame: '#0B0812', panel: '#120D1C', well: '#07050C', line: '#2A2140', lineSoft: '#1D1630',
  raised: '#1B1428', raisedHover: '#251C37', text: '#ECE6F7', dim: '#A99DBF', faint: '#8F82A8',
  lcd: '#3EE6B0', accent: '#9D00FF', hot: '#FF0080', amber: '#FFB020',
};
/** Track colours, dealt in order as tracks are added */
export const TRACK_COLORS = ['#3EE6B0', '#5AA9FF', '#FFB020', '#FF6EC7', '#C77DFF', '#9BE15D', '#FF7A59', '#7B6FFF'];

export const toolBtn = 'px-2.5 rounded-md text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap text-[#ECE6F7] hover:bg-[#251C37] active:translate-y-px disabled:opacity-40 disabled:active:translate-y-0';
export const toolStyle = { background: C.raised, border: `1px solid ${C.line}` };
export const lcdStyle = { background: '#040307', border: `1px solid ${C.line}`, color: C.lcd, boxShadow: 'inset 0 1px 6px rgba(0,0,0,0.7)' };
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** An audio track in the arrangement */
export type AudioTrack = {
  id: string; name: string; color: string; buffer: AudioBuffer; peaks: number[];
  /** The clip's own tempo, and how it was found */
  bpm: number; tempoFrom: 'acid' | 'detected' | 'library' | 'manual' | 'none'; confidence: number;
  /** Root note 0..11 when known (from an ACIDized WAV, the file name or detection) */
  root: number | null; semis: number; followKey: boolean;
  /** Minor or major when known; null when only the root is (an ACID chunk stores no mode) */
  minor?: boolean | null;
  /** Where the key came from. A 'manual' key is never overwritten by detection. */
  keyFrom?: KeyFrom; keyConf?: number;
  /** stretch: follows the project tempo at its own pitch. speed: faster is higher, like a sped-up remix */
  lock: boolean; mode: 'stretch' | 'speed'; loop: boolean;
  vol: number; pan: number; mute: boolean; solo: boolean; events: Ev[];
  /** Site library URL, so the track can be restored after a reload */
  src?: string;
  /** Your own audio, kept in this browser (IndexedDB) under the track id */
  stored?: boolean;
  /** An empty track, waiting for a take to be recorded into it */
  blank?: boolean;
  /** An instrument track: notes in a piano roll played by a built-in sound. Its buffer is a moment of silence. */
  inst?: Inst;
} & Fx;
export type KeyFrom = 'acid' | 'name' | 'detected' | 'manual' | 'library';
/** Three-band compressor (low, mid, high): each band's threshold and output gain in dB */
export type Comp = { on: boolean; thr: number[]; gain: number[] };
/** Sidechain: duck this track's chosen bands whenever `src` plays ('kick', 'beat', 'chops' or a track id) */
export type Duck = { src: string | null; amt: number; rel: number; bands: boolean[] };
/** A tempo-synced delay: time in beats, feedback 0..0.9, mix (send) 0..1, tone 0..1 (how dark each repeat gets), ping-pong bounces left and right */
export type Delay = { on: boolean; time: number; fb: number; mix: number; tone: number; pingpong: boolean };
/** Per-track effects. filter: -1 (low-pass, dark) .. 0 (off) .. 1 (high-pass, thin). verb: reverb send 0..1 */
export type Fx = { filter?: number; verb?: number; eq?: Eq; comp?: Comp; duck?: Duck; delay?: Delay; /** lines drawn over the song: volume, pan, filter, sends */ auto?: Auto };
/** A flat six-band EQ (the maths is in lib/eq) */
export const EQ0: Eq = eqDefault();
export const COMP0: Comp = { on: false, thr: [-18, -18, -18], gain: [0, 0, 0] };
export const DUCK0: Duck = { src: null, amt: 0.7, rel: 0.5, bands: [true, true, true] };
export const DELAY0: Delay = { on: false, time: 0.75, fb: 0.45, mix: 0.35, tone: 0.65, pingpong: true };
/** Delay times, in beats */
export const DELAY_TIMES: [number, string][] = [[0.25, '1/16'], [1 / 3, '1/8 triplet'], [0.5, '1/8'], [0.75, '1/8 dotted'], [1, '1/4'], [1.5, '1/4 dotted'], [2, '1/2'], [4, '1 bar']];
/** The delay's tone knob as a cutoff: each repeat passes through this low-pass, so the echoes get darker */
export const delayToneHz = (t: number) => 400 * 2 ** (clamp(t, 0, 1) * 5.3);
/** A delay as a saved project holds it, with anything unusable put right */
export function tidyDelay(raw: unknown): Delay | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Partial<Delay>, num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : d);
  return { on: !!r.on, time: DELAY_TIMES.some(([t]) => t === r.time) ? (r.time as number) : DELAY0.time, fb: num(r.fb, 0, 0.9, DELAY0.fb), mix: num(r.mix, 0, 1, DELAY0.mix), tone: num(r.tone, 0, 1, DELAY0.tone), pingpong: r.pingpong !== false };
}
/** Where the compressor's three bands split */
export const BAND_HZ = [200, 2500];
export const BAND_NAMES = ['Low', 'Mid', 'High'];
/** True when a track's compressor or sidechain is doing something, so its bands need splitting */
export const usesBands = (x: Fx) => !!x.comp?.on || ducking(x);
export const ducking = (x: Fx) => !!x.duck?.src && x.duck.amt > 0 && x.duck.bands.some(Boolean);
/** What counts as mixing: a change to only these goes into Undo as one step */
export const MIX_KEYS = ['vol', 'pan', 'mute', 'solo', 'filter', 'verb', 'eq', 'comp', 'duck', 'delay'] as const;
export type BeatTrack = { vol: number; pan: number; mute: boolean; solo: boolean; events: Ev[] } & Fx;
/** Filter knob position to the two cutoffs, DJ-mixer style: one knob, dark to the left, thin to the right */
export const filterHz = (v = 0) => ({ lp: v < 0 ? 20000 * 2 ** (v * 9.3) : 20000, hp: v > 0 ? 20 * 2 ** (v * 9.5) : 10 });
export const filterText = (v = 0) => (Math.abs(v) < 0.03 ? 'off' : v < 0 ? `low-pass ${Math.round(filterHz(v).lp)} Hz` : `high-pass ${Math.round(filterHz(v).hp)} Hz`);

/** Peak values for a waveform drawing: about 40 a second, so a long song still shows its shape */
export function peaksOf(buf: AudioBuffer, n = clamp(Math.round(buf.duration * 40), 200, 6000)) {
  const d = buf.getChannelData(0), size = Math.max(1, Math.floor(d.length / n)), out: number[] = [];
  for (let i = 0; i < n; i++) { let m = 0; for (let j = i * size; j < (i + 1) * size && j < d.length; j++) m = Math.max(m, Math.abs(d[j])); out.push(m); }
  return out;
}

const scales = new WeakMap<number[], number>();
/** How much to magnify a waveform drawing so that a quiet file still fills its box and shows its shape */
export function peakScale(peaks: number[]) {
  let s = scales.get(peaks);
  if (s == null) { let m = 0; for (const v of peaks) if (v > m) m = v; s = 1 / Math.max(0.05, m); scales.set(peaks, s); }
  return s;
}

/** The part of a waveform between `from` and `to` (0..1 of the file), filling its box. Pass the box
 *  width as `w` so it only redraws when something changed. The drawing is scaled to the file's own
 *  loudest peak, with the quiet parts lifted a little, so every track reads at a glance. */
export function Waveform({ peaks, color, from = 0, to = 1, w: boxW, h: boxH, buffer }: {
  peaks: number[]; color: string; from?: number; to?: number; w?: number;
  /** The box height, so the drawing is redone when a track is made taller */
  h?: number;
  /** The audio itself. Zoomed in past what the stored outline holds, the wave is drawn from it. */
  buffer?: AudioBuffer;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    // Browsers draw nothing at all on a canvas that is too big, so the size is capped
    const dpr = Math.min(2, devicePixelRatio || 1);
    const w = c.width = clamp(Math.round(c.clientWidth * dpr), 1, 4096), h = c.height = clamp(Math.round(c.clientHeight * dpr), 1, 1024), g = c.getContext('2d')!;
    g.clearRect(0, 0, w, h); g.fillStyle = color;
    const scale = peakScale(peaks);
    const a = from * peaks.length, span = Math.max(1e-6, (to - from) * peaks.length), cols = Math.max(1, Math.min(w, Math.ceil(span))), bw = w / cols;
    if (buffer && span < w / 2) {
      const d = buffer.getChannelData(0), d2 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null, n = d.length, s0 = from * n, per = ((to - from) * n) / w;
      for (let i = 0; i < w; i++) {
        const lo = Math.max(0, Math.floor(s0 + i * per)), hi = Math.min(n, Math.max(lo + 1, Math.ceil(s0 + (i + 1) * per))), by = Math.max(1, Math.floor((hi - lo) / 96));
        let m = 0;
        for (let j = lo; j < hi; j += by) { const v = Math.abs(d[j]); if (v > m) m = v; if (d2) { const v2 = Math.abs(d2[j]); if (v2 > m) m = v2; } }
        const ph = Math.max(1, Math.min(1, m * scale) ** 0.75 * h * 0.92); g.fillRect(i, (h - ph) / 2, 1, ph);
      }
      return;
    }
    for (let i = 0; i < cols; i++) {
      // each column shows the loudest peak it covers
      const lo = Math.floor(a + (i / cols) * span), hi = Math.max(lo + 1, Math.ceil(a + ((i + 1) / cols) * span));
      let m = 0; for (let j = Math.max(0, lo); j < hi && j < peaks.length; j++) if (peaks[j] > m) m = peaks[j];
      const ph = Math.max(1, Math.min(1, m * scale) ** 0.75 * h * 0.92); g.fillRect(i * bw, (h - ph) / 2, Math.max(1, bw - (bw > 2 ? 0.5 : 0)), ph);
    }
  }, boxW == null ? undefined : [peaks, color, from, to, boxW, boxH, buffer]); // eslint-disable-line react-hooks/exhaustive-deps
  return <canvas ref={ref} aria-hidden="true" className="absolute inset-0 w-full h-full" />;
}

export type MenuItem = { label: string; onPick: () => void; keys?: string; danger?: boolean; disabled?: boolean } | 'sep';
/** A small pop-up menu at a point on screen: under a button, or where you right-clicked. Esc or a
 *  click outside closes it; the arrow keys move through it. */
export function Menu({ at, items, label, onClose }: { at: { x: number; y: number }; items: MenuItem[]; label: string; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(at);
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    const b = el.getBoundingClientRect(); // keep it on screen
    setPos({ x: clamp(at.x, 8, Math.max(8, innerWidth - b.width - 8)), y: clamp(at.y, 8, Math.max(8, innerHeight - b.height - 8)) });
    el.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [at.x, at.y]);
  const step = (d: number) => {
    const bs = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
    bs[(bs.indexOf(document.activeElement as HTMLButtonElement) + d + bs.length) % bs.length]?.focus();
  };
  return (
    <div className="fixed inset-0 z-[200]" data-menu-layer="" onPointerDown={e => { e.stopPropagation(); if (e.target === e.currentTarget) onClose(); }} onContextMenu={e => { e.preventDefault(); e.stopPropagation(); onClose(); }}>
      <div ref={ref} role="menu" aria-label={label} className="fixed min-w-[208px] max-w-[calc(100vw-16px)] py-1 rounded-lg text-xs"
        style={{ left: pos.x, top: pos.y, background: C.panel, color: C.text, border: `1px solid ${C.line}`, boxShadow: '0 14px 36px rgba(0,0,0,0.7)' }}
        onKeyUp={e => e.stopPropagation()}
        onKeyDown={e => {
          e.stopPropagation(); // the studio's own shortcuts wait while the menu is open
          if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); onClose(); }
          else if (e.key === 'ArrowDown') { e.preventDefault(); step(1); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); step(-1); }
        }}>
        {items.map((it, i) => it === 'sep'
          ? <div key={i} role="separator" className="my-1 h-px" style={{ background: C.line }} />
          : (
            <button key={i} role="menuitem" disabled={it.disabled} onClick={() => { onClose(); it.onPick(); }}
              className="w-full min-h-9 px-3 flex items-center justify-between gap-4 text-left text-[13px] font-semibold hover:bg-[#251C37] focus:bg-[#251C37] disabled:opacity-40 disabled:hover:bg-transparent"
              style={{ color: it.danger ? '#FF6B86' : C.text }}>
              <span>{it.label}</span>
              {it.keys && <span className="font-mono text-[10px] font-normal" style={{ color: C.faint }}>{it.keys}</span>}
            </button>
          ))}
      </div>
    </div>
  );
}

/** A knob: drag up or down (Shift for fine), arrow keys, double-click resets */
export function Knob({ value, min, max, onChange, label, color = C.accent, size = 30, bipolar = false, reset, format, onHint }: {
  value: number; min: number; max: number; onChange: (v: number) => void; label: string; color?: string; size?: number;
  bipolar?: boolean; reset: number; format: (v: number) => string; onHint?: (t: string) => void;
}) {
  const drag = useRef<{ y: number; v: number } | null>(null);
  const a0 = -135, a = a0 + ((value - min) / (max - min)) * 270;
  const r = size / 2 - 3, cx = size / 2, cy = size / 2;
  const pt = (deg: number) => [cx + r * Math.sin((deg * Math.PI) / 180), cy - r * Math.cos((deg * Math.PI) / 180)];
  const arc = (from: number, to: number) => {
    const lo = Math.min(from, to), hi = Math.max(from, to), [x1, y1] = pt(lo), [x2, y2] = pt(hi);
    return `M ${x1} ${y1} A ${r} ${r} 0 ${hi - lo > 180 ? 1 : 0} 1 ${x2} ${y2}`;
  };
  const [px, py] = pt(a), fill0 = bipolar ? 0 : a0;
  const set = (v: number) => { const n = clamp(v, min, max); onChange(n); onHint?.(`${label}: ${format(n)}`); };
  return (
    <div role="slider" tabIndex={0} aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={Math.round(value * 100) / 100} aria-valuetext={format(value)}
      title={`${label}: ${format(value)}. Drag up or down, double-click to reset.`}
      className="shrink-0 cursor-ns-resize touch-none rounded-full" style={{ width: size, height: size }}
      onPointerDown={e => { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); drag.current = { y: e.clientY, v: value }; onHint?.(`${label}: ${format(value)}`); }}
      onPointerMove={e => { const d = drag.current; if (d) set(d.v + ((d.y - e.clientY) * (max - min)) / (e.shiftKey ? 600 : 150)); }}
      onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
      onDoubleClick={() => set(reset)}
      onKeyDown={e => {
        const step = (max - min) / (e.shiftKey ? 100 : 20);
        if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { e.preventDefault(); set(value + step); }
        if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { e.preventDefault(); set(value - step); }
      }}>
      <svg width={size} height={size} aria-hidden="true">
        <circle cx={cx} cy={cy} r={r - 3} fill="#1E1630" stroke="#0A0710" strokeWidth={1.5} />
        <path d={arc(a0, 135)} stroke="#2E2445" strokeWidth={2.5} fill="none" strokeLinecap="round" />
        {Math.abs(a - fill0) > 0.5 && <path d={arc(fill0, a)} stroke={color} strokeWidth={2.5} fill="none" strokeLinecap="round" />}
        <line x1={cx} y1={cy} x2={cx + (px - cx) * 0.62} y2={cy + (py - cy) * 0.62} stroke={C.text} strokeWidth={2} strokeLinecap="round" />
      </svg>
    </div>
  );
}

/** A fader: drag along it (Shift for fine), arrow keys, double-click resets */
export function Fader({ value, min = 0, max = 1, reset, onChange, label, vertical = false, length = 80, color = C.accent, format, onHint }: {
  value: number; min?: number; max?: number; reset: number; onChange: (v: number) => void; label: string; vertical?: boolean;
  length?: number; color?: string; format: (v: number) => string; onHint?: (t: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ p: number; v: number } | null>(null);
  const frac = (value - min) / (max - min);
  const set = (v: number) => { const n = clamp(v, min, max); onChange(n); onHint?.(`${label}: ${format(n)}`); };
  const coord = (e: React.PointerEvent) => (vertical ? -e.clientY : e.clientX);
  return (
    <div ref={ref} role="slider" tabIndex={0} aria-label={label} aria-orientation={vertical ? 'vertical' : 'horizontal'}
      aria-valuemin={min} aria-valuemax={max} aria-valuenow={Math.round(value * 100) / 100} aria-valuetext={format(value)}
      title={`${label}: ${format(value)}. Double-click to reset.`}
      className={`relative shrink-0 touch-none ${vertical ? 'cursor-ns-resize' : 'cursor-ew-resize'}`}
      style={vertical ? { width: 18, height: length } : { width: length, height: 16 }}
      onPointerDown={e => {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        const r = ref.current!.getBoundingClientRect();
        const f = vertical ? 1 - (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width;
        const v = clamp(min + f * (max - min), min, max);
        set(v); drag.current = { p: coord(e), v };
      }}
      onPointerMove={e => { const d = drag.current; if (d) set(d.v + ((coord(e) - d.p) / length) * (max - min) * (e.shiftKey ? 0.25 : 1)); }}
      onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
      onDoubleClick={() => set(reset)}
      onKeyDown={e => {
        const step = (max - min) / (e.shiftKey ? 100 : 20);
        if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { e.preventDefault(); set(value + step); }
        if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { e.preventDefault(); set(value - step); }
      }}>
      {vertical ? <>
        <span aria-hidden="true" className="absolute left-1/2 -ml-[2px] top-0 bottom-0 w-1 rounded-full" style={{ background: C.well, border: `1px solid ${C.line}` }} />
        <span aria-hidden="true" className="absolute left-1/2 -ml-[2px] bottom-0 w-1 rounded-full" style={{ height: `${frac * 100}%`, background: color }} />
        <span aria-hidden="true" className="absolute left-0 right-0 h-3 -mb-1.5 rounded-sm" style={{ bottom: `${frac * 100}%`, background: '#D9D0E8', boxShadow: '0 1px 3px rgba(0,0,0,0.6), inset 0 -1px 0 rgba(0,0,0,0.3)' }} />
      </> : <>
        <span aria-hidden="true" className="absolute top-1/2 -mt-[2px] left-0 right-0 h-1 rounded-full" style={{ background: C.well, border: `1px solid ${C.line}` }} />
        <span aria-hidden="true" className="absolute top-1/2 -mt-[2px] left-0 h-1 rounded-full" style={{ width: `${frac * 100}%`, background: color }} />
        <span aria-hidden="true" className="absolute top-0.5 bottom-0.5 w-2 -ml-1 rounded-sm" style={{ left: `${frac * 100}%`, background: '#D9D0E8', boxShadow: '0 1px 3px rgba(0,0,0,0.6)' }} />
      </>}
    </div>
  );
}

/** A level meter. The Studio's animation loop moves the fill registered here, using transforms only. */
export function Meter({ id, register, vertical = false, className = '', style }: {
  id: string; register: (id: string, el: HTMLElement | null) => void; vertical?: boolean; className?: string; style?: React.CSSProperties;
}) {
  return (
    <div aria-hidden="true" className={`relative overflow-hidden rounded-sm ${className}`} style={{ background: C.well, border: `1px solid ${C.line}`, ...style }}>
      <div ref={el => register(id, el)} data-vertical={vertical ? '1' : undefined}
        className={`absolute inset-0 ${vertical ? 'origin-bottom' : 'origin-left'}`}
        style={{ transform: vertical ? 'scaleY(0)' : 'scaleX(0)', background: `linear-gradient(${vertical ? '0deg' : '90deg'}, #3EE6B0 0%, #3EE6B0 70%, #FFB020 85%, #FF3355 100%)` }} />
    </div>
  );
}

/** Small toggle that lights up, like mute / solo / loop buttons */
export function Toggle({ on, onClick, label, children, color = C.lcd, title }: { on: boolean; onClick: () => void; label: string; children: React.ReactNode; color?: string; title?: string }) {
  return (
    <button onClick={onClick} aria-pressed={on} aria-label={label} title={title ?? label}
      className="h-6 min-w-6 px-1.5 rounded text-[11px] font-bold flex items-center justify-center gap-1 shrink-0 whitespace-nowrap active:translate-y-px"
      style={{ background: on ? color : C.raised, color: on ? '#08050E' : C.dim, border: `1px solid ${on ? color : C.line}` }}>
      {children}
    </button>
  );
}
