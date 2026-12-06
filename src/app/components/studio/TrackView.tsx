// The Studio's track view: track headers down the left, a bar timeline on the right, clips
// ("events") painted onto tracks. Draw paints a track's loop across bars, Select moves and
// resizes clips, Erase cuts them. A loop strip above the bar numbers sets the loop region.
import { useRef, useState } from 'react';
import { X, Plus } from 'lucide-react';
import { paint, erase, LANE_COLOR, type Ev, type Hit } from '../../lib/studio';
import { C, Fader, Knob, Meter, Toggle, Waveform, clamp, toolBtn, toolStyle, type AudioTrack, type BeatTrack } from './ui';
import { LOOP_MIME } from './Panels';
import { PAD_COLORS, type ChopStep } from '../../lib/chops';

export const HEAD = 236; // px: the track header column
export const COMPACT_HEAD = 124; // on phones and narrow tablets
const ROW = 66;
export type Tool = 'draw' | 'select' | 'erase';
type Ghost = { id: string; idx: number; start: number; len: number; kind: 'paint' | 'erase' | 'move' | 'resize' };

export function TrackView(p: {
  bars: number; ppb: number; tool: Tool; bpm: number; beat: BeatTrack; tracks: AudioTrack[]; kicks: Hit[];
  selectedId: string | null; onSelect: (id: string) => void; setEvents: (id: string, evs: Ev[]) => void;
  updateBeat: (patch: Partial<BeatTrack>) => void; updateTrack: (id: string, patch: Partial<AudioTrack>) => void; removeTrack: (id: string) => void;
  cursor: number; setCursor: (bar: number) => void; loopOn: boolean; region: Ev; setRegion: (r: Ev) => void;
  onDropFiles: (files: File[], bar: number) => void; onDropLoop: (id: string, bar: number) => void; onAddAudio: (files: File[]) => void;
  playheadRef: React.RefObject<HTMLDivElement | null>; scrollRef: React.RefObject<HTMLDivElement | null>;
  register: (id: string, el: HTMLElement | null) => void; onHint: (t: string) => void;
  /** The selected clip, by track and start bar */
  clip: { id: string; start: number } | null; onSelectClip: (c: { id: string; start: number } | null) => void;
  /** Bar where a recording is running, drawn as a growing red clip */
  recording?: { id: string; start: number } | null;
  /** The chop track, once a sample has been chopped */
  chops?: { track: BeatTrack; steps: ChopStep[]; name: string } | null; updateChops: (patch: Partial<BeatTrack>) => void;
  /** Narrow screens: a slim track header (mixing moves to the Mixer tab) */
  compact?: boolean;
}) {
  const H = p.compact ? COMPACT_HEAD : HEAD;
  const lastPointer = useRef<string>('mouse');
  const { bars, ppb, tool } = p;
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const [regionDraft, setRegionDraft] = useState<Ev | null>(null);
  const [dropBar, setDropBar] = useState<number | null>(null);
  const timeline = useRef<HTMLDivElement>(null);
  const width = bars * ppb, barSec = 240 / p.bpm;
  const barAtX = (clientX: number) => { const r = timeline.current!.getBoundingClientRect(); return clamp(Math.floor((clientX - r.left) / ppb), 0, bars - 1); };
  const posAtX = (clientX: number) => (clientX - timeline.current!.getBoundingClientRect().left) / ppb;

  /** Follow the pointer until it is released, then commit */
  const track = (move: (e: PointerEvent) => void, up: (e: PointerEvent) => void) => {
    const mv = (e: PointerEvent) => move(e);
    const done = (e: PointerEvent) => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', done); window.removeEventListener('pointercancel', done); up(e); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', done); window.addEventListener('pointercancel', done);
  };

  const laneDown = (id: string, evs: Ev[], e: React.PointerEvent) => {
    lastPointer.current = e.pointerType;
    p.onSelect(id);
    if (e.button !== 0 || tool === 'select') return;
    e.preventDefault();
    const a = barAtX(e.clientX), kind = tool === 'draw' ? 'paint' : 'erase';
    let g: Ghost = { id, idx: -1, start: a, len: 1, kind };
    setGhost(g);
    track(ev => { const b = barAtX(ev.clientX); g = { ...g, start: Math.min(a, b), len: Math.abs(b - a) + 1 }; setGhost(g); },
      () => { p.setEvents(id, kind === 'paint' ? paint(evs, { start: g.start, len: g.len }) : erase(evs, g.start, g.len)); setGhost(null); });
  };

  const evDown = (id: string, evs: Ev[], idx: number, e: React.PointerEvent) => {
    lastPointer.current = e.pointerType;
    e.stopPropagation(); p.onSelect(id);
    if (e.button !== 0) return;
    const ev = evs[idx], touch = e.pointerType !== 'mouse';
    // On a touch screen the first tap only selects, so a swipe over a clip still scrolls the song
    if (touch && tool !== 'erase' && !(p.clip?.id === id && p.clip.start === ev.start)) { p.onSelectClip({ id, start: ev.start }); return; }
    e.preventDefault();
    if (tool === 'erase') { p.setEvents(id, evs.filter((_, i) => i !== idx)); p.onSelectClip(null); return; }
    p.onSelectClip({ id, start: ev.start });
    const x = posAtX(e.clientX), resize = (ev.start + ev.len - x) * ppb < (touch ? 22 : 9);
    const grab = x - ev.start;
    let g: Ghost = { id, idx, start: ev.start, len: ev.len, kind: resize ? 'resize' : 'move' };
    setGhost(g);
    track(m => {
      const px = posAtX(m.clientX);
      g = resize ? { ...g, len: clamp(Math.round(px) - ev.start, 1, bars - ev.start) } : { ...g, start: clamp(Math.round(px - grab), 0, bars - ev.len) };
      setGhost(g); p.onHint(resize ? `Clip length: ${g.len} bar${g.len > 1 ? 's' : ''}` : `Clip starts at bar ${g.start + 1}`);
    }, () => {
      if (g.start !== ev.start || g.len !== ev.len) { p.setEvents(id, paint(evs.filter((_, i) => i !== idx), { start: g.start, len: g.len, off: ev.off })); p.onSelectClip({ id, start: g.start }); }
      setGhost(null);
    });
  };

  const regionDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const a = barAtX(e.clientX);
    let r: Ev = { start: a, len: 1 };
    setRegionDraft(r);
    track(m => { const b = barAtX(m.clientX); r = { start: Math.min(a, b), len: Math.abs(b - a) + 1 }; setRegionDraft(r); },
      () => { p.setRegion(r); setRegionDraft(null); p.onHint(`Loop region: bars ${r.start + 1} to ${r.start + r.len}`); });
  };

  /** The clips on one track, with the in-progress drag drawn over them */
  const clips = (id: string, evs: Ev[], color: string, label: string, body: (ev: Ev) => React.ReactNode) => {
    const g = ghost?.id === id ? ghost : null;
    const shown = evs.map((ev, i) => ({ ev, i })).filter(x => !(g && (g.kind === 'move' || g.kind === 'resize') && g.idx === x.i));
    if (g && g.kind !== 'erase') shown.push({ ev: { start: g.start, len: g.len, off: g.idx >= 0 ? evs[g.idx]?.off : 0 }, i: -1 });
    return <>
      {shown.map(({ ev, i }) => (
        <div key={i < 0 ? 'ghost' : `${ev.start}-${i}`}
          onPointerDown={e => (i >= 0 ? evDown(id, evs, i, e) : undefined)}
          onContextMenu={e => { e.preventDefault(); if (i >= 0 && lastPointer.current === 'mouse') { p.setEvents(id, evs.filter((_, k) => k !== i)); p.onSelectClip(null); } }}
          className={`absolute top-1 bottom-1 rounded-[4px] overflow-hidden ${tool === 'erase' ? 'cursor-not-allowed' : 'cursor-grab'} ${i >= 0 && (tool === 'erase' || (p.clip?.id === id && p.clip.start === ev.start)) ? 'touch-none' : ''}`}
          style={{ left: ev.start * ppb, width: ev.len * ppb - 1, background: `linear-gradient(180deg, ${color}38, ${color}12 70%)`, border: `1px solid ${color}`, opacity: i < 0 ? 0.75 : 1, boxShadow: i >= 0 && p.clip?.id === id && p.clip.start === ev.start ? '0 0 0 2px #fff, 0 0 12px rgba(255,255,255,0.35)' : undefined, zIndex: i >= 0 && p.clip?.id === id && p.clip.start === ev.start ? 1 : undefined }}
          title={`${label}: bars ${ev.start + 1} to ${ev.start + ev.len}. Drag to move, drag the right edge to resize. S splits at the start marker, Ctrl+D duplicates, Delete or right-click removes.`}>
          <div className="h-4 px-1.5 text-[10px] font-bold truncate leading-4" style={{ background: color, color: '#07050C' }}>{label}</div>
          <div className="absolute inset-x-0 top-4 bottom-0 pointer-events-none">{body(ev)}</div>
          <span aria-hidden="true" className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize" style={{ background: `linear-gradient(90deg, transparent, ${color}66)` }} />
        </div>
      ))}
      {g?.kind === 'erase' && <div aria-hidden="true" className="absolute top-1 bottom-1 rounded-[4px] pointer-events-none" style={{ left: g.start * ppb, width: g.len * ppb, background: 'rgba(255,51,85,0.25)', border: '1px dashed #FF3355' }} />}
    </>;
  };

  const beatBody = (ev: Ev) => Array.from({ length: Math.min(ev.len, 128) }, (_, j) => {
    const half = (j + (ev.off ?? 0)) % 2;
    return p.kicks.filter(h => h.at >= half * 16 && h.at < half * 16 + 16).map((h, i) => (
      <span key={`${j}-${i}`} className="absolute bottom-1 w-[2px] rounded-[1px]" style={{ left: (j + (h.at - half * 16) / 16) * ppb + 2, height: `${(h.vel / 127) * 80}%`, background: LANE_COLOR.kick }} />
    ));
  });

  const chopBody = (ev: Ev) => Array.from({ length: Math.min(ev.len, 128) }, (_, j) => {
    const half = (j + (ev.off ?? 0)) % 2, steps = p.chops?.steps ?? [];
    return steps.slice(half * 16, half * 16 + 16).map((x, i) => x && (
      <span key={`${j}-${i}`} className="absolute top-1.5 bottom-1.5 rounded-[1px]" style={{ left: (j + i / 16) * ppb + 1, width: Math.max(2, ppb / 16 - 1.5), background: PAD_COLORS[x.pad], opacity: x.rat > 1 ? 1 : 0.8 }} />
    ));
  });

  const audioBody = (t: AudioTrack) => (ev: Ev) => {
    const ratio = t.lock && t.bpm > 0 ? p.bpm / t.bpm : 1;
    const loopBars = t.buffer.duration / ratio / barSec;
    // Where in the audio this clip starts: the first copy is drawn shifted left by that much
    const off = ev.off ?? 0, lead = t.loop ? off % loopBars : off;
    const reps = t.loop ? Math.min(256, Math.ceil((ev.len + lead) / loopBars)) : 1;
    return Array.from({ length: reps }, (_, k) => (
      <div key={k} className="absolute top-0 bottom-0" style={{ left: (k * loopBars - lead) * ppb, width: loopBars * ppb }}>
        {k > 0 && <span aria-hidden="true" className="absolute left-0 top-0 w-0 h-0" style={{ borderLeft: '4px solid transparent', borderRight: '4px solid transparent', borderTop: `5px solid ${t.color}`, marginLeft: -4 }} />}
        <Waveform peaks={t.peaks} color={t.mute ? '#4B3F60' : t.color} />
      </div>
    ));
  };

  const head = (num: number, id: string, name: string, sub: string, color: string, s: { vol: number; pan: number; mute: boolean; solo: boolean }, set: (x: Partial<typeof s>) => void, onRemove?: () => void) => p.compact ? (
    <div className="sticky left-0 z-10 shrink-0 px-2 py-1.5 flex flex-col justify-between"
      style={{ width: H, background: p.selectedId === id ? '#1C1530' : C.panel, borderRight: `1px solid ${C.line}`, boxShadow: `inset 3px 0 0 ${p.selectedId === id ? color : `${color}66`}` }}
      onPointerDown={() => p.onSelect(id)} title={sub}>
      <div className="flex items-center gap-1 min-w-0">
        <span className="text-[10px] font-bold font-mono shrink-0" style={{ color }}>{num}</span>
        <span className="text-xs font-bold truncate">{name}</span>
      </div>
      <div className="flex items-center gap-1">
        <Toggle on={s.mute} onClick={() => set({ mute: !s.mute })} label={`Mute ${name}`} color={C.hot}>M</Toggle>
        <Toggle on={s.solo} onClick={() => set({ solo: !s.solo })} label={`Solo ${name}`} color={C.amber}>S</Toggle>
        {onRemove && <button onClick={onRemove} aria-label={`Remove ${name}`} className="w-7 h-7 rounded flex items-center justify-center text-[#8F82A8]"><X className="w-3.5 h-3.5" aria-hidden="true" /></button>}
      </div>
      <Meter id={id} register={p.register} className="h-1" />
    </div>
  ) : (
    <div className="sticky left-0 z-10 shrink-0 px-2 py-1.5 flex flex-col gap-1 cursor-default"
      style={{ width: H, background: p.selectedId === id ? '#1C1530' : C.panel, borderRight: `1px solid ${C.line}`, boxShadow: p.selectedId === id ? `inset 3px 0 0 ${color}` : `inset 3px 0 0 ${color}66` }}
      onPointerDown={() => p.onSelect(id)}>
      <div className="flex items-center gap-1.5 min-w-0">
        <span className="w-5 h-5 rounded text-[10px] font-bold flex items-center justify-center shrink-0 font-mono" style={{ background: C.well, color }}>{num}</span>
        <div className="min-w-0 flex-1 leading-tight">
          <span className="block text-xs font-bold truncate" title={name}>{name}</span>
          <span className="block text-[10px] text-[#8F82A8] truncate">{sub}</span>
        </div>
        <Toggle on={s.mute} onClick={() => set({ mute: !s.mute })} label={`Mute ${name}`} color={C.hot}>M</Toggle>
        <Toggle on={s.solo} onClick={() => set({ solo: !s.solo })} label={`Solo ${name}`} color={C.amber}>S</Toggle>
        {onRemove && <button onClick={onRemove} aria-label={`Remove ${name}`} title="Remove track" className="w-5 h-6 rounded flex items-center justify-center text-[#8F82A8] hover:text-white"><X className="w-3.5 h-3.5" aria-hidden="true" /></button>}
      </div>
      <div className="flex items-center gap-2">
        <Fader value={s.vol} max={1.25} reset={0.8} length={104} onChange={v => set({ vol: v })} label={`${name} volume`} color={color} format={v => `${Math.round(v * 100)}%`} onHint={p.onHint} />
        <Knob size={20} bipolar value={s.pan} min={-1} max={1} reset={0} onChange={v => set({ pan: Math.abs(v) < 0.04 ? 0 : v })} label={`${name} pan`} color="#8FA8FF" format={v => (Math.abs(v) < 0.04 ? 'centre' : `${Math.round(Math.abs(v) * 100)}% ${v < 0 ? 'left' : 'right'}`)} onHint={p.onHint} />
        <Meter id={id} register={p.register} className="flex-1 h-1.5" />
      </div>
    </div>
  );

  const lane = (id: string, evs: Ev[], children: React.ReactNode) => (
    <div className="relative" style={{ width, background: p.selectedId === id ? 'rgba(157,0,255,0.05)' : undefined, touchAction: tool === 'select' ? 'pan-x pan-y' : 'none' }} onPointerDown={e => laneDown(id, evs, e)}>{children}</div>
  );
  const rowStyle = { height: ROW, borderBottom: `1px solid ${C.lineSoft}` };
  const gridBg = {
    // bar lines, beat lines, and every other 4 bars a faint band so phrases read at a glance
    backgroundImage: `linear-gradient(90deg, ${C.line} 1px, transparent 1px), linear-gradient(90deg, ${C.lineSoft} 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.022) 50%, transparent 50%)`,
    backgroundSize: `${ppb}px 100%, ${ppb / 4}px 100%, ${ppb * 8}px 100%`, backgroundPosition: `${H}px 0, ${H}px 0, ${H}px 0`, backgroundRepeat: 'repeat-y, repeat-y, repeat-y',
  };
  const region = regionDraft ?? p.region;
  const tempoText = (t: AudioTrack) => `${t.bpm ? `${Math.round(t.bpm * 10) / 10} BPM` : 'tempo unknown'}${t.lock ? (t.mode === 'speed' ? ', speed-up' : ', follows tempo') : ', free'}`;

  return (
    <div ref={p.scrollRef} className="relative h-full overflow-auto" style={{ background: C.frame }}
      onDragOver={e => {
        if (!e.dataTransfer.types.includes('Files') && !e.dataTransfer.types.includes(LOOP_MIME)) return;
        e.preventDefault(); setDropBar(timeline.current ? barAtX(e.clientX) : 0);
      }}
      onDragLeave={e => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDropBar(null); }}
      onDrop={e => {
        e.preventDefault(); const bar = timeline.current ? barAtX(e.clientX) : 0; setDropBar(null);
        const id = e.dataTransfer.getData(LOOP_MIME);
        if (id) p.onDropLoop(id, bar); else p.onDropFiles(Array.from(e.dataTransfer.files), bar);
      }}>
      <div className="relative" style={{ width: H + width, minHeight: '100%', ...gridBg }}>
        {/* Ruler: loop strip above bar numbers */}
        <div className="sticky top-0 z-20 flex" style={{ height: 36, background: C.panel, borderBottom: `1px solid ${C.line}` }}>
          <div className="sticky left-0 z-30 shrink-0 px-2 flex items-center gap-2" style={{ width: H, background: C.panel, borderRight: `1px solid ${C.line}` }}>
            <span className="text-[11px] font-bold text-white">Tracks</span>
            <label className={`${toolBtn} h-6 ml-auto cursor-pointer`} style={toolStyle}>
              <Plus className="w-3 h-3" aria-hidden="true" /> {p.compact ? 'Audio' : 'Add audio'}
              <input type="file" accept="audio/*,.mid,.midi" multiple className="sr-only" onChange={e => { if (e.target.files) p.onAddAudio(Array.from(e.target.files)); e.target.value = ''; }} />
            </label>
          </div>
          <div ref={timeline} className="relative" style={{ width }}>
            <div className="absolute inset-x-0 top-0 h-3.5 cursor-pointer touch-none" onPointerDown={regionDown} title="Drag here to set the loop region"
              style={{ background: C.well, borderBottom: `1px solid ${C.lineSoft}` }}>
              <div aria-hidden="true" className="absolute top-0.5 bottom-0.5 rounded-sm" style={{ left: region.start * ppb, width: region.len * ppb, background: p.loopOn ? C.amber : '#5A4A2A' }} />
            </div>
            <div className="absolute inset-x-0 top-3.5 bottom-0 cursor-pointer" onPointerDown={e => { p.setCursor(barAtX(e.clientX)); }} title="Click to move the start position">
              {Array.from({ length: bars }, (_, b) => (
                <span key={b} className="absolute top-0 bottom-0 pl-1 pt-1 text-[10px] font-mono" style={{ left: b * ppb, width: ppb, borderLeft: `1px solid ${b % 4 === 0 ? '#4A3D66' : C.line}`, color: b % 4 === 0 ? C.text : '#A99DBF' }}>
                  {(ppb >= 28 || b % 4 === 0) ? b + 1 : ''}
                  {ppb >= 40 && [1, 2, 3].map(q => <span key={q} aria-hidden="true" className="absolute bottom-0 w-px h-1.5" style={{ left: (q * ppb) / 4, background: C.line }} />)}
                </span>
              ))}
              <span aria-hidden="true" className="absolute bottom-0 w-0 h-0" style={{ left: p.cursor * ppb - 5, borderLeft: '5px solid transparent', borderRight: '5px solid transparent', borderBottom: `7px solid ${C.lcd}` }} />
            </div>
          </div>
        </div>

        {/* Beat track */}
        <div className="flex" style={rowStyle}>
          {head(1, 'beat', 'Beat', 'drum pattern from the beat editor', C.accent, p.beat, p.updateBeat)}
          {lane('beat', p.beat.events, clips('beat', p.beat.events, '#B44DFF', 'Beat', beatBody))}
        </div>

        {/* Chops track */}
        {p.chops && (
          <div className="flex" style={rowStyle}>
            {head(2, 'chops', 'Chops', `pads from ${p.chops.name}`, '#FF4FA3', p.chops.track, p.updateChops)}
            {lane('chops', p.chops.track.events, clips('chops', p.chops.track.events, '#FF4FA3', 'Chops', chopBody))}
          </div>
        )}

        {/* Audio tracks */}
        {p.tracks.map((t, i) => (
          <div key={t.id} className="flex" style={rowStyle}>
            {head(i + (p.chops ? 3 : 2), t.id, t.name, tempoText(t), t.color, t, x => p.updateTrack(t.id, x), () => p.removeTrack(t.id))}
            {lane(t.id, t.events, clips(t.id, t.events, t.color, t.name, audioBody(t)))}
          </div>
        ))}

        {/* A take being recorded */}
        {p.recording && <div aria-hidden="true" className="absolute pointer-events-none rounded-[4px] z-[4]" style={{ top: 36 + (p.tracks.length + 1 + (p.chops ? 1 : 0)) * ROW + 4, height: ROW - 8, left: H + p.recording.start * ppb, width: 'var(--rec-w, 0px)', background: 'rgba(255,51,85,0.25)', border: '1px solid #FF3355' }}>
          <div className="h-4 px-1.5 text-[10px] font-bold leading-4 truncate" style={{ background: '#FF3355', color: '#07050C' }}>Recording</div>
        </div>}

        {/* Drop row */}
        <div className="flex" style={{ height: 72 }}>
          <div className="sticky left-0 z-10 shrink-0 px-3 flex items-center text-[11px] text-[#8F82A8]" style={{ width: H, background: C.panel, borderRight: `1px solid ${C.line}` }}>
            {p.compact ? 'Add audio above, or loops from Sounds' : 'Drop loops, vocals or a song to flip anywhere on the timeline'}
          </div>
          <div className="relative" style={{ width }}>
            <div className="absolute inset-y-2 left-2 right-2 rounded-md flex items-center justify-center text-xs"
              style={{ border: `1px dashed ${dropBar !== null ? C.lcd : C.line}`, color: dropBar !== null ? C.lcd : C.faint }}>
              {dropBar !== null ? `Drop to start at bar ${dropBar + 1}` : 'Drop WAV, MP3 or MIDI files here, or drag a loop from Sounds'}
            </div>
          </div>
        </div>

        {/* Loop region shading, drop target bar, playhead */}
        {p.loopOn && <div aria-hidden="true" className="absolute top-9 bottom-0 pointer-events-none" style={{ left: H + region.start * ppb, width: region.len * ppb, background: 'rgba(255,176,32,0.05)', borderLeft: '1px solid rgba(255,176,32,0.35)', borderRight: '1px solid rgba(255,176,32,0.35)' }} />}
        {dropBar !== null && <div aria-hidden="true" className="absolute top-9 bottom-0 w-0.5 pointer-events-none" style={{ left: H + dropBar * ppb, background: C.lcd }} />}
        <div ref={p.playheadRef} aria-hidden="true" className="absolute top-0 bottom-0 w-px pointer-events-none z-[25]" style={{ left: H, transform: `translateX(${p.cursor * ppb}px)`, background: '#fff', boxShadow: '0 0 6px rgba(255,255,255,0.7)' }}>
          <span className="absolute top-[14px] -left-[5px] w-0 h-0" style={{ borderLeft: '5.5px solid transparent', borderRight: '5.5px solid transparent', borderTop: '7px solid #fff' }} />
        </div>
      </div>
    </div>
  );
}
