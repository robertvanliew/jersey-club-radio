// The Studio's parametric EQ: the curve drawn over the track's live spectrum, with a handle for
// each band and each band's own shape in its own colour, so you can see what every one of them is
// doing. Drag a handle left and right for frequency, up and down for gain; scroll over the drawing
// to widen or narrow the chosen band. Double-click the drawing to add a band (up to twelve), and
// press Listen to hear only the part of the sound a band works on.
// A band can work on the middle or the sides only, and a bell can be dynamic.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Headphones, Plus, Trash2 } from 'lucide-react';
import { DYN0, DYN_RANGE, DYN_THR, EQ_BANDS, EQ_MAX, EQ_CHANS, EQ_COLORS, EQ_GAIN, EQ_HZ, EQ_PRESETS, EQ_TYPES, addBand, removeBand, listenCurve, bandCurve, canDyn, dynBands, dynCurve, eqCurve, eqDefault, eqUsesMs, hasGain, isCut, logFreqs, qDefault, qName, qRange, tidyBand, type Eq, type EqBand, type EqChan, type EqDyn, type EqType } from '../../lib/eq';
import { C, Knob, Toggle, clamp } from './ui';

const RANGE = 20; // dB shown above and below the middle line
const MARKS: [number, string][] = [[50, '50'], [100, '100'], [200, '200'], [500, '500'], [1000, '1k'], [2000, '2k'], [5000, '5k'], [10000, '10k']];
const hzText = (hz: number) => (hz >= 1000 ? `${+(hz / 1000).toFixed(hz >= 10000 ? 1 : 2)} kHz` : `${hz < 100 ? +hz.toFixed(1) : Math.round(hz)} Hz`);
const dbText = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;
const typeName = (t: EqType) => EQ_TYPES.find(([k]) => k === t)![1];
const dynOn = (b: EqBand) => !!b.dyn?.on && canDyn(b.type);
export const bandText = (b: EqBand) => `${typeName(b.type).toLowerCase()} at ${hzText(b.hz)}${hasGain(b.type) ? `, ${dbText(b.gain)}` : ''}, ${qName(b.type)} ${b.q.toFixed(2)}${b.steep && isCut(b.type) ? ', steep' : ''}${b.ch === 'mid' ? ', middle only' : b.ch === 'side' ? ', sides only' : ''}${dynOn(b) ? `, dynamic: moves up to ${dbText(b.dyn!.range)} above ${Math.round(b.dyn!.thr)} dB` : ''}`;
const field = { background: C.well, border: `1px solid ${C.line}` };

/** The EQ's own switch, its starting points and Flat */
export function EqTools({ name, eq, set, onHint }: { name: string; eq: Eq; set: (eq: Eq) => void; onHint: (t: string) => void }) {
  return <>
    <Toggle on={eq.on} onClick={() => { set({ ...eq, on: !eq.on }); onHint(`${name} EQ ${eq.on ? 'off' : 'on'}.`); }} label={`${name} EQ`} title="Switch the EQ on or off to compare">{eq.on ? 'EQ on' : 'EQ off'}</Toggle>
    <select value="" aria-label={`${name} EQ presets`} onChange={e => { const p = EQ_PRESETS.find(x => x.name === e.target.value); if (p) { set(JSON.parse(JSON.stringify(p.eq)) as Eq); onHint(`${name} EQ: ${p.name}. Drag the handles to taste.`); } }}
      className="h-7 px-1.5 rounded text-xs text-white w-[124px] shrink-0" style={field}>
      <option value="">Presets…</option>
      {EQ_PRESETS.map(p => <option key={p.name} value={p.name}>{p.name}</option>)}
    </select>
    <button onClick={() => { set({ ...eqDefault(), on: eq.on }); onHint(`${name} EQ: flat.`); }} className="h-7 px-2 rounded text-[11px] font-semibold text-[#A99DBF] hover:text-white shrink-0" style={field} title="Set every band back to flat">Flat</button>
  </>;
}

