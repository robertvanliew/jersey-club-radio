// Studio dock panels: the sound browser, the mixer and the clip panel.
import { useState } from 'react';
import { Play, Square, Plus, Download, FileMusic, FileAudio, Trash2, Link2, Repeat, Scissors } from 'lucide-react';
import { KEY_NAMES, FADE_SHAPES, FADE_LENGTHS, fadesOf, type LibLoop, type LibPattern, type Ev, type FadeShape } from '../../lib/studio';
import { keyShiftFull, keyLabel, camelot } from '../../lib/key';
import { C, Fader, Knob, Meter, Toggle, Waveform, clamp, filterText, toolBtn, toolStyle, COMP0, DUCK0, DELAY0, DELAY_TIMES, delayToneHz, BAND_NAMES, type AudioTrack, type Comp, type Duck, type Delay } from './ui';
import { EqPanel, EqTools, Dial } from './EqPanel';
import { eqOf, eqActive, type Eq } from '../../lib/eq';

// ── Sounds: the site's loops (preview in tempo, drag onto the timeline) and MIDI patterns ──
export const LOOP_MIME = 'application/x-jcr-loop';

export function SoundBrowser({ loops, patterns, previewId, bpm, playing, busy, onPreview, onAdd, onAddKit, onLoadPattern, onImportMidi, compact = false }: {
  compact?: boolean;
  loops: LibLoop[]; patterns: LibPattern[]; previewId: string | null; bpm: number; playing: boolean; busy: boolean;
  onPreview: (l: LibLoop) => void; onAdd: (l: LibLoop) => void; onAddKit: (kit: string) => void; onLoadPattern: (p: LibPattern) => void; onImportMidi: (f: File[]) => void;
}) {
  const kits = [...new Set(loops.map(l => l.kit))];
  return (
    <div className="p-3 grid gap-4" style={{ gridTemplateColumns: compact ? 'minmax(0, 1fr)' : 'minmax(0, 2fr) minmax(0, 1fr)' }}>
      <div className="flex flex-col gap-3 min-w-0">
        {kits.map(kit => {
          const items = loops.filter(l => l.kit === kit);
          return (
            <div key={kit}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-2">
                <h3 className="text-sm font-bold text-white">{kit}</h3>
                <span className="text-[11px] text-[#8F82A8] font-mono">{items[0].bpm} BPM, {items[0].bars} bars, {items.length} stems, ACIDized</span>
                <button onClick={() => onAddKit(kit)} disabled={busy} className={`${toolBtn} h-7 ml-auto`} style={toolStyle}><Plus className="w-3.5 h-3.5" aria-hidden="true" /> Add the whole kit</button>
              </div>
              <ul className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${compact ? 2 : 3}, minmax(0, 1fr))` }}>
                {items.map(l => {
                  const on = previewId === l.id;
                  return (
                    <li key={l.id} draggable onDragStart={e => { e.dataTransfer.setData(LOOP_MIME, l.id); e.dataTransfer.effectAllowed = 'copy'; }}
                      className={`flex items-center gap-2 ${compact ? 'h-11' : 'h-9'} px-1.5 rounded-md cursor-grab`}
                      style={{ background: on ? 'rgba(62,230,176,0.1)' : C.raised, border: `1px solid ${on ? 'rgba(62,230,176,0.6)' : C.line}` }}
                      title="Drag onto the timeline, or press + to add it at the cursor">
                      <button onClick={() => onPreview(l)} aria-pressed={on} aria-label={`${on ? 'Stop' : 'Preview'} ${l.kit} ${l.name}`}
                        title={on ? 'Stop the preview' : `Preview at ${bpm} BPM${playing ? ', in time with your song' : ''}`}
                        className="w-7 h-7 rounded flex items-center justify-center shrink-0" style={{ background: on ? C.lcd : C.well, color: on ? '#05030A' : C.lcd }}>
                        {on ? <Square className="w-3 h-3 fill-current" aria-hidden="true" /> : <Play className="w-3 h-3 fill-current" aria-hidden="true" />}
                      </button>
                      <span className="text-xs font-semibold flex-1 truncate">{l.name}</span>
                      <a href={l.url} download className={`text-[#A99DBF] hover:text-white px-1 ${compact ? 'hidden' : ''}`} aria-label={`Download ${l.kit} ${l.name} WAV`} title="Download the WAV"><Download className="w-3.5 h-3.5" aria-hidden="true" /></a>
                      <button onClick={() => onAdd(l)} disabled={busy} aria-label={`Add ${l.kit} ${l.name} at the cursor`} className="w-7 h-7 rounded flex items-center justify-center hover:bg-[#251C37] shrink-0" style={toolStyle}>
                        <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>

      <div className="min-w-0">
        <div className="flex items-center gap-2 mb-2">
          <h3 className="text-sm font-bold text-white">Drum patterns</h3>
          <label className={`${toolBtn} h-7 ml-auto cursor-pointer`} style={toolStyle}>
            <FileMusic className="w-3.5 h-3.5" aria-hidden="true" /> Import MIDI
            <input type="file" accept=".mid,.midi,audio/midi" multiple className="sr-only" onChange={e => { if (e.target.files) onImportMidi(Array.from(e.target.files)); e.target.value = ''; }} />
          </label>
        </div>
        <ul className="flex flex-col gap-1.5">
          {patterns.map(lp => (
            <li key={lp.id} className="px-2.5 py-2 rounded-md" style={{ background: C.raised, border: `1px solid ${C.line}` }}>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold text-white">{lp.name}</span>
                <span className="text-[11px] font-mono text-[#8F82A8]">{lp.bpm} BPM</span>
                <button onClick={() => onLoadPattern(lp)} disabled={busy} className={`${toolBtn} h-7 ml-auto`} style={{ background: 'rgba(157,0,255,0.25)', border: '1px solid #9D00FF' }}>Load</button>
              </div>
              <p className="text-[11px] text-[#A99DBF] mt-0.5">{lp.note}</p>
              <div className="flex items-center gap-1 mt-1.5 text-[11px] text-[#A99DBF]">
                <span>MIDI files:</span>
                {lp.files.map(f => {
                  const drum = f.match(/-([a-z]+)\.mid$/)?.[1] ?? 'file';
                  return <a key={f} href={f} download className="px-1.5 h-6 rounded flex items-center hover:text-white" style={toolStyle} aria-label={`Download ${lp.name} ${drum} MIDI`}>{drum}</a>;
                })}
              </div>
            </li>
          ))}
        </ul>
        <p className="text-[11px] text-[#8F82A8] mt-3">Made by Jersey Club Radio. Free to use in your own music.</p>
      </div>
    </div>
  );
}

// ── Mixer: a strip per track and a master, each with a fader, pan, mute, solo and a meter, and
// beside them the highlighted track's effects, a tab each: the six-band EQ, the three-band
// compressor, the sidechain and the tempo-synced delay ──
export type FxTab = 'eq' | 'comp' | 'duck' | 'delay';
type StripFx = { filter: number; verb: number; eq: Eq; comp: Comp; duck: Duck; delay: Delay };
export type Strip = { id: string; name: string; color: string; /** a mono track: all middle, no sides */ mono?: boolean; vol: number; pan: number; mute: boolean; solo: boolean; set: (p: Partial<{ vol: number; pan: number; mute: boolean; solo: boolean } & StripFx>) => void } & Partial<StripFx>;

const db = (v: number) => `${v > 0 ? '+' : ''}${(Math.round(v * 10) / 10).toFixed(1)} dB`;
/** Whose effects these are, the EQ's own switch and presets (on a wide screen), and the effect tabs */
function FxHead({ name, color, tabs, tab, setTab, eq, setEq, onHint, compact }: {
  name: string; color: string; tabs: [FxTab, string, boolean][]; tab: FxTab; setTab: (t: FxTab) => void; eq: Eq; setEq: (e: Eq) => void; onHint: (t: string) => void; compact?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 mb-2.5">
      <h3 data-fx-name="" className={`truncate font-bold ${compact ? 'min-w-0 basis-full text-sm' : 'flex-1 min-w-[90px] text-[13px]'}`} title={`Effects on ${name}`} style={{ color }}><span className="sr-only">Effects on </span>{name}</h3>
      {!compact && tab === 'eq' && <EqTools name={name} eq={eq} set={setEq} onHint={onHint} />}
      <div role="tablist" aria-label="Effects" className="flex gap-1 ml-auto shrink-0">
        {tabs.map(([id, label, on]) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} title={`${label}${on ? ' (on)' : ''}`}
            className={`${compact ? 'h-9' : 'h-7'} px-2.5 rounded-md text-[11px] font-bold flex items-center gap-1.5`}
            style={{ background: tab === id ? C.raisedHover : C.raised, color: tab === id ? C.text : C.dim, border: `1px solid ${tab === id ? color : C.line}` }}>
            {label}{on && <span className="sr-only"> (on)</span>}<span aria-hidden="true" className="w-1.5 h-1.5 rounded-sm" style={{ background: on ? C.lcd : C.line }} />
          </button>
        ))}
      </div>
    </div>
  );
}
/** The master's EQ: the whole mix, before the master fader */
type Listen = { id: string; band: number } | null;
function MasterFx({ eq, set, onHint, spectrum, compact, listen, setListen }: { eq: Eq; set: (e: Eq) => void; onHint: (t: string) => void; spectrum?: (id: string) => { db: Float32Array; sr: number } | null; compact?: boolean; listen?: Listen; setListen?: (l: Listen) => void }) {
  return (
    <div data-fx="master" className="p-3 min-w-0">
      <FxHead name="Master" color={C.text} tabs={[['eq', 'EQ', eqActive(eq)]]} tab="eq" setTab={() => { }} eq={eq} setEq={set} onHint={onHint} compact={compact} />
      <EqPanel name="Master" color={C.accent} eq={eq} set={set} spectrum={spectrum ? () => spectrum('master') : undefined} onHint={onHint} compact={compact} tools={!!compact}
        listen={listen?.id === 'master' ? listen.band : null} setListen={setListen ? b => setListen(b == null ? null : { id: 'master', band: b }) : undefined} />
      {compact && <p className="mt-2 text-xs text-[#A99DBF] leading-snug">This EQ works on the whole mix. The glue compressor and the limiter come after it and are always on.</p>}
    </div>
  );
}
/** One drum of the beat, for its own EQ */
export type Drum = { lane: string; name: string; color: string; eq: Eq; set: (e: Eq) => void };
/** The highlighted track's effects. Turning any knob switches that effect on. */
function FxPanel({ s, sources, register, onHint, tab, setTab, spectrum, compact, listen, setListen, drums, drum = null, setDrum }: {
  listen?: Listen; setListen?: (l: Listen) => void;
  /** The Beat track only: each drum has an EQ of its own, before the Beat's */
  drums?: Drum[]; drum?: string | null; setDrum?: (lane: string | null) => void;
  s: Strip; sources: { id: string; name: string }[]; register: (id: string, el: HTMLElement | null) => void; onHint: (t: string) => void;
  tab: FxTab; setTab: (t: FxTab) => void; spectrum?: (id: string) => { db: Float32Array; sr: number } | null; compact?: boolean;
}) {
  const eq = eqOf(s.eq), comp = s.comp ?? COMP0, duck = s.duck ?? DUCK0, delay = s.delay ?? DELAY0;
  const ducked = !!duck.src && duck.amt > 0 && duck.bands.some(Boolean);
  // The Beat's EQ tab holds a picker: the whole beat, or one drum on its own
  const picks = s.id === 'beat' && drums ? drums : null, d = picks?.find(x => x.lane === drum) ?? null;
  const eqShown = d ? d.eq : eq, setEqShown = d ? d.set : (next: Eq) => s.set({ eq: next });
  const eqId = d ? `lane:${d.lane}` : s.id, eqName = d ? d.name : s.name, eqColor = d ? d.color : s.color;
  const tabs: [FxTab, string, boolean][] = [['eq', 'EQ', eqActive(eq)], ['comp', 'Compressor', comp.on], ['duck', 'Sidechain', ducked], ['delay', 'Delay', delay.on]];
  const setComp = (p: Partial<Comp>) => s.set({ comp: { ...comp, on: true, ...p } });
  const setDelay = (p: Partial<Delay>) => s.set({ delay: { ...delay, on: true, ...p } });
  const timeText = (t: number) => DELAY_TIMES.find(([v]) => v === t)?.[1] ?? `${t} beats`;
  const setDuck = (p: Partial<Duck>) => s.set({ duck: { ...duck, ...p } });
  const at = <T,>(list: T[], i: number, v: T) => list.map((x, k) => (k === i ? v : x));
  const row = 'flex flex-wrap items-start gap-x-3 gap-y-2 py-2.5';
  const others = sources.filter(x => x.id !== s.id && !(s.id === 'beat' && x.id === 'kick'));
  return (
    <div data-fx="" className="p-3 min-w-0">
      <FxHead name={s.name} color={s.color} tabs={tabs} tab={tab} setTab={setTab} eq={eqShown} setEq={setEqShown} onHint={onHint} compact={compact} />

      {tab === 'eq' && picks && (
        <div role="group" aria-label="Which EQ" className="flex flex-wrap items-center gap-1 mb-2.5" data-drum-picker="">
          <span className={`${compact ? 'text-xs' : 'text-[11px]'} text-[#A99DBF] mr-1`}>EQ for</span>
          {[{ lane: '', name: 'Whole beat', color: s.color, eq, set: setEqShown }, ...picks].map(x => {
            const on = (x.lane || null) === (d?.lane ?? null), lit = eqActive(x.eq);
            return (
              <button key={x.lane || 'beat'} onClick={() => setDrum?.(x.lane || null)} aria-pressed={on} aria-label={`${x.name} EQ${lit ? ' (on)' : ''}`} title={x.lane ? `${x.name} on its own, before the Beat’s EQ` : 'The whole beat, every drum together'}
                className={`${compact ? 'h-8 px-2.5 text-xs' : 'h-6 px-2 text-[11px]'} rounded font-bold flex items-center gap-1`}
                style={{ background: on ? C.raisedHover : C.raised, color: on ? C.text : C.dim, border: `1px solid ${on ? x.color : C.line}` }}>
                {x.name}{lit && <span className="sr-only"> on</span>}{lit && <span aria-hidden="true" className="w-1.5 h-1.5 rounded-sm" style={{ background: x.color }} />}
              </button>
            );
          })}
        </div>
      )}
      {tab === 'eq' && <EqPanel key={eqId} name={eqName} color={eqColor} eq={eqShown} set={setEqShown} spectrum={spectrum ? () => spectrum(eqId) : undefined} onHint={onHint} compact={compact} tools={!!compact} mono={d ? true : s.mono}
        listen={listen?.id === eqId ? listen.band : null} setListen={setListen ? b => setListen(b == null ? null : { id: eqId, band: b }) : undefined} />}

      {tab === 'comp' && <div className={row}>
        <div className="w-[76px] shrink-0 flex flex-col gap-1">
          <Toggle on={comp.on} onClick={() => s.set({ comp: { ...comp, on: !comp.on } })} label={`${s.name} three-band compressor`} title="Three-band compressor: evens out the lows, mids and highs separately">Comp</Toggle>
          <span className="text-[10px] text-[#8F82A8] leading-tight">3 bands, 4:1</span>
        </div>
        {BAND_NAMES.map((b, i) => (
          <div key={b} className="flex items-start gap-1 px-1.5 py-1 rounded" style={{ background: C.raised, border: `1px solid ${C.line}` }}>
            <div className="flex flex-col items-center gap-1 pt-0.5">
              <span className="text-[10px] font-bold text-white leading-none">{b}</span>
              <Meter id={`gr:${s.id}:${i}`} register={register} vertical className="w-1.5" style={{ height: 34 }} />
            </div>
            <Dial name="Thresh" text={`${Math.round(comp.thr[i])} dB`} value={comp.thr[i]} min={-48} max={0} reset={-18} onChange={v => setComp({ thr: at(comp.thr, i, Math.round(v)) })} label={`${s.name} ${b.toLowerCase()} band threshold`} color={C.hot} format={v => `${Math.round(v)} dB`} onHint={onHint} />
            <Dial name="Gain" text={db(comp.gain[i])} bipolar value={comp.gain[i]} min={-12} max={12} reset={0} onChange={v => setComp({ gain: at(comp.gain, i, Math.abs(v) < 0.3 ? 0 : v) })} label={`${s.name} ${b.toLowerCase()} band gain`} color={C.lcd} format={db} onHint={onHint} />
          </div>
        ))}
        <p className="basis-full text-[10px] text-[#8F82A8] leading-tight">Lower a band’s threshold until its meter moves: that band is being evened out. Gain brings it back up.</p>
      </div>}

      {tab === 'duck' && <div className={row}>
        <div className="shrink-0 flex flex-col gap-1">
          <span className="text-[11px] font-bold text-white">Sidechain</span>
          <label className="text-[10px] text-[#A99DBF] flex flex-col gap-1">Duck when this plays
            <select value={duck.src ?? ''} onChange={e => { setDuck({ src: e.target.value || null }); onHint(e.target.value ? `${s.name} ducks whenever ${others.find(x => x.id === e.target.value)?.name ?? 'it'} plays.` : `${s.name}: sidechain off.`); }}
              aria-label={`${s.name} sidechain source`} className="h-7 px-1.5 rounded text-xs text-white max-w-[150px]" style={{ background: C.well, border: `1px solid ${C.line}` }}>
              <option value="">Off</option>
              {others.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </label>
        </div>
        <Dial name="Amount" text={`${Math.round(duck.amt * 100)}%`} value={duck.amt} min={0} max={1} reset={0.7} onChange={v => setDuck({ amt: v })} label={`${s.name} sidechain amount`} color={C.hot} format={v => `${Math.round(v * 100)}%`} onHint={onHint} />
        <Dial name="Release" text={duck.rel < 0.34 ? 'fast' : duck.rel < 0.67 ? 'medium' : 'slow'} value={duck.rel} min={0} max={1} reset={0.5} onChange={v => setDuck({ rel: v })} label={`${s.name} sidechain release`} color="#8FA8FF" format={v => (v < 0.34 ? 'fast' : v < 0.67 ? 'medium' : 'slow')} onHint={onHint} />
        <div className="flex flex-col gap-1">
          <span className="text-[10px] text-[#A99DBF]">Bands that duck</span>
          <div className="flex gap-1">
            {BAND_NAMES.map((b, i) => <Toggle key={b} on={duck.bands[i]} onClick={() => setDuck({ bands: at(duck.bands, i, !duck.bands[i]) })} label={`Duck the ${b.toLowerCase()} band`} color={C.amber}>{b}</Toggle>)}
          </div>
          <span className="text-[10px] text-[#8F82A8] leading-tight max-w-[170px]">Low only keeps a bass out of the kick’s way and leaves the rest alone.</span>
        </div>
        <p className="basis-full text-[10px] text-[#8F82A8] leading-tight">{duck.src ? `${s.name} dips each time ${others.find(x => x.id === duck.src)?.name ?? 'the source'} plays, then comes back.` : `Pick what ${s.name} should make room for. The classic move: an 808 or a pad ducking on the kick drum.`}</p>
      </div>}

      {tab === 'delay' && <div className={row} data-delay-panel="">
        <div className="w-[76px] shrink-0 flex flex-col gap-1">
          <Toggle on={delay.on} onClick={() => { s.set({ delay: { ...delay, on: !delay.on } }); onHint(delay.on ? `${s.name}: delay off.` : `${s.name}: delay on, ${timeText(delay.time)} notes, in time with the song.`); }} label={`${s.name} delay`} title="Delay: repeats in time with the song">Delay</Toggle>
          <span className="text-[10px] text-[#8F82A8] leading-tight">follows the tempo</span>
        </div>
        <label className="text-[10px] text-[#A99DBF] flex flex-col gap-1">Time
          <select value={delay.time} onChange={e => { setDelay({ time: Number(e.target.value) }); onHint(`${s.name} delay: ${timeText(Number(e.target.value))} notes.`); }} aria-label={`${s.name} delay time`}
            className="h-7 px-1.5 rounded text-xs text-white" style={{ background: C.well, border: `1px solid ${C.line}` }}>
            {DELAY_TIMES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <Dial name="Feedback" text={`${Math.round(delay.fb * 100)}%`} value={delay.fb} min={0} max={0.9} reset={0.45} onChange={v => setDelay({ fb: v })} label={`${s.name} delay feedback`} color={C.hot} format={v => `${Math.round(v * 100)}%`} onHint={onHint} />
        <Dial name="Mix" text={`${Math.round(delay.mix * 100)}%`} value={delay.mix} min={0} max={1} reset={0.35} onChange={v => setDelay({ mix: v })} label={`${s.name} delay mix`} color={C.lcd} format={v => `${Math.round(v * 100)}%`} onHint={onHint} />
        <Dial name="Tone" text={`${(delayToneHz(delay.tone) / 1000).toFixed(1)} kHz`} value={delay.tone} min={0} max={1} reset={0.65} onChange={v => setDelay({ tone: v })} label={`${s.name} delay tone`} color={C.amber} format={v => `repeats darken above ${(delayToneHz(v) / 1000).toFixed(1)} kHz`} onHint={onHint} />
        <div className="flex flex-col gap-1">
          <Toggle on={delay.pingpong} onClick={() => setDelay({ pingpong: !delay.pingpong })} label={`${s.name} delay ping-pong`} color="#8FA8FF" title="Each repeat bounces to the other side">Ping-pong</Toggle>
          <span className="text-[10px] text-[#8F82A8] leading-tight max-w-[150px]">Repeats bounce left and right.</span>
        </div>
        <p className="basis-full text-[10px] text-[#8F82A8] leading-tight">Feedback is how many repeats, Mix how loud they are. Draw a Delay send envelope on the track (A) to bring the repeats in and out over the song.</p>
      </div>}
    </div>
  );
}

export function Mixer({ strips, master, setMaster, masterEq, setMasterEq, tab: fxTab, setTab: setFxTab, showMaster, setShowMaster, register, onHint, selectedId, onSelect, sources, spectrum, compact = false, listen, setListen, drums, drum, setDrum }: {
  /** The EQ band being listened to on its own, and on which track ('master' for the master EQ) */
  listen?: Listen; setListen?: (l: Listen) => void;
  /** Each drum of the beat with its own EQ, and which one the Beat's EQ tab shows (null: the whole beat) */
  drums?: Drum[]; drum?: string | null; setDrum?: (lane: string | null) => void;
  strips: Strip[]; master: number; setMaster: (v: number) => void; register: (id: string, el: HTMLElement | null) => void; onHint: (t: string) => void;
  masterEq: Eq; setMasterEq: (e: Eq) => void;
  /** Which effect is open, and whether the effects shown are the master's */
  tab: FxTab; setTab: (t: FxTab) => void; showMaster: boolean; setShowMaster: (on: boolean) => void;
  /** The highlighted track: its effects are the ones shown */
  selectedId: string | null; onSelect: (id: string) => void;
  /** What a track can be ducked by */
  sources: { id: string; name: string }[]; compact?: boolean;
  /** A track's live spectrum, drawn behind its EQ curve */
  spectrum?: (id: string) => { db: Float32Array; sr: number } | null;
}) {
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const cur = showMaster ? undefined : strips.find(s => s.id === selectedId) ?? strips[0];
  const len = compact ? 84 : 96; // fader and meter height: the whole strip has to fit the dock
  const active = (s: Strip) => eqActive(eqOf(s.eq)) || !!s.comp?.on || (!!s.duck?.src && s.duck.amt > 0) || !!s.delay?.on;
  const strip = (s: Strip) => (
    <div key={s.id} data-strip={s.id} className={`w-[88px] shrink-0 flex flex-col items-center py-2 rounded-md ${compact ? 'gap-1.5' : 'gap-1'}`} style={{ background: C.raised, border: `1px solid ${cur?.id === s.id ? s.color : C.line}` }}>
      {/* Two lines, so tracks that start with the same words can still be told apart */}
      <div className="w-full h-[26px] px-1 flex items-center justify-center"><span className="text-[11px] font-bold leading-[13px] text-center line-clamp-2 break-words" title={s.name} style={{ color: s.color }}>{s.name}</span></div>
      <div className="flex items-start gap-1">
        <div className="flex flex-col items-center gap-0.5">
          <Knob size={22} bipolar value={s.filter ?? 0} min={-1} max={1} reset={0} onChange={v => s.set({ filter: Math.abs(v) < 0.03 ? 0 : v })} label={`${s.name} filter`} color={C.amber} format={filterText} onHint={onHint} />
          <span className="text-[9px] text-[#A99DBF]">Filter</span>
        </div>
        <div className="flex flex-col items-center gap-0.5">
          <Knob size={22} value={s.verb ?? 0} min={0} max={1} reset={0} onChange={v => s.set({ verb: v })} label={`${s.name} reverb`} color={C.lcd} format={v => `${Math.round(v * 100)}%`} onHint={onHint} />
          <span className="text-[9px] text-[#A99DBF]">Reverb</span>
        </div>
        <div className="flex flex-col items-center gap-0.5">
          <Knob size={22} bipolar value={s.pan} min={-1} max={1} reset={0} onChange={v => s.set({ pan: Math.abs(v) < 0.04 ? 0 : v })} label={`${s.name} pan`} color="#8FA8FF"
            format={v => (Math.abs(v) < 0.04 ? 'centre' : `${Math.round(Math.abs(v) * 100)}% ${v < 0 ? 'left' : 'right'}`)} onHint={onHint} />
          <span className="text-[9px] text-[#A99DBF]">Pan</span>
        </div>
      </div>
      <div className="flex items-end gap-2">
        <Fader vertical length={len} value={s.vol} max={1.25} reset={0.8} onChange={v => s.set({ vol: v })} label={`${s.name} volume`} color={s.color} format={pct} onHint={onHint} />
        <Meter id={s.id} register={register} vertical className="w-2" style={{ height: len }} />
      </div>
      <span className="text-[10px] font-mono text-[#A99DBF] tabular-nums">{pct(s.vol)}</span>
      <div className="flex gap-1">
        <Toggle on={s.mute} onClick={() => s.set({ mute: !s.mute })} label={`Mute ${s.name}`} color={C.hot}>M</Toggle>
        <Toggle on={s.solo} onClick={() => s.set({ solo: !s.solo })} label={`Solo ${s.name}`} color={C.amber}>S</Toggle>
        <button onClick={() => onSelect(s.id)} aria-pressed={cur?.id === s.id} aria-label={`Effects on ${s.name}${active(s) ? ' (on)' : ''}`} title={`EQ, compressor and sidechain for ${s.name}`}
          className="h-6 px-1.5 rounded text-[11px] font-bold flex items-center gap-1"
          style={{ background: cur?.id === s.id ? C.raisedHover : C.raised, color: cur?.id === s.id ? C.text : C.dim, border: `1px solid ${cur?.id === s.id ? s.color : C.line}` }}>
          FX{active(s) && <span className="sr-only"> on</span>}{active(s) && <span aria-hidden="true" className="w-1.5 h-1.5 rounded-sm" style={{ background: C.lcd }} />}
        </button>
      </div>
    </div>
  );
  return (
    <div className={compact ? 'flex flex-col' : 'flex h-full'}>
      <div className={`p-3 flex gap-2 overflow-x-auto ${compact ? '' : 'flex-1 min-w-[300px]'}`}>
        {strips.map(strip)}
        <div className="w-px shrink-0 mx-1" style={{ background: C.line }} />
        <div data-strip="master" className={`w-[96px] shrink-0 flex flex-col items-center py-2 rounded-md ${compact ? 'gap-1.5' : 'gap-1'}`} style={{ background: C.panel, border: `1px solid ${showMaster ? C.text : C.accent}` }}>
          <span className="text-[11px] font-bold text-white">Master</span>
          <span className="flex-1 flex items-center text-[10px] text-[#A99DBF] text-center px-1.5 leading-tight" title="A glue compressor and a limiter are always on the master, after its EQ">Glue and limiter always on</span>
          <div className="flex items-end gap-2">
            <Fader vertical length={len} value={master} max={1.25} reset={1} onChange={setMaster} label="Master volume" color={C.accent} format={pct} onHint={onHint} />
            <Meter id="master" register={register} vertical className="w-2.5" style={{ height: len }} />
          </div>
          <span className="text-[10px] font-mono text-[#A99DBF] tabular-nums">{pct(master)}</span>
          <button onClick={() => setShowMaster(true)} aria-pressed={showMaster} aria-label={`Master EQ${eqActive(masterEq) ? ' (on)' : ''}`} title="EQ for the whole mix"
            className="h-6 px-2 rounded text-[11px] font-bold flex items-center gap-1"
            style={{ background: showMaster ? C.raisedHover : C.raised, color: showMaster ? C.text : C.dim, border: `1px solid ${showMaster ? C.text : C.line}` }}>
            EQ{eqActive(masterEq) && <span className="sr-only"> on</span>}{eqActive(masterEq) && <span aria-hidden="true" className="w-1.5 h-1.5 rounded-sm" style={{ background: C.lcd }} />}
          </button>
        </div>
      </div>
      {(cur || showMaster) && (
        <div className={compact ? '' : 'w-[680px] max-w-[62%] shrink-0 overflow-y-auto'} style={compact ? { borderTop: `1px solid ${C.line}` } : { borderLeft: `1px solid ${C.line}`, background: C.panel }}>
          {cur ? <FxPanel key={cur.id} s={cur} sources={sources} register={register} onHint={onHint} tab={fxTab} setTab={setFxTab} spectrum={spectrum} compact={compact} listen={listen} setListen={setListen} drums={drums} drum={drum} setDrum={setDrum} />
            : <MasterFx eq={masterEq} set={setMasterEq} onHint={onHint} spectrum={spectrum} compact={compact} listen={listen} setListen={setListen} />}
        </div>
      )}
    </div>
  );
}

// ── Clip panel: the selected audio track's waveform, tempo, key, stretch and ACID details, and the
// selected clip's own transpose and fades ──
const fadeText = (v: number) => (v >= 1 ? `${v} bar${v === 1 ? '' : 's'}` : `${+(v * 4).toFixed(2)} beat${v * 4 === 1 ? '' : 's'}`);
export function ClipPanel({ track, bpm, projectKey, projectMinor = null, update, onRemove, onExportAcid, onChop, clip = null, clipCount = 0, updateClip, compact = false }: {
  compact?: boolean; projectMinor?: boolean | null;
  /** The selected clip on this track, how many audio clips are selected in all, and a way to change them */
  clip?: Ev | null; clipCount?: number; updateClip?: (patch: Partial<Ev>) => void;
  track: AudioTrack | null; bpm: number; projectKey: number | null; update: (p: Partial<AudioTrack>) => void; onRemove: () => void; onExportAcid: () => void; onChop: () => void;
}) {
  if (!track) return <p className="p-4 text-sm text-[#A99DBF]">Select an audio track (click its name on the left) to set its tempo, key and how it follows the project.</p>;
  const t = track, beats = Math.round((t.buffer.duration * t.bpm) / 60);
  const pk = projectKey == null ? null : { root: projectKey, minor: projectMinor };
  const tk = t.root == null ? null : { root: t.root, minor: t.minor ?? null };
  const autoShift = t.followKey && pk && tk ? keyShiftFull(tk, pk) : 0;
  const keyFrom = !tk ? 'No clear key found (drums and one-shots have none). Pick one if it has one.'
    : { acid: 'From the ACID loop info in the file.', name: 'From the file name.', detected: `Detected from the audio${t.keyConf != null && t.keyConf < 0.65 ? ', worth checking' : ''}.`, manual: 'Set by you.', library: 'From the Jersey Club Radio library.' }[t.keyFrom ?? 'manual'];
  const fades = clip ? fadesOf(clip) : { fi: 0, fo: 0 }, cs = clip?.semis ?? 0;
  /** Fade lengths that fit this clip, plus the current one if it was dragged to something in between */
  const lengths = (cur: number, room: number) => [...FADE_LENGTHS.filter(([v]) => v <= room + 1e-9), ...(FADE_LENGTHS.some(([v]) => v === cur) ? [] : [[cur, fadeText(cur)] as [number, string]])].sort((x, y) => x[0] - y[0]);
  const fade = (side: 'in' | 'out') => {
    const len = side === 'in' ? fades.fi : fades.fo, room = clip ? clip.len - (side === 'in' ? fades.fo : fades.fi) : 0, shape = (side === 'in' ? clip?.fic : clip?.foc) ?? 'linear';
    return (
      <div className="flex items-center gap-1.5">
        <span className="text-[11px] text-[#A99DBF] w-14">Fade {side}</span>
        <select value={len} aria-label={`Fade ${side} length`} className={field} style={fieldStyle}
          onChange={e => updateClip?.(side === 'in' ? { fi: Number(e.target.value) } : { fo: Number(e.target.value) })}>
          {lengths(len, room).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <select value={shape} disabled={!len} aria-label={`Fade ${side} shape`} className={`${field} disabled:opacity-40`} style={fieldStyle}
          title="Linear: a straight line. Smooth: eases in and out. Fast: most of the change comes first. Slow: most of it comes last."
          onChange={e => updateClip?.(side === 'in' ? { fic: e.target.value as FadeShape } : { foc: e.target.value as FadeShape })}>
          {FADE_SHAPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </div>
    );
  };
  const from = { acid: 'from the ACID loop info in the file', detected: t.confidence < 0.15 ? 'detected, worth checking' : 'detected from the audio', library: 'from the Jersey Club Radio library', manual: 'set by you', none: 'unknown, type it in' }[t.tempoFrom];
  const field = 'h-7 px-2 rounded text-xs text-white';
  const fieldStyle = { background: C.well, border: `1px solid ${C.line}` };
  return (
    <div className="p-3 grid gap-4" style={{ gridTemplateColumns: compact ? 'minmax(0, 1fr)' : 'repeat(3, minmax(0, 1fr))' }}>
      {t.blank && <p className="text-xs rounded-md px-3 py-2" style={{ gridColumn: '1 / -1', background: C.panel, border: `1px solid ${C.line}`, color: C.dim }}>This track is empty. Put the start marker where the take should begin, then press R or the mic button to record into it.</p>}
      {/* The whole file */}
      <div className="relative h-14 rounded overflow-hidden" data-clip-wave="" style={{ gridColumn: '1 / -1', background: C.well, border: `1px solid ${C.line}` }} title={`${t.name}: the whole file`}>
        <Waveform peaks={t.peaks} color={t.color} />
      </div>

      {/* The selected clip: its own transpose and fades */}
      <div className="rounded-md px-3 py-2 flex flex-wrap items-center gap-x-5 gap-y-2" data-clip-box="" style={{ gridColumn: '1 / -1', background: C.panel, border: `1px solid ${clip ? t.color : C.line}` }}>
        {clip ? <>
          <div className="text-[11px] leading-tight">
            <span className="block font-bold text-white">{clipCount > 1 ? `${clipCount} clips selected` : `This clip: bars ${clip.start + 1} to ${clip.start + clip.len}`}</span>
            <span className="block text-[#8F82A8]">{clipCount > 1 ? 'Changes here apply to all of them.' : 'These change this clip only, not the whole track.'}</span>
          </div>
          <div className="flex items-center gap-1.5" title={t.mode === 'speed' ? 'Speed-up mode sets the pitch from the tempo, so transpose is off' : 'Move just this clip up or down in semitones'}>
            <span className="text-[11px] text-[#A99DBF]">Clip transpose</span>
            <button disabled={t.mode === 'speed'} onClick={() => updateClip?.({ semis: clamp(cs - 1, -12, 12) })} className="h-7 w-7 rounded text-sm hover:text-white disabled:opacity-40" style={toolStyle} aria-label="This clip down a semitone">−</button>
            <span className="w-10 text-center font-mono text-sm tabular-nums" aria-label="Clip transpose in semitones" style={{ color: C.lcd }}>{cs > 0 ? `+${cs}` : cs}</span>
            <button disabled={t.mode === 'speed'} onClick={() => updateClip?.({ semis: clamp(cs + 1, -12, 12) })} className="h-7 w-7 rounded text-sm hover:text-white disabled:opacity-40" style={toolStyle} aria-label="This clip up a semitone">+</button>
          </div>
          {fade('in')}{fade('out')}
        </> : <p className="text-[11px] text-[#A99DBF]">Click a clip on this track to transpose just that clip, or to fade it in and out. You can also drag the white handles at the top corners of a selected clip.</p>}
      </div>

      <div className="flex flex-col gap-2 min-w-0">
        <label className="text-[11px] text-[#A99DBF] flex flex-col gap-1">Track name
          <input value={t.name} onChange={e => update({ name: e.target.value.slice(0, 60) })} data-track-name="" className={field} style={fieldStyle} />
        </label>
        <p className="text-[11px] text-[#8F82A8] font-mono">{t.buffer.duration.toFixed(2)} s, {t.buffer.sampleRate / 1000} kHz, {t.buffer.numberOfChannels === 1 ? 'mono' : 'stereo'}, {beats} beats</p>
        <div className="flex flex-wrap gap-2 mt-auto">
          <button onClick={onChop} className="h-8 px-3 rounded-md text-xs font-bold flex items-center gap-1.5 text-white" style={{ background: C.hot }} title="Slice this audio onto the 16 chop pads"><Scissors className="w-3.5 h-3.5" aria-hidden="true" /> Chop to pads</button>
          <button onClick={onExportAcid} className={`${toolBtn} h-8`} style={toolStyle} title="Save this clip as a WAV with its tempo, beats and key inside, for ACID, FL Studio and other DAWs"><FileAudio className="w-3.5 h-3.5" aria-hidden="true" /> Save as ACIDized WAV</button>
          <button onClick={onRemove} className={`${toolBtn} h-8`} style={toolStyle}><Trash2 className="w-3.5 h-3.5" aria-hidden="true" /> Remove track</button>
        </div>
      </div>

      <div className="flex flex-col gap-2 min-w-0">
        <div className="text-[11px] text-[#A99DBF]">Its tempo</div>
        <div className="flex items-center gap-1.5">
          <input type="number" min={40} max={220} step={0.01} value={t.bpm} aria-label={`${t.name} original tempo`}
            onChange={e => update({ bpm: clamp(Number(e.target.value) || 0, 0, 220), tempoFrom: 'manual' })}
            className={`${field} w-20 font-mono`} style={{ ...fieldStyle, color: C.lcd }} />
          <span className="text-xs text-[#A99DBF]">BPM</span>
          <button onClick={() => update({ bpm: Math.round(t.bpm * 200) / 100, tempoFrom: 'manual' })} className="h-7 px-2 rounded text-xs hover:text-white" style={toolStyle} title="Read at half speed? Double it">×2</button>
          <button onClick={() => update({ bpm: Math.round(t.bpm * 50) / 100, tempoFrom: 'manual' })} className="h-7 px-2 rounded text-xs hover:text-white" style={toolStyle} title="Read at double speed? Halve it">÷2</button>
        </div>
        <p className="text-[11px] text-[#8F82A8]">{from}</p>
        <div className="flex flex-wrap gap-1.5">
          <Toggle on={t.lock} onClick={() => update({ lock: !t.lock })} label={`Follow the project tempo (${bpm} BPM)`}><Link2 className="w-3 h-3" aria-hidden="true" />Follow tempo</Toggle>
          <Toggle on={t.mode === 'speed'} onClick={() => update({ mode: t.mode === 'speed' ? 'stretch' : 'speed' })} label="Speed-up mode" color={C.amber}
            title="Speed-up: faster is higher, like a sped-up remix. Off: it keeps its pitch at any tempo.">Speed-up</Toggle>
          <Toggle on={t.loop} onClick={() => update({ loop: !t.loop })} label="Loop inside its clips"><Repeat className="w-3 h-3" aria-hidden="true" />Loop</Toggle>
        </div>
      </div>

      <div className="flex flex-col gap-2 min-w-0">
        <div className="text-[11px] text-[#A99DBF]">Key</div>
        <div className="flex items-center gap-2">
          <label className="text-[11px] text-[#A99DBF] flex items-center gap-1.5">Key
            <select value={t.root == null ? '' : t.minor == null ? `${t.root}` : `${t.root}:${t.minor ? 'm' : 'M'}`} aria-label={`${t.name} key`}
              onChange={e => { const [r, m] = e.target.value.split(':'); update({ root: r === '' ? null : Number(r), minor: m == null ? null : m === 'm', keyFrom: 'manual' }); }}
              className={field} style={fieldStyle}>
              <option value="">Unknown</option>
              {t.root != null && t.minor == null && <option value={`${t.root}`}>{KEY_NAMES[t.root]} (mode unknown)</option>}
              {KEY_NAMES.flatMap((k, i) => [false, true].map(minor => <option key={`${k}${minor}`} value={`${i}:${minor ? 'm' : 'M'}`}>{keyLabel({ root: i, minor }, false)}</option>))}
            </select>
          </label>
          {tk?.minor != null && <span className="font-mono text-sm font-bold" style={{ color: C.lcd }} title="Camelot code: neighbouring numbers, and A/B on the same number, mix in key">{camelot(tk.root, tk.minor)}</span>}
          <Toggle on={t.followKey} onClick={() => update({ followKey: !t.followKey })} label="Follow the project key" title="Transpose to the project key (needs a root note and a project key)">Follow key</Toggle>
        </div>
        <p className="text-[11px] text-[#8F82A8]">{keyFrom}</p>
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] text-[#A99DBF]">Track transpose</span>
          <button onClick={() => update({ semis: clamp(t.semis - 1, -12, 12) })} className="h-7 w-7 rounded text-sm hover:text-white" style={toolStyle} aria-label="Down a semitone">−</button>
          <span className="w-10 text-center font-mono text-sm tabular-nums" style={{ color: C.lcd }}>{t.semis > 0 ? `+${t.semis}` : t.semis}</span>
          <button onClick={() => update({ semis: clamp(t.semis + 1, -12, 12) })} className="h-7 w-7 rounded text-sm hover:text-white" style={toolStyle} aria-label="Up a semitone">+</button>
        </div>
        <p className="text-[11px] text-[#8F82A8]">
          {t.mode === 'speed' ? 'Speed-up mode sets the pitch from the tempo, so transpose is off.'
            : autoShift ? `Plays ${autoShift > 0 ? `${autoShift} up` : `${-autoShift} down`} to match ${keyLabel(pk, false)}, plus your transpose.`
              : t.followKey && t.root == null ? 'Set its key to follow the project key.' : 'Semitones change the pitch without changing the tempo.'}
        </p>
      </div>
    </div>
  );
}
