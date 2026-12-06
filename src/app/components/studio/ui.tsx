// Shared look and controls for the Studio (/studio): panel colours, knobs, faders, meters
// and waveforms. Every Studio panel draws with these so the workspace reads as one tool.
import { useEffect, useRef } from 'react';
import type { Ev } from '../../lib/studio';

export const C = {
  frame: '#0B0812', panel: '#120D1C', well: '#07050C', line: '#2A2140', lineSoft: '#1D1630',
  raised: '#1B1428', raisedHover: '#251C37', text: '#ECE6F7', dim: '#A99DBF', faint: '#8F82A8',
  lcd: '#3EE6B0', accent: '#9D00FF', hot: '#FF0080', amber: '#FFB020',
};
/** Track colours, dealt in order as tracks are added */
export const TRACK_COLORS = ['#3EE6B0', '#5AA9FF', '#FFB020', '#FF6EC7', '#C77DFF', '#9BE15D', '#FF7A59', '#7B6FFF'];

export const toolBtn = 'px-2.5 rounded-md text-xs font-semibold flex items-center gap-1.5 text-[#ECE6F7] hover:bg-[#251C37] disabled:opacity-40';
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
} & Fx;
export type KeyFrom = 'acid' | 'name' | 'detected' | 'manual';
/** Per-track effects. filter: -1 (low-pass, dark) .. 0 (off) .. 1 (high-pass, thin). verb: reverb send 0..1 */
export type Fx = { filter?: number; verb?: number };
export type BeatTrack = { vol: number; pan: number; mute: boolean; solo: boolean; events: Ev[] } & Fx;
/** Filter knob position to the two cutoffs, DJ-mixer style: one knob, dark to the left, thin to the right */
export const filterHz = (v = 0) => ({ lp: v < 0 ? 20000 * 2 ** (v * 9.3) : 20000, hp: v > 0 ? 20 * 2 ** (v * 9.5) : 10 });
export const filterText = (v = 0) => (Math.abs(v) < 0.03 ? 'off' : v < 0 ? `low-pass ${Math.round(filterHz(v).lp)} Hz` : `high-pass ${Math.round(filterHz(v).hp)} Hz`);

/** 200 peak values for a waveform drawing */
export function peaksOf(buf: AudioBuffer, n = 200) {
  const d = buf.getChannelData(0), size = Math.max(1, Math.floor(d.length / n)), out: number[] = [];
  for (let i = 0; i < n; i++) { let m = 0; for (let j = i * size; j < (i + 1) * size && j < d.length; j++) m = Math.max(m, Math.abs(d[j])); out.push(m); }
  return out;
}

export function Waveform({ peaks, color, from = 0, to = 1 }: { peaks: number[]; color: string; from?: number; to?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    const w = c.width = Math.max(1, c.clientWidth * devicePixelRatio), h = c.height = Math.max(1, c.clientHeight * devicePixelRatio), g = c.getContext('2d')!;
    g.clearRect(0, 0, w, h); g.fillStyle = color;
    const a = Math.floor(from * peaks.length), b = Math.max(a + 1, Math.ceil(to * peaks.length)), part = peaks.slice(a, b), bw = w / part.length;
    part.forEach((p, i) => { const ph = Math.max(1, p * h * 0.92); g.fillRect(i * bw, (h - ph) / 2, Math.max(1, bw - 0.5), ph); });
  });
  return <canvas ref={ref} aria-hidden="true" className="absolute inset-0 w-full h-full" />;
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
      className="h-6 min-w-6 px-1.5 rounded text-[11px] font-bold flex items-center justify-center gap-1 shrink-0"
      style={{ background: on ? color : C.raised, color: on ? '#08050E' : C.dim, border: `1px solid ${on ? color : C.line}` }}>
      {children}
    </button>
  );
}