export function EqPanel({ name, color, eq, set, spectrum, onHint, compact = false, tools = true, mono = false, listen = null, setListen }: {
  /** The band being listened to on its own (by number from 0), and a way to change that */
  listen?: number | null; setListen?: (band: number | null) => void;
  name: string; color: string; eq: Eq; set: (eq: Eq) => void;
  /** The track's level at each frequency right now (after the EQ), or null while nothing plays */
  spectrum?: () => { db: Float32Array; sr: number } | null;
  /** tools: show the EQ switch, presets and Flat above the drawing (off when the caller puts EqTools elsewhere) */
  onHint: (t: string) => void; compact?: boolean; tools?: boolean;
  /** A mono track has no sides: a band set to them does nothing, and says so */
  mono?: boolean;
}) {
  const [picked, setSel] = useState(3);
  const sel = Math.min(picked, eq.bands.length - 1);
  const [w, setW] = useState(480);
  const box = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const H = compact ? 200 : 196, mid = H / 2, span = H / 2 - 12;
  useEffect(() => {
    const el = box.current; if (!el) return;
    const fit = () => setW(Math.max(200, el.clientWidth));
    const ro = new ResizeObserver(fit); ro.observe(el); fit();
    return () => ro.disconnect();
  }, []);
  const xOf = (hz: number) => (Math.log(hz / EQ_HZ[0]) / Math.log(EQ_HZ[1] / EQ_HZ[0])) * w;
  const hzOf = (x: number) => EQ_HZ[0] * (EQ_HZ[1] / EQ_HZ[0]) ** (x / w);
  const yOf = (db: number) => mid - (clamp(db, -RANGE - 6, RANGE + 6) / RANGE) * span;
  const dbOf = (y: number) => ((mid - y) / span) * RANGE;
  const freqs = useMemo(() => logFreqs(Math.round(clamp(w / 3, 80, 240))), [w]);
  const path = (dbs: number[]) => dbs.map((d, i) => `${i ? 'L' : 'M'}${xOf(freqs[i]).toFixed(1)},${yOf(d).toFixed(1)}`).join(' ');
  const cur = eq.bands[sel];

  /** Change one band. Moving anything switches that band and the EQ on. */
  const put = (i: number, patch: Partial<EqBand>, wake = true) => {
    const bands = eq.bands.map((b, k) => (k === i ? tidyBand({ ...b, ...patch, ...(wake ? { on: true } : {}) }) : b));
    set({ on: wake || eq.on, bands });
    onHint(`${name} EQ band ${i + 1}: ${bands[i].on ? bandText(bands[i]) : 'off'}.`);
  };
  const putDyn = (patch: Partial<EqDyn>) => put(sel, { dyn: { ...(cur.dyn ?? DYN0), on: true, ...patch } });
  // Listening follows the chosen band, and stops when this EQ is put away
  const hear = useRef(setListen); hear.current = setListen;
  useEffect(() => { if (listen != null && listen !== sel) hear.current?.(sel); }, [sel]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => hear.current?.(null), []);
  /** A new bell where the drawing was double-clicked */
  const addAt = (e: React.MouseEvent) => {
    const r = box.current!.getBoundingClientRect(), hz = +hzOf(clamp(e.clientX - r.left, 0, w)).toPrecision(3), gain = Math.round(dbOf(clamp(e.clientY - r.top, 0, H)) * 2) / 2;
    const next = addBand(eq, hz, Math.abs(gain) < 1 ? 0 : clamp(gain, -EQ_GAIN, EQ_GAIN));
    if (!next) { onHint(`${name} EQ has all ${EQ_MAX} bands. Reuse one that is off, or remove one you added.`); return; }
    set(next); setSel(next.bands.length - 1);
    onHint(`${name} EQ band ${next.bands.length} added: ${bandText(next.bands[next.bands.length - 1])}. Drag it, scroll to set its width.`);
  };
  const addOne = () => {
    const next = addBand(eq, 1000);
    if (!next) { onHint(`${name} EQ has all ${EQ_MAX} bands. Reuse one that is off, or remove one you added.`); return; }
    set(next); setSel(next.bands.length - 1); onHint(`${name} EQ band ${next.bands.length} added at 1 kHz. Drag it where you need it.`);
  };
  const removeSel = () => {
    const next = removeBand(eq, sel);
    if (!next) return;
    hear.current?.(null); set(next); setSel(Math.max(0, sel - 1)); onHint(`${name} EQ band ${sel + 1} removed.`);
  };
  const live = useRef({ eq, sel, put }); live.current = { eq, sel, put };

  // The spectrum behind the curve, while the song plays
  const specFn = useRef(spectrum); specFn.current = spectrum;
  useEffect(() => {
    let raf = 0, drawn = false;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const cv = canvas.current; if (!cv) return;
      const s = specFn.current?.() ?? null;
      if (!s && !drawn) return;
      const dpr = Math.min(2, devicePixelRatio || 1), cw = Math.round(w * dpr), ch = Math.round(H * dpr);
      if (cv.width !== cw || cv.height !== ch) { cv.width = cw; cv.height = ch; }
      const g = cv.getContext('2d')!; g.clearRect(0, 0, cw, ch); drawn = !!s;
      if (!s) return;
      const n = s.db.length, perBin = s.sr / 2 / n;
      g.beginPath(); g.moveTo(0, ch);
      for (let x = 0; x <= cw; x += 2) {
        const lo = Math.max(1, Math.floor(hzOf(x / dpr) / perBin)), hi = Math.min(n - 1, Math.max(lo, Math.floor(hzOf((x + 2) / dpr) / perBin)));
        let m = -200; for (let i = lo; i <= hi; i++) if (s.db[i] > m) m = s.db[i];
        g.lineTo(x, ch - clamp((m + 100) / 90, 0, 1) * ch); // -100 dB at the bottom, -10 dB at the top
      }
      g.lineTo(cw, ch); g.closePath();
      g.fillStyle = `${color}2E`; g.fill(); g.strokeStyle = `${color}80`; g.lineWidth = dpr; g.stroke();
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [w, H, color]); // eslint-disable-line react-hooks/exhaustive-deps

  // Scrolling over the drawing widens or narrows the chosen band
  useEffect(() => {
    const el = box.current; if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const { eq: q, sel: i, put: change } = live.current, b = q.bands[i];
      e.preventDefault(); change(i, { q: b.q * 1.12 ** (e.deltaY < 0 ? 1 : -1) });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const grab = (i: number, e: React.PointerEvent) => {
    e.preventDefault(); setSel(i);
    const r = box.current!.getBoundingClientRect(), b0 = eq.bands[i], x0 = e.clientX, y0 = e.clientY;
    let moved = false;
    const move = (m: PointerEvent) => {
      if (!moved && Math.abs(m.clientX - x0) + Math.abs(m.clientY - y0) < 3) return;
      moved = true;
      const hz = +hzOf(clamp(m.clientX - r.left, 0, w)).toPrecision(3);
      if (hasGain(b0.type)) { const gain = Math.round(dbOf(clamp(m.clientY - r.top, 0, H)) * 10) / 10; put(i, { hz, gain: Math.abs(gain) < 0.4 ? 0 : gain }); }
      else put(i, { hz }); // a cut or a notch sits on the line: scrolling (or its dial) sets its resonance or width
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
  };
  const nudge = (i: number, e: React.KeyboardEvent) => {
    const b = eq.bands[i], fine = e.shiftKey;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); put(i, { hz: +(b.hz * 2 ** ((e.key === 'ArrowRight' ? 1 : -1) / (fine ? 48 : 12))).toPrecision(4) }); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault(); const d = e.key === 'ArrowUp' ? 1 : -1;
      if (hasGain(b.type)) put(i, { gain: Math.round((b.gain + d * (fine ? 0.1 : 0.5)) * 10) / 10 }); else put(i, { q: b.q * 1.1 ** d });
    } else if (e.key === 'Enter') { e.preventDefault(); put(i, { on: !b.on }, !b.on); }
  };
  const retype = (t: EqType) => put(sel, { type: t, gain: hasGain(t) ? cur.gain : 0, q: qDefault(t) });
  const shown: Eq = { on: true, bands: eq.bands };
  const total = eqCurve(shown, freqs), own = cur.on ? bandCurve(cur, freqs) : null;
  const heard = listen != null && eq.bands[listen] ? listenCurve(eq.bands[listen], freqs) : null;
  // The sides get their own line once a band works on the middle or the sides only
  const ms = eqUsesMs(shown), sides = ms ? eqCurve(shown, freqs, 48000, 'side') : null;
  // Where the curve goes when the dynamic bands have moved all the way
  const dyn = dynBands(shown).length ? dynCurve(shown, freqs).map((d, i) => d + total[i]) : null;
  const R = compact ? 13 : 10, [qLo, qHi] = qRange(cur.type), qn = qName(cur.type);
  const label = name.length > 30 ? `${name.slice(0, 29)}…` : name;
  const yAt = (b: EqBand) => (hasGain(b.type) ? yOf(b.gain) : yOf(0));

  return (
    <div data-eq="" className="flex flex-col gap-2.5">
      {tools && <div className="flex flex-wrap items-center gap-2"><EqTools name={name} eq={eq} set={set} onHint={onHint} /></div>}

      <div className={compact ? 'flex flex-col gap-2.5' : 'flex items-start gap-3'}>
      <div ref={box} data-eq-graph="" className={`relative rounded-md overflow-hidden select-none ${compact ? '' : 'flex-1 min-w-0'}`} style={{ height: H, background: C.well, border: `1px solid ${C.line}`, opacity: eq.on ? 1 : 0.6 }}
        title="Drag a handle: across for frequency, up and down for gain. Scroll to widen or narrow the chosen band. Double-click the drawing to add a band.">
        <canvas ref={canvas} aria-hidden="true" className="absolute inset-0 w-full h-full" />
        <svg width={w} height={H} className="absolute inset-0" role="group" aria-label={`${name} EQ curve`} onDoubleClick={addAt}>
          {MARKS.map(([hz, t]) => <g key={hz}><line x1={xOf(hz)} x2={xOf(hz)} y1={0} y2={H} stroke={C.lineSoft} /><text x={xOf(hz) + 3} y={H - 4} fontSize={9} fill={C.faint}>{t}</text></g>)}
          {[-18, -12, -6, 0, 6, 12, 18].map(d => <g key={d}><line x1={0} x2={w} y1={yOf(d)} y2={yOf(d)} stroke={d === 0 ? '#4A3D66' : C.lineSoft} />{d % 12 === 0 && <text x={4} y={yOf(d) - 3} fontSize={9} fill={C.faint}>{d > 0 ? `+${d}` : d}</text>}</g>)}
          {/* Whose EQ this is, on the drawing itself */}
          <text data-eq-name="" x={w - 8} y={15} textAnchor="end" fontSize={11} fontWeight={700} fill={color}>{label}</text>
          {(ms || dyn) && <text x={w - 8} y={28} textAnchor="end" fontSize={9} fill={C.dim}>{[ms ? 'dotted: the sides' : '', dyn ? 'dashed: dynamic bands at full range' : ''].filter(Boolean).join(', ')}</text>}
          {/* Every band's own shape in its own colour; the chosen one stronger, with its outline */}
          {eq.bands.map((b, i) => (b.on && i !== sel ? <path key={i} data-eq-shape={i + 1} d={`${path(bandCurve(b, freqs))} L${w},${yOf(0)} L0,${yOf(0)} Z`} fill={`${EQ_COLORS[i]}1F`} /> : null))}
          {own && <path data-eq-shape={sel + 1} d={`${path(own)} L${w},${yOf(0)} L0,${yOf(0)} Z`} fill={`${EQ_COLORS[sel]}33`} />}
          {own && <path d={path(own)} fill="none" stroke={EQ_COLORS[sel]} strokeOpacity={0.75} strokeWidth={1} />}
          {heard && <>
            <path data-eq-heard="" d={`${path(heard)} L${w},${H} L0,${H} Z`} fill="rgba(236,230,247,0.10)" stroke={EQ_COLORS[listen!]} strokeWidth={1.5} />
            <text x={8} y={15} fontSize={11} fontWeight={700} fill={EQ_COLORS[listen!]}>Listening to band {listen! + 1}</text>
          </>}
          {dyn && <path data-eq-dyn="" d={path(dyn)} fill="none" stroke={C.amber} strokeWidth={1.5} strokeDasharray="5 4" strokeLinejoin="round" />}
          {sides && <path data-eq-sides="" d={path(sides)} fill="none" stroke={C.dim} strokeWidth={1.5} strokeDasharray="1.5 3.5" strokeLinecap="round" strokeLinejoin="round" />}
          <path data-eq-curve="" d={path(total)} fill="none" stroke={eq.on ? C.text : C.faint} strokeWidth={2} strokeLinejoin="round" />
          {eq.bands.map((b, i) => {
            const cx = xOf(b.hz), cy = yAt(b), on = b.on, picked = i === sel;
            return (
              <g key={i} role="slider" tabIndex={0} aria-label={`${name} EQ band ${i + 1} handle`} aria-valuemin={EQ_HZ[0]} aria-valuemax={EQ_HZ[1]} aria-valuenow={Math.round(b.hz)} aria-valuetext={on ? bandText(b) : 'off'}
                data-eq-band={i + 1} className="cursor-grab touch-none outline-none" style={{ touchAction: 'none' }}
                onPointerDown={e => grab(i, e)} onFocus={() => setSel(i)} onKeyDown={e => nudge(i, e)}
                onDoubleClick={e => { e.stopPropagation(); if (hasGain(b.type)) put(i, { gain: 0 }); else put(i, { on: !b.on }, !b.on); }}>
                <title>{`Band ${i + 1}: ${on ? bandText(b) : 'off'}. Drag to move it, double-click to ${hasGain(b.type) ? 'set its gain back to 0' : 'switch it on or off'}.`}</title>
                {/* A dynamic band: a line to where it ends up when it has moved all the way */}
                {on && dynOn(b) && <><line x1={cx} x2={cx} y1={cy} y2={yOf(b.gain + b.dyn!.range)} stroke={EQ_COLORS[i]} strokeWidth={1.5} strokeDasharray="3 3" /><circle cx={cx} cy={yOf(b.gain + b.dyn!.range)} r={3} fill={EQ_COLORS[i]} /></>}
                <circle cx={cx} cy={cy} r={R + 8} fill="transparent" />
                {picked && <circle cx={cx} cy={cy} r={R + 4} fill="none" stroke="#fff" strokeOpacity={0.7} />}
                <circle cx={cx} cy={cy} r={R} fill={on ? EQ_COLORS[i] : C.well} stroke={EQ_COLORS[i]} strokeWidth={2} />
                <text x={cx} y={cy + 3.5} textAnchor="middle" fontSize={10} fontWeight={700} fill={on ? '#08050E' : EQ_COLORS[i]} style={{ pointerEvents: 'none' }}>{i + 1}</text>
                {on && (b.ch === 'mid' || b.ch === 'side') && <text x={cx + R + 3} y={cy - R + 4} fontSize={9} fontWeight={700} fill={EQ_COLORS[i]} style={{ pointerEvents: 'none' }}>{b.ch === 'mid' ? 'M' : 'S'}</text>}
              </g>
            );
          })}
          {/* The chosen band again, on top: another band at the same spot never hides it or takes its drag */}
          {(() => {
            const cx = xOf(cur.hz), cy = yAt(cur);
            return (
              <g aria-hidden="true" data-eq-top="" className="cursor-grab" style={{ touchAction: 'none' }}
                onMouseDown={e => e.preventDefault()}
                onPointerDown={e => { box.current?.querySelector<SVGGElement>(`[data-eq-band="${sel + 1}"]`)?.focus(); grab(sel, e); }}
                onDoubleClick={e => { e.stopPropagation(); if (hasGain(cur.type)) put(sel, { gain: 0 }); else put(sel, { on: !cur.on }, !cur.on); }}>
                <circle cx={cx} cy={cy} r={R + 4} fill="none" stroke="#fff" strokeOpacity={0.7} />
                <circle cx={cx} cy={cy} r={R} fill={cur.on ? EQ_COLORS[sel] : C.well} stroke={EQ_COLORS[sel]} strokeWidth={2} />
                <text x={cx} y={cy + 3.5} textAnchor="middle" fontSize={10} fontWeight={700} fill={cur.on ? '#08050E' : EQ_COLORS[sel]} style={{ pointerEvents: 'none' }}>{sel + 1}</text>
              </g>
            );
          })()}
        </svg>
      </div>

      <div data-eq-band-controls="" className={`flex flex-wrap content-start items-start gap-x-1.5 gap-y-2 ${compact ? '' : 'w-[248px] shrink-0'}`}>
        <div role="group" aria-label="EQ bands" className="basis-full flex flex-wrap gap-1">
          {eq.bands.map((b, i) => (
            <button key={i} onClick={() => setSel(i)} aria-pressed={i === sel} aria-label={`Band ${i + 1}: ${b.on ? bandText(b) : 'off'}`} title={`Band ${i + 1}: ${b.on ? bandText(b) : 'off'}`}
              className={`${compact ? 'w-9 h-9' : 'w-6 h-6'} rounded text-[11px] font-bold`}
              style={{ background: i === sel ? C.raisedHover : C.raised, color: b.on ? EQ_COLORS[i] : C.faint, border: `1px solid ${i === sel ? EQ_COLORS[i] : C.line}` }}>{i + 1}</button>
          ))}
          {eq.bands.length < EQ_MAX && <button onClick={addOne} aria-label={`Add a band to ${name} EQ`} title="Add a band (or double-click the drawing where you want it)"
            className={`${compact ? 'w-9 h-9' : 'w-6 h-6'} rounded flex items-center justify-center text-[#A99DBF] hover:text-white active:translate-y-px`} style={{ background: C.raised, border: `1px dashed ${C.line}` }}><Plus className="w-3.5 h-3.5" aria-hidden="true" /></button>}
          {sel >= EQ_BANDS && <button onClick={removeSel} aria-label={`Remove band ${sel + 1} from ${name} EQ`} title={`Remove band ${sel + 1}`}
            className={`${compact ? 'w-9 h-9' : 'w-6 h-6'} rounded flex items-center justify-center text-[#A99DBF] hover:text-white active:translate-y-px`} style={{ background: C.raised, border: `1px solid ${C.line}` }}><Trash2 className="w-3.5 h-3.5" aria-hidden="true" /></button>}
        </div>
        <div className="basis-full min-w-0 flex items-center gap-1.5">
          <Toggle on={cur.on} onClick={() => put(sel, { on: !cur.on }, !cur.on)} label={`${name} EQ band ${sel + 1} on`} color={EQ_COLORS[sel]}>On</Toggle>
          {setListen && <Toggle on={listen === sel} onClick={() => { const on = listen !== sel; setListen(on ? sel : null); onHint(on ? `Listening to ${name} EQ band ${sel + 1}: only the part of the sound it works on. Press Listen again for the whole sound.` : `${name}: the whole sound again.`); }}
            label={`Listen to ${name} EQ band ${sel + 1} on its own`} title="Listen: hear only the part of the sound this band works on, to find the spot by ear" color={C.text}><Headphones className="w-3 h-3" aria-hidden="true" /></Toggle>}
          <select value={cur.type} onChange={e => retype(e.target.value as EqType)} aria-label={`${name} EQ band ${sel + 1} shape`} className="h-7 px-1.5 rounded text-xs text-white flex-1 min-w-0" style={field}>
            {EQ_TYPES.map(([t, l]) => <option key={t} value={t}>{l}</option>)}
          </select>
          <select value={cur.ch ?? 'st'} onChange={e => { const ch = e.target.value as EqChan; put(sel, { ch }); if (mono && ch === 'side') onHint(`${name} is mono, so it has nothing on its sides: this band will not change it.`); }} aria-label={`${name} EQ band ${sel + 1} works on`} className="h-7 px-1.5 rounded text-xs text-white w-[78px] shrink-0" style={field}
            title="Stereo: the whole sound. Mid: only what sits in the middle (kick, bass, lead vocal). Side: only what is out wide (reverb, doubles, wide synths).">
            {EQ_CHANS.map(([c, l]) => <option key={c} value={c}>{l}</option>)}
          </select>
        </div>
        <div className="basis-full flex items-start gap-1.5">
          <Dial name="Freq" text={hzText(cur.hz)} value={Math.log2(cur.hz)} min={Math.log2(EQ_HZ[0])} max={Math.log2(EQ_HZ[1])} reset={Math.log2(1000)} onChange={v => put(sel, { hz: +(2 ** v).toPrecision(3) })} label={`${name} EQ band ${sel + 1} frequency`} color="#8FA8FF" format={v => hzText(2 ** v)} />
          {hasGain(cur.type) && <Dial name="Gain" text={dbText(cur.gain)} bipolar value={cur.gain} min={-EQ_GAIN} max={EQ_GAIN} reset={0} onChange={v => put(sel, { gain: Math.abs(v) < 0.3 ? 0 : Math.round(v * 10) / 10 })} label={`${name} EQ band ${sel + 1} gain`} color={C.amber} format={dbText} />}
          <Dial name={qn === 'resonance' ? 'Reson.' : qn === 'slope' ? 'Slope' : 'Width'} text={cur.q.toFixed(2)} value={Math.log2(cur.q)} min={Math.log2(qLo)} max={Math.log2(qHi)} reset={Math.log2(qDefault(cur.type))} onChange={v => put(sel, { q: 2 ** v })} label={`${name} EQ band ${sel + 1} ${qn}`} color={C.lcd} format={v => (2 ** v).toFixed(2)} />
          {isCut(cur.type) && <Toggle on={!!cur.steep} onClick={() => put(sel, { steep: !cur.steep })} label={`${name} EQ band ${sel + 1} steep cut`} title="Steep: the cut falls at 24 dB an octave, twice as fast" color={C.amber}>24 dB</Toggle>}
          {canDyn(cur.type) && <Toggle on={dynOn(cur)} onClick={() => put(sel, { dyn: { ...(cur.dyn ?? DYN0), on: !dynOn(cur) } })} label={`${name} EQ band ${sel + 1} dynamic`} title="Dynamic: the band only moves when its own frequencies get loud. Tames a harsh vocal or a booming 808 without dulling the rest." color={C.amber}>Dyn</Toggle>}
        </div>
        {dynOn(cur) && <div className="basis-full flex items-start gap-1.5">
          <Dial name="Thresh" text={`${Math.round(cur.dyn!.thr)} dB`} value={cur.dyn!.thr} min={DYN_THR[0]} max={DYN_THR[1]} reset={DYN0.thr} onChange={v => putDyn({ thr: Math.round(v) })} label={`${name} EQ band ${sel + 1} dynamic threshold`} color={C.hot} format={v => `${Math.round(v)} dB`} />
          <Dial name="Range" text={dbText(cur.dyn!.range)} bipolar value={cur.dyn!.range} min={-DYN_RANGE} max={DYN_RANGE} reset={DYN0.range} onChange={v => putDyn({ range: Math.round(v * 2) / 2 })} label={`${name} EQ band ${sel + 1} dynamic range`} color={C.amber} format={dbText} />
          <p className="flex-1 min-w-0 text-[10px] text-[#A99DBF] leading-tight">Louder than the threshold, the band moves by up to the range.</p>
        </div>}
      </div>
      </div>
    </div>
  );
}

/** A knob with its name and value under it */
export function Dial({ name, text, ...k }: Omit<Parameters<typeof Knob>[0], 'size'> & { name: string; text: string }) {
  return (
    <div className="flex flex-col items-center gap-0.5 w-[52px]">
      <Knob size={28} {...k} />
      <span className="text-[10px] text-[#A99DBF] leading-none">{name}</span>
      <span className="text-[10px] font-mono leading-none tabular-nums whitespace-nowrap" style={{ color: C.text }}>{text}</span>
    </div>
  );
}
