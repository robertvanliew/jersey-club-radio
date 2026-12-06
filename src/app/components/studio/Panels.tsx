// Studio dock panels: the sound browser, the mixer and the clip panel.
import { Play, Square, Plus, Download, FileMusic, FileAudio, Trash2, Link2, Repeat, Scissors } from 'lucide-react';
import { KEY_NAMES, type LibLoop, type LibPattern } from '../../lib/studio';
import { keyShiftFull, keyLabel, camelot } from '../../lib/key';
import { C, Fader, Knob, Meter, Toggle, clamp, filterText, toolBtn, toolStyle, type AudioTrack } from './ui';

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

// ── Mixer: a strip per track and a master, each with a fader, pan, mute, solo and a meter ──
export type Strip = { id: string; name: string; color: string; vol: number; pan: number; mute: boolean; solo: boolean; filter?: number; verb?: number; set: (p: Partial<{ vol: number; pan: number; mute: boolean; solo: boolean; filter: number; verb: number }>) => void };

export function Mixer({ strips, master, setMaster, register, onHint }: {
  strips: Strip[]; master: number; setMaster: (v: number) => void; register: (id: string, el: HTMLElement | null) => void; onHint: (t: string) => void;
}) {
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const strip = (s: Strip) => (
    <div key={s.id} className="w-[88px] shrink-0 flex flex-col items-center gap-1.5 py-2 rounded-md" style={{ background: C.raised, border: `1px solid ${C.line}` }}>
      <span className="w-full px-1.5 text-[11px] font-bold truncate text-center" title={s.name} style={{ color: s.color }}>{s.name}</span>
      <div className="flex items-start gap-2">
        <div className="flex flex-col items-center gap-0.5">
          <Knob size={22} bipolar value={s.filter ?? 0} min={-1} max={1} reset={0} onChange={v => s.set({ filter: Math.abs(v) < 0.03 ? 0 : v })} label={`${s.name} filter`} color={C.amber} format={filterText} onHint={onHint} />
          <span className="text-[9px] text-[#8F82A8]">Filter</span>
        </div>
        <div className="flex flex-col items-center gap-0.5">
          <Knob size={22} value={s.verb ?? 0} min={0} max={1} reset={0} onChange={v => s.set({ verb: v })} label={`${s.name} reverb`} color={C.lcd} format={v => `${Math.round(v * 100)}%`} onHint={onHint} />
          <span className="text-[9px] text-[#8F82A8]">Reverb</span>
        </div>
      </div>
      <Knob size={26} bipolar value={s.pan} min={-1} max={1} reset={0} onChange={v => s.set({ pan: Math.abs(v) < 0.04 ? 0 : v })} label={`${s.name} pan`} color="#8FA8FF"
        format={v => (Math.abs(v) < 0.04 ? 'centre' : `${Math.round(Math.abs(v) * 100)}% ${v < 0 ? 'left' : 'right'}`)} onHint={onHint} />
      <div className="flex items-end gap-2">
        <Fader vertical length={96} value={s.vol} max={1.25} reset={0.8} onChange={v => s.set({ vol: v })} label={`${s.name} volume`} color={s.color} format={pct} onHint={onHint} />
        <Meter id={s.id} register={register} vertical className="w-2" style={{ height: 96 }} />
      </div>
      <span className="text-[10px] font-mono text-[#A99DBF] tabular-nums">{pct(s.vol)}</span>
      <div className="flex gap-1">
        <Toggle on={s.mute} onClick={() => s.set({ mute: !s.mute })} label={`Mute ${s.name}`} color={C.hot}>M</Toggle>
        <Toggle on={s.solo} onClick={() => s.set({ solo: !s.solo })} label={`Solo ${s.name}`} color={C.amber}>S</Toggle>
      </div>
    </div>
  );
  return (
    <div className="p-3 flex gap-2 overflow-x-auto">
      {strips.map(strip)}
      <div className="w-px shrink-0 mx-1" style={{ background: C.line }} />
      <div className="w-[96px] shrink-0 flex flex-col items-center gap-2 py-2 rounded-md" style={{ background: C.panel, border: `1px solid ${C.accent}` }}>
        <span className="text-[11px] font-bold text-white">Master</span>
        <div className="h-[66px]" />
        <div className="flex items-end gap-2">
          <Fader vertical length={96} value={master} max={1.25} reset={1} onChange={setMaster} label="Master volume" color={C.accent} format={pct} onHint={onHint} />
          <Meter id="master" register={register} vertical className="w-2.5" style={{ height: 96 }} />
        </div>
        <span className="text-[10px] font-mono text-[#A99DBF] tabular-nums">{pct(master)}</span>
        <span className="text-[10px] text-[#8F82A8] text-center px-1 leading-tight">Glue and limiter on</span>
      </div>
    </div>
  );
}

// ── Clip panel: the selected audio track's tempo, key, stretch and ACID details ──
export function ClipPanel({ track, bpm, projectKey, projectMinor = null, update, onRemove, onExportAcid, onChop, compact = false }: {
  compact?: boolean; projectMinor?: boolean | null;
  track: AudioTrack | null; bpm: number; projectKey: number | null; update: (p: Partial<AudioTrack>) => void; onRemove: () => void; onExportAcid: () => void; onChop: () => void;
}) {
  if (!track) return <p className="p-4 text-sm text-[#A99DBF]">Select an audio track (click its name on the left) to set its tempo, key and how it follows the project.</p>;
  const t = track, beats = Math.round((t.buffer.duration * t.bpm) / 60);
  const pk = projectKey == null ? null : { root: projectKey, minor: projectMinor };
  const tk = t.root == null ? null : { root: t.root, minor: t.minor ?? null };
  const autoShift = t.followKey && pk && tk ? keyShiftFull(tk, pk) : 0;
  const keyFrom = !tk ? 'No clear key found (drums and one-shots have none). Pick one if it has one.'
    : { acid: 'From the ACID loop info in the file.', name: 'From the file name.', detected: `Detected from the audio${t.keyConf != null && t.keyConf < 0.65 ? ', worth checking' : ''}.`, manual: 'Set by you.' }[t.keyFrom ?? 'manual'];
  const from = { acid: 'from the ACID loop info in the file', detected: t.confidence < 0.15 ? 'detected, worth checking' : 'detected from the audio', library: 'from the Jersey Club Radio library', manual: 'set by you', none: 'unknown, type it in' }[t.tempoFrom];
  const field = 'h-7 px-2 rounded text-xs text-white';
  const fieldStyle = { background: C.well, border: `1px solid ${C.line}` };
  return (
    <div className="p-3 grid gap-4" style={{ gridTemplateColumns: compact ? 'minmax(0, 1fr)' : 'repeat(3, minmax(0, 1fr))' }}>
      <div className="flex flex-col gap-2 min-w-0">
        <label className="text-[11px] text-[#A99DBF] flex flex-col gap-1">Track name
          <input value={t.name} onChange={e => update({ name: e.target.value.slice(0, 60) })} className={field} style={fieldStyle} />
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
          <span className="text-[11px] text-[#A99DBF]">Transpose</span>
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
