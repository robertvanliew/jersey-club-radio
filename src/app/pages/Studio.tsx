import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { Play, Square, SkipBack, Download, FileAudio, Undo2, Redo2, FilePlus2, Repeat, Pencil, MousePointer2, Eraser, ZoomIn, Mic, Layers, Scissors, Copy, Timer, Drum, Library, SlidersVertical, AudioWaveform, ListMusic, MoreHorizontal, Trash2, X, Save as SaveIcon, FolderOpen } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import { wavBlob, saveFile } from '../lib/audioFile';
import type { Grid } from '../lib/jerseyDrums';
import {
  LANES, STEPS, LANE_LABEL, PRESETS, DEFAULT_VEL, KEY_NAMES,
  clonePattern, emptyPattern, fromGrid, events, barHits, playHit, loadKit, detectBpm, toMidi, fromMidi, stretch,
  evAt, split, duplicate, readAcid, withAcid, LOOPS, MIDI_PATTERNS,
  type Lane, type Pattern, type LibLoop, type LibPattern, type Ev, type AcidInfo,
} from '../lib/studio';
import { putAudio, getAudio, deleteAudio, clearAudio, putMeta, getMeta, deleteMeta } from '../lib/audioStore';
import { packProject, unpackProject, ProjectFileError, PROJECT_EXT } from '../lib/projectFile';
import { keyShiftFull, keyFromName, keyLabel, camelot, type MusicKey, type DetectedKey } from '../lib/key';
import { detectKeyOf } from '../lib/keyClient';
import { C, TRACK_COLORS, Knob, Meter, Toggle, clamp, filterHz, peaksOf, toolBtn, toolStyle, lcdStyle, type AudioTrack, type BeatTrack } from '../components/studio/ui';
import { TrackView, HEAD, COMPACT_HEAD, type Tool } from '../components/studio/TrackView';
import { BeatEditor } from '../components/studio/BeatEditor';
import { SoundBrowser, Mixer, ClipPanel, type Strip } from '../components/studio/Panels';
import { ChopPanel } from '../components/studio/ChopPanel';
import { SubmitTrackCard } from '../components/GrowthSection';
import { chopHits, sliceOf, onsets, evenMarks, defaultWindow, newPad, starterChops, emptyChops, stepAt, PAD_KEYS, type ChopKit, type ChopStep, type ChopMode } from '../lib/chops';

// ── Saved project ────────────────────────────────────────────────────────────
type SavedTrack = Omit<AudioTrack, 'buffer' | 'peaks'>;
type Saved = {
  name: string; pattern: Pattern; bpm: number; swing: number; humanize: number; roll: boolean; bars: number;
  laneVol: Record<Lane, number>; lanePan: Record<Lane, number>; laneMute: Record<Lane, boolean>; laneSolo: Record<Lane, boolean>;
  beat: BeatTrack; libTracks: SavedTrack[]; chopKit: ChopKit | null; chopSteps: ChopStep[]; chops: BeatTrack; projectKey: number | null; projectMinor?: boolean | null; loopOn: boolean; region: Ev; cursor: number; ppb: number; master: number; dockH: number;
};
type Sample = { buffer: AudioBuffer; name: string; from: 'kit' | 'yours' };
type DockTab = 'beat' | 'chops' | 'sounds' | 'mixer' | 'clip';

const STORE = 'jcr-studio-v2';
const fullLanes = <T,>(v: T) => Object.fromEntries(LANES.map(l => [l, v])) as Record<Lane, T>;
const loadSaved = (): Partial<Saved> => {
  try {
    const v2 = JSON.parse(localStorage.getItem(STORE) || 'null');
    if (v2) return v2;
    const v1 = JSON.parse(localStorage.getItem('jcr-studio-v1') || '{}'); // carry a phase-1 beat across
    return { ...v1, bars: undefined };
  } catch { return {}; }
};
const BAR_OPTIONS = [8, 16, 32, 64, 128];
const FRESH = { name: 'Untitled song', bpm: 140, swing: 50, humanize: 0.25, roll: false, bars: 16 };
const isMidi = (f: File) => /\.midi?$/i.test(f.name) || f.type === 'audio/midi';
const isAudio = (f: File) => !isMidi(f) && (f.type.startsWith('audio/') || /\.(wav|mp3|aiff?|flac|ogg|m4a)$/i.test(f.name));
/** The project key as a full key, or null when none is set */
const pkOf = (v: { projectKey: number | null; projectMinor: boolean | null }): MusicKey | null => (v.projectKey == null ? null : { root: v.projectKey, minor: v.projectMinor });
const fitBars = (need: number) => BAR_OPTIONS.find(b => b >= need) ?? BAR_OPTIONS[BAR_OPTIONS.length - 1];
const decodeCtx = () => new OfflineAudioContext(2, 1, 48000);
const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** A plate-style reverb: stereo noise with an exponential tail, made once per sample rate */
const impulses = new Map<number, AudioBuffer>();
function impulse(sampleRate: number) {
  let b = impulses.get(sampleRate);
  if (!b) {
    const len = Math.round(sampleRate * 2.4), pre = Math.round(sampleRate * 0.012);
    b = new AudioBuffer({ length: len, numberOfChannels: 2, sampleRate });
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c);
      for (let i = pre; i < len; i++) { const t = (i - pre) / sampleRate; d[i] = (Math.random() * 2 - 1) * Math.exp(-t * 2.9) * (t < 0.004 ? t / 0.004 : 1) * 0.5; }
    }
    impulses.set(sampleRate, b);
  }
  return b;
}
/** A short click for the metronome, higher on the one */
function click(ctx: BaseAudioContext, dest: AudioNode, t: number, accent: boolean) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = 'square'; o.frequency.value = accent ? 1760 : 1175;
  g.gain.setValueAtTime(accent ? 0.22 : 0.13, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.035);
  o.connect(g).connect(dest); o.start(t); o.stop(t + 0.04);
}
/** Captures the microphone sample by sample, with the audio clock frame of each block */
const REC_WORKLET = `class R extends AudioWorkletProcessor{process(i){const c=i[0];if(c&&c[0])this.port.postMessage({f:currentFrame,d:c[0].slice(0)});return true}}registerProcessor('jcr-rec',R)`;

/** /studio: a browser DAW for Jersey club. Tracks and painted clips, loops that follow the tempo
 *  and key, a velocity beat editor with triplets, a mixer, and WAV / MIDI / ACIDized export. */
export function Studio() {
  const { isPlaying: stationPlaying, togglePlay } = usePlayer();
  const location = useLocation();
  const navigate = useNavigate();
  const fromKickPage = (location.state as { grid?: Grid; roll?: boolean; bpm?: number } | null) ?? null;
  const saved = useRef(loadSaved()).current;

  const [name, setName] = useState(saved.name ?? FRESH.name);
  const [pattern, setPattern] = useState<Pattern>(() => fromKickPage?.grid ? fromGrid(fromKickPage.grid) : saved.pattern ? clonePattern(saved.pattern) : clonePattern(PRESETS[0].pattern));
  const [bpm, setBpm] = useState(fromKickPage?.bpm ?? saved.bpm ?? FRESH.bpm);
  const [swing, setSwing] = useState(saved.swing ?? FRESH.swing);
  const [humanize, setHumanize] = useState(saved.humanize ?? FRESH.humanize);
  const [roll, setRoll] = useState(fromKickPage?.roll ?? saved.roll ?? true);
  const [bars, setBars] = useState(saved.bars ?? FRESH.bars);
  const [laneVol, setLaneVol] = useState<Record<Lane, number>>({ ...fullLanes(0.8), ...saved.laneVol });
  const [lanePan, setLanePan] = useState<Record<Lane, number>>({ ...fullLanes(0), ...saved.lanePan });
  const [laneMute, setLaneMute] = useState<Record<Lane, boolean>>({ ...fullLanes(false), ...saved.laneMute });
  const [laneSolo, setLaneSolo] = useState<Record<Lane, boolean>>({ ...fullLanes(false), ...saved.laneSolo });
  const [beat, setBeat] = useState<BeatTrack>(saved.beat ?? { vol: 0.9, pan: 0, mute: false, solo: false, events: [{ start: 0, len: saved.bars ?? FRESH.bars }] });
  const [tracks, setTracks] = useState<AudioTrack[]>([]);
  const [projectKey, setProjectKey] = useState<number | null>(saved.projectKey ?? null);
  // Major or minor; null on projects saved before keys had a mode (then roots alone are matched)
  const [projectMinor, setProjectMinor] = useState<boolean | null>(saved.projectMinor ?? null);
  const pkey = pkOf({ projectKey, projectMinor });
  const [loopOn, setLoopOn] = useState(saved.loopOn ?? false);
  const [region, setRegion] = useState<Ev>(saved.region ?? { start: 0, len: 4 });
  const [cursor, setCursor] = useState(saved.cursor ?? 0);
  const [ppb, setPpb] = useState(saved.ppb ?? 72);
  const [master, setMaster] = useState(saved.master ?? 1);
  const [dockH, setDockH] = useState(saved.dockH ?? 300);
  const [dockTab, setDockTab] = useState<DockTab>('beat');
  const [tool, setTool] = useState<Tool>('draw');
  const [selectedId, setSelectedId] = useState<string | null>('beat');
  const [selectedLane, setSelectedLane] = useState<Lane>('kick');
  const [samples, setSamples] = useState<Partial<Record<Lane, Sample>>>({});
  const [playing, setPlaying] = useState(false);
  const [step, setStep] = useState(-1);
  const [busy, setBusy] = useState('');
  const [hint, setHint] = useState('');
  const [confirmNew, setConfirmNew] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [stretchTick, setStretchTick] = useState(0);
  const [clip, setClip] = useState<{ id: string; start: number } | null>(null);
  const [metronome, setMetronome] = useState(false);
  const [recording, setRecording] = useState<{ id: string; start: number } | null>(null);
  const [chopKit, setChopKit] = useState<ChopKit | null>(saved.chopKit ?? null);
  const [chopSteps, setChopSteps] = useState<ChopStep[]>(saved.chopSteps ?? emptyChops());
  const [chops, setChops] = useState<BeatTrack>(saved.chops ?? { vol: 0.9, pan: 0, mute: false, solo: false, events: [] });
  const [chopSel, setChopSel] = useState(0);
  const [padRec, setPadRec] = useState(false);
  const [chopStep, setChopStep] = useState(-1);
  // Narrow screens (phones, tablets in portrait) get the compact layout: one view at a time
  const wrapRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(() => typeof window !== 'undefined' && window.innerWidth < 900);
  const [view, setView] = useState<'song' | DockTab>('song');
  const [menuOpen, setMenuOpen] = useState(false);
  const headW = useRef(HEAD); headW.current = compact ? COMPACT_HEAD : HEAD;
  useEffect(() => {
    const el = wrapRef.current; if (!el) return;
    const ro = new ResizeObserver(([e]) => setCompact(e.contentRect.width < 900));
    ro.observe(el); return () => ro.disconnect();
  }, []);
  // Fingers scroll the song with Move; Draw stays one tap away
  const touchDefault = useRef(false);
  useEffect(() => { if (compact && !touchDefault.current) { touchDefault.current = true; setTool('select'); } }, [compact]);
  // When something opens a panel (chopping a sample, loading a pattern), follow it on phones too
  const lastDock = useRef<DockTab | null>(null);
  useEffect(() => { if (lastDock.current !== null && compact) setView(dockTab); lastDock.current = dockTab; }, [dockTab]); // eslint-disable-line react-hooks/exhaustive-deps

  // A pattern sent from the kick page is used once; a reload keeps the saved project instead
  useEffect(() => { if (fromKickPage) navigate(location.pathname, { replace: true, state: null }); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Save as you work (audio from the site library is saved by address and reloaded)
  const savedNow = (): Saved => {
    const libTracks: SavedTrack[] = tracks.filter(t => t.src || t.stored).map(({ buffer: _b, peaks: _p, ...rest }) => rest);
    return { name, pattern, bpm, swing, humanize, roll, bars, laneVol, lanePan, laneMute, laneSolo, beat, libTracks, chopKit, chopSteps, chops, projectKey, projectMinor, loopOn, region, cursor, ppb, master, dockH };
  };
  const opening = useRef(false), firstSave = useRef(true);
  /** Ask the browser not to clear this site's storage under pressure. Once, at the first real save; a refusal changes nothing. */
  const persisted = useRef(false);
  const persistStorage = () => { if (persisted.current) return; persisted.current = true; navigator.storage?.persist?.().catch(() => false); };
  useEffect(() => {
    if (opening.current) return; // a project file is being opened: don't write the old song over it
    try { localStorage.setItem(STORE, JSON.stringify(savedNow())); } catch { }
    if (firstSave.current) firstSave.current = false; else persistStorage();
  }, [name, pattern, bpm, swing, humanize, roll, bars, laneVol, lanePan, laneMute, laneSolo, beat, tracks, chopKit, chopSteps, chops, projectKey, projectMinor, loopOn, region, cursor, ppb, master, dockH]);

  // Everything the audio engine reads while playing
  const live = useRef({ pattern, bpm, swing, humanize, roll, bars, samples, tracks, beat, loopOn, region, projectKey, projectMinor, laneVol, lanePan, laneMute, laneSolo, master, ppb, metronome, chopKit, chopSteps, chops });
  live.current = { pattern, bpm, swing, humanize, roll, bars, samples, tracks, beat, loopOn, region, projectKey, projectMinor, laneVol, lanePan, laneMute, laneSolo, master, ppb, metronome, chopKit, chopSteps, chops };

  // ── Undo / redo: the pattern and every track's clips ───────────────────────
  type Snap = { pattern: Pattern; beat: Ev[]; tracks: Record<string, Ev[]>; chops: Ev[]; chopSteps: ChopStep[] };
  const snap = (): Snap => ({ pattern: clonePattern(live.current.pattern), beat: live.current.beat.events.map(e => ({ ...e })), chops: live.current.chops.events.map(e => ({ ...e })), chopSteps: [...live.current.chopSteps], tracks: Object.fromEntries(live.current.tracks.map(t => [t.id, t.events.map(e => ({ ...e }))])) });
  const restore = (s: Snap) => { setPattern(s.pattern); setBeat(b => ({ ...b, events: s.beat })); setChops(c => ({ ...c, events: s.chops })); setChopSteps(s.chopSteps); setTracks(ts => ts.map(t => (s.tracks[t.id] ? { ...t, events: s.tracks[t.id] } : t))); };
  const past = useRef<Snap[]>([]), future = useRef<Snap[]>([]);
  const [, bump] = useState(0);
  const checkpoint = () => { past.current.push(snap()); if (past.current.length > 100) past.current.shift(); future.current = []; bump(n => n + 1); };
  const undo = () => { const s = past.current.pop(); if (!s) return; future.current.push(snap()); restore(s); bump(n => n + 1); };
  const redo = () => { const s = future.current.pop(); if (!s) return; past.current.push(snap()); restore(s); bump(n => n + 1); };

  // ── Audio ──────────────────────────────────────────────────────────────────
  const ctxRef = useRef<AudioContext | null>(null);
  const getCtx = useCallback(() => {
    if (!ctxRef.current) ctxRef.current = new AudioContext({ latencyHint: 'interactive' });
    if (ctxRef.current.state === 'suspended') ctxRef.current.resume().catch(() => { });
    return ctxRef.current;
  }, []);

  // The site kit, if there is one; lanes without a file keep the built-in sound
  useEffect(() => {
    let alive = true;
    loadKit(new OfflineAudioContext(1, 1, 44100)).then(kit => {
      if (alive) setSamples(s => ({ ...Object.fromEntries(Object.entries(kit).map(([l, b]) => [l, { buffer: b!, name: `${l}.wav`, from: 'kit' as const }])), ...s }));
    });
    return () => { alive = false; };
  }, []);

  /** Mixer graph: drum lanes → Beat track, each audio track (gain, filter, pan, reverb send), all into
   *  a glue + limiter master. `raw` leaves the master processing off, for stems. */
  function buildGraph(ctx: BaseAudioContext, ids: string[], raw = false) {
    const an = () => { const a = ctx.createAnalyser(); a.fftSize = 512; return a; };
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -1.5; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.08;
    const glue = ctx.createDynamicsCompressor();
    glue.threshold.value = -14; glue.knee.value = 8; glue.ratio.value = 2.5; glue.attack.value = 0.01; glue.release.value = 0.15;
    const bus = ctx.createGain(), out = ctx.createGain(), masterMeter = an();
    bus.gain.value = 0.85;
    if (raw) bus.connect(out); else bus.connect(glue).connect(limiter).connect(out);
    out.connect(masterMeter).connect(ctx.destination);
    const verbIn = ctx.createGain(), conv = ctx.createConvolver();
    conv.buffer = impulse(ctx.sampleRate); verbIn.connect(conv).connect(bus);
    const strip = () => {
      const g = ctx.createGain(), lp = ctx.createBiquadFilter(), hp = ctx.createBiquadFilter(), p = ctx.createStereoPanner(), m = an(), send = ctx.createGain();
      lp.type = 'lowpass'; hp.type = 'highpass'; lp.Q.value = 0.9; hp.Q.value = 0.9; send.gain.value = 0;
      g.connect(lp).connect(hp).connect(p).connect(m).connect(bus); p.connect(send).connect(verbIn);
      return { g, p, m, lp, hp, send };
    };
    const beatStrip = strip();
    const pans = {} as Record<Lane, StereoPannerNode>;
    const lanes = Object.fromEntries(LANES.map(l => { const g = ctx.createGain(), p = ctx.createStereoPanner(); g.connect(p).connect(beatStrip.g); pans[l] = p; return [l, g]; })) as Record<Lane, GainNode>;
    const strips = new Map([...ids, 'chops'].map(id => [id, strip()]));
    const chop = { last: null as null | { src: AudioBufferSourceNode; gain: GainNode; t: number } };
    return { bus, out, masterMeter, beatStrip, lanes, pans, strips, chop };
  }
  type Graph = ReturnType<typeof buildGraph>;

  const applyLevels = (g: Graph, v = live.current, auditionLanes = false) => {
    const anyLane = LANES.some(l => v.laneSolo[l]);
    for (const l of LANES) {
      g.lanes[l].gain.value = !auditionLanes && (v.laneMute[l] || (anyLane && !v.laneSolo[l])) ? 0 : v.laneVol[l];
      g.pans[l].pan.value = v.lanePan[l];
    }
    const anyTrack = v.beat.solo || v.chops.solo || v.tracks.some(t => t.solo);
    const set = (s: Graph['beatStrip'], x: { vol: number; pan: number; mute: boolean; solo: boolean; filter?: number; verb?: number }) => {
      s.g.gain.value = !auditionLanes && (x.mute || (anyTrack && !x.solo)) ? 0 : x.vol; s.p.pan.value = x.pan;
      const f = filterHz(x.filter); s.lp.frequency.value = f.lp; s.hp.frequency.value = f.hp; s.send.gain.value = (x.verb ?? 0) * 0.7;
    };
    set(g.beatStrip, auditionLanes ? { ...v.beat, mute: false } : v.beat);
    for (const t of v.tracks) { const s = g.strips.get(t.id); if (s) set(s, t); }
    set(g.strips.get('chops')!, auditionLanes ? { ...v.chops, mute: false } : v.chops);
    g.out.gain.value = v.master;
  };

  // ── Tempo and key changes that keep the sound: each clip is re-timed once per setting ──
  const stretched = useRef(new Map<string, { key: string; buf: AudioBuffer }>());
  const effSemis = (t: AudioTrack, key: MusicKey | null) => (t.mode === 'speed' ? 0 : t.semis + (t.followKey && key && t.root != null ? keyShiftFull({ root: t.root, minor: t.minor ?? null }, key) : 0));
  const stretchKey = (t: AudioTrack, at: number, key: MusicKey | null) => `${at}|${t.bpm}|${t.lock}|${effSemis(t, key)}`;
  const needsWork = (t: AudioTrack, at: number, key: MusicKey | null) => {
    if (t.mode === 'speed') return false;
    const T = t.lock && t.bpm > 0 ? at / t.bpm : 1;
    return Math.abs(T - 1) > 1e-4 || effSemis(t, key) !== 0;
  };
  const stretchBuffer = (buf: AudioBuffer, speed: number) => {
    const ch = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c));
    const out = stretch(ch, speed, buf.sampleRate);
    const res = new AudioBuffer({ length: out[0].length, numberOfChannels: out.length, sampleRate: buf.sampleRate });
    out.forEach((d, c) => res.copyToChannel(d, c));
    return res;
  };
  /** The buffer and playback rate for a clip at a tempo and key. While a stretch is still being
   *  made it plays sped up for a moment; `sync` makes it now (used for export). */
  const playable = (t: AudioTrack, at: number, key: MusicKey | null, sync = false): { buf: AudioBuffer; rate: number } => {
    const T = t.lock && t.bpm > 0 ? at / t.bpm : 1;
    if (t.mode === 'speed') return { buf: t.buffer, rate: T };
    if (!needsWork(t, at, key)) return { buf: t.buffer, rate: 1 };
    const P = 2 ** (effSemis(t, key) / 12), k = stretchKey(t, at, key), c = stretched.current.get(t.id);
    if (c?.key === k) return { buf: c.buf, rate: P };
    if (sync) { const buf = stretchBuffer(t.buffer, T / P); stretched.current.set(t.id, { key: k, buf }); return { buf, rate: P }; }
    return { buf: t.buffer, rate: T };
  };
  useEffect(() => {
    const todo = tracks.filter(t => needsWork(t, bpm, pkey) && stretched.current.get(t.id)?.key !== stretchKey(t, bpm, pkey));
    if (!todo.length) return;
    let cancelled = false, started = false;
    const timer = setTimeout(async () => {
      started = true; setBusy(`Fitting ${todo.length === 1 ? todo[0].name : `${todo.length} clips`} to ${bpm} BPM${pkey ? ` in ${keyLabel(pkey, false)}` : ''}…`);
      for (const t of todo) {
        await new Promise(r => setTimeout(r, 0));
        if (cancelled) return;
        playable(t, bpm, pkey, true);
      }
      setBusy(''); setStretchTick(n => n + 1);
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); if (started) setBusy(''); };
  }, [bpm, tracks, projectKey, projectMinor]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Chops: play one slice. A single hit rings until the slice ends (or the next chop chokes it);
  // a stutter plays just its fraction of the step. Live pads flash in time with the sound. ──
  const reversed = useRef(new WeakMap<AudioBuffer, AudioBuffer>());
  const revOf = (buf: AudioBuffer) => {
    let r = reversed.current.get(buf);
    if (!r) {
      r = new AudioBuffer({ length: buf.length, numberOfChannels: buf.numberOfChannels, sampleRate: buf.sampleRate });
      for (let c = 0; c < buf.numberOfChannels; c++) { const d = new Float32Array(buf.getChannelData(c)); d.reverse(); r.copyToChannel(d, c); }
      reversed.current.set(buf, r);
    }
    return r;
  };
  const padEls = useRef<(HTMLElement | null)[]>([]);
  const flashPad = (i: number) => {
    const el = padEls.current[i];
    if (el?.isConnected) el.animate([{ opacity: 0.95 }, { opacity: 0 }], { duration: 240, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
  };
  function playChop(ctx: BaseAudioContext, g: Graph, i: number, t: number, dur: number | null, kit: ChopKit, buf: AudioBuffer, sources?: Set<AudioBufferSourceNode>) {
    const pk = pkOf(live.current), follow = kit.followKey !== false && pk && kit.root != null ? keyShiftFull({ root: kit.root, minor: kit.minor ?? null }, pk) : 0;
    const pad = kit.pads[i] ?? newPad(), { start, end } = sliceOf(kit, i), rate = 2 ** ((pad.semis + follow) / 12);
    const len = (end - start) / rate, play = dur == null ? len : Math.min(len, dur * 0.94);
    if (play <= 0.005) return;
    if (kit.mono && g.chop.last && g.chop.last.t <= t) {
      const last = g.chop.last;
      last.gain.gain.cancelScheduledValues(t); last.gain.gain.setTargetAtTime(0, t, 0.004);
      try { last.src.stop(t + 0.03); } catch { /* already stopped */ }
    }
    const src = ctx.createBufferSource(), gn = ctx.createGain();
    src.buffer = pad.rev ? revOf(buf) : buf; src.playbackRate.value = rate;
    gn.gain.setValueAtTime(0, t); gn.gain.linearRampToValueAtTime(pad.gain, t + 0.003);
    gn.gain.setValueAtTime(pad.gain, t + Math.max(0.004, play - 0.008)); gn.gain.linearRampToValueAtTime(0, t + play);
    src.connect(gn).connect(g.strips.get('chops')!.g);
    src.start(t, pad.rev ? buf.duration - end : start); src.stop(t + play + 0.01);
    g.chop.last = { src, gain: gn, t };
    if (sources) {
      sources.add(src); src.onended = () => sources.delete(src);
      if (ctx instanceof AudioContext) window.setTimeout(() => flashPad(i), Math.max(0, (t - ctx.currentTime) * 1000));
    }
  }

  /** Schedule bar `b` of the song at audio time `t`. `pass` is true on the first bar of a pass
   *  (play pressed, or the loop region wrapped), so clips already under way start mid-clip. */
  function scheduleBar(ctx: BaseAudioContext, g: Graph, b: number, t: number, pass: boolean, v: typeof live.current, sync: boolean, sources?: Set<AudioBufferSourceNode>, clicks = false) {
    const barSec = 240 / v.bpm, step = barSec / 16;
    if (clicks) for (let q = 0; q < 4; q++) click(ctx, ctx.destination, t + q * step * 4, q === 0);
    const be = evAt(v.beat.events, b);
    if (be) {
      const half = ((b - be.start + (be.off ?? 0)) % 2) as 0 | 1;
      for (const h of barHits(v.pattern, half, { swing: v.swing, humanize: v.humanize, roll: v.roll, seed: b + 1 })) {
        playHit(ctx, g.lanes[h.lane], h.lane, Math.max(t, t + h.at * step + h.jitter), h.vel, v.samples[h.lane]?.buffer);
      }
    }
    const ce = evAt(v.chops.events, b), kit = v.chopKit, cbuf = kit ? v.tracks.find(x => x.id === kit.srcId)?.buffer : undefined;
    if (ce && kit && cbuf) {
      const half = ((b - ce.start + (ce.off ?? 0)) % 2) as 0 | 1;
      for (const h of chopHits(v.chopSteps, half, v.swing)) if (h.pad < kit.marks.length) playChop(ctx, g, h.pad, t + h.at * step, h.len == null ? null : h.len * step, kit, cbuf, sources);
    }
    const passEnd = Math.min(v.bars, v.loopOn ? v.region.start + v.region.len : v.bars);
    for (const tr of v.tracks) {
      const ev = evAt(tr.events, b), s = g.strips.get(tr.id);
      if (!ev || !s || !(b === ev.start || pass)) continue;
      const { buf, rate } = playable(tr, v.bpm, pkOf(v), sync);
      let off = (b - ev.start + (ev.off ?? 0)) * barSec * rate;
      if (tr.loop) off %= buf.duration; else if (off >= buf.duration) continue;
      const end = Math.min(ev.start + ev.len, passEnd);
      if (end <= b) continue;
      const src = ctx.createBufferSource();
      src.buffer = buf; src.playbackRate.value = rate; src.loop = tr.loop;
      src.connect(s.g); src.start(t, off); src.stop(t + (end - b) * barSec);
      if (sources) { sources.add(src); src.onended = () => sources.delete(src); }
    }
  }

  // ── Transport ──────────────────────────────────────────────────────────────
  type Eng = { g: Graph; timer: number; raf: number; t0: number; next: number; bar: number; pass: boolean; marks: { t: number; bar: number }[]; endAt: number | null; sources: Set<AudioBufferSourceNode>; noLoop: boolean; rec: boolean };
  const engine = useRef<Eng | null>(null);
  const playheadRef = useRef<HTMLDivElement | null>(null), scrollRef = useRef<HTMLDivElement | null>(null);
  const posText = useRef<HTMLSpanElement>(null), timeText = useRef<HTMLSpanElement>(null);
  const nowBar = useRef(0), nowPos = useRef(0);
  const leds = useRef<(HTMLSpanElement | null)[]>([]), specRef = useRef<HTMLCanvasElement>(null);
  const meters = useRef(new Map<string, Set<HTMLElement>>());
  const register = useCallback((id: string, el: HTMLElement | null) => {
    if (!el) return;
    let s = meters.current.get(id); if (!s) meters.current.set(id, (s = new Set()));
    s.add(el);
  }, []);
  const setMeters = (id: string, f: number) => meters.current.get(id)?.forEach(el => {
    if (!el.isConnected) { meters.current.get(id)!.delete(el); return; }
    el.style.transform = el.dataset.vertical ? `scaleY(${f})` : `scaleX(${f})`;
  });
  const showPos = (pos: number) => {
    const bpmNow = live.current.bpm, b = Math.floor(pos), frac = pos - b, sixteenth = Math.floor(frac * 16);
    if (posText.current) posText.current.textContent = `${String(b + 1).padStart(3, '0')}.${Math.floor(sixteenth / 4) + 1}.${(sixteenth % 4) + 1}`;
    const secs = pos * (240 / bpmNow);
    if (timeText.current) timeText.current.textContent = `${String(Math.floor(secs / 60)).padStart(2, '0')}:${(secs % 60).toFixed(3).padStart(6, '0')}`;
  };

  const preview = useRef<{ id: string; src?: AudioBufferSourceNode } | null>(null);
  const stopPreview = useCallback(() => { try { preview.current?.src?.stop(); } catch { } preview.current = null; setPreviewId(null); }, []);

  const finishRec = useRef(() => { });
  const stop = useCallback((keepPreview = false) => {
    if (!keepPreview) stopPreview();
    finishRec.current();
    const e = engine.current; if (!e) return;
    clearInterval(e.timer); cancelAnimationFrame(e.raf);
    e.sources.forEach(s => { try { s.stop(); } catch { } });
    e.g.bus.disconnect(); // silences drum hits already scheduled
    engine.current = null; setPlaying(false); setStep(-1);
    meters.current.forEach((_, id) => setMeters(id, 0));
    leds.current.forEach(el => { if (el) el.style.opacity = '0.16'; });
    specRef.current?.getContext('2d')?.clearRect(0, 0, specRef.current.width, specRef.current.height);
  }, [stopPreview]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { stop(); ctxRef.current?.close().catch(() => { }); }, [stop]);

  /** Play from a bar. `rec` adds a one-bar count-in, keeps the click on and ignores the loop. */
  const start = (fromBar?: number, opts: { rec?: boolean } = {}) => {
    if (stationPlaying) togglePlay(); // the station and the studio would clash
    const v = live.current, ctx = getCtx(), g = buildGraph(ctx, v.tracks.map(t => t.id));
    applyLevels(g);
    let b = clamp(fromBar ?? cursor, 0, v.bars - 1);
    const noLoop = !!opts.rec;
    if (v.loopOn && !noLoop && (b < v.region.start || b >= v.region.start + v.region.len)) b = v.region.start;
    const barSec = 240 / v.bpm, countIn = opts.rec ? barSec : 0, t0 = ctx.currentTime + 0.1 + countIn;
    if (countIn) for (let q = 0; q < 4; q++) click(ctx, ctx.destination, t0 - countIn + q * barSec / 4, q === 0);
    const e: Eng = { g, timer: 0, raf: 0, t0, next: t0, bar: b, pass: true, marks: [], endAt: null, sources: new Set(), noLoop, rec: !!opts.rec };
    const tick = () => {
      while (e.endAt === null && e.next < ctx.currentTime + 0.3) {
        const lv = live.current, looping = lv.loopOn && !e.noLoop;
        scheduleBar(ctx, g, e.bar, e.next, e.pass, lv, false, e.sources, lv.metronome || e.rec);
        e.marks.push({ t: e.next, bar: e.bar }); e.pass = false;
        e.next += 240 / lv.bpm; e.bar++;
        const end = Math.min(lv.bars, looping ? lv.region.start + lv.region.len : lv.bars);
        if (e.bar >= end) { if (looping) { e.bar = lv.region.start; e.pass = true; } else e.endAt = e.next; }
      }
    };
    tick(); e.timer = window.setInterval(tick, 50);
    const buf = new Float32Array(512), levels = new Map<string, number>(), spec = new Uint8Array(g.masterMeter.frequencyBinCount);
    let lastStep = -2, lastChop = -2;
    const draw = () => {
      const now = ctx.currentTime, lv = live.current, barSec = 240 / lv.bpm;
      if (e.endAt !== null && now >= e.endAt) { stop(true); return; }
      while (e.marks.length > 1 && e.marks[1].t <= now) e.marks.shift();
      const m = e.marks[0];
      if (m && now >= m.t) {
        const pos = m.bar + (now - m.t) / barSec;
        nowBar.current = Math.floor(pos); nowPos.current = pos;
        if (playheadRef.current) playheadRef.current.style.transform = `translateX(${pos * lv.ppb}px)`;
        showPos(pos);
        // Follow the playhead like a page turn
        const sc = scrollRef.current;
        if (sc) { const hw = headW.current, x = hw + pos * lv.ppb; if (x > sc.scrollLeft + sc.clientWidth - 40 || x < sc.scrollLeft + hw) sc.scrollLeft = x - hw - 40; }
        const be = evAt(lv.beat.events, Math.floor(pos));
        const st = be ? ((Math.floor(pos) - be.start) % 2) * 16 + Math.floor((pos % 1) * 16) : -1;
        if (st !== lastStep) { lastStep = st; setStep(st); }
        const ce = evAt(lv.chops.events, Math.floor(pos));
        const cs = ce ? ((Math.floor(pos) - ce.start + (ce.off ?? 0)) % 2) * 16 + Math.floor((pos % 1) * 16) : -1;
        if (cs !== lastChop) { lastChop = cs; setChopStep(cs); }
        if (rec.current && sc) sc.style.setProperty('--rec-w', `${Math.max(0, pos - rec.current.bar) * lv.ppb}px`);
      }
      // Meters: peak level from -48 to 0 dB with a slow fall, drawn with transforms only
      const read = (id: string, a: AnalyserNode) => {
        a.getFloatTimeDomainData(buf);
        let pk = 0; for (let i = 0; i < buf.length; i++) pk = Math.max(pk, Math.abs(buf[i]));
        const f = clamp(((pk > 0 ? 20 * Math.log10(pk) : -96) + 48) / 48, 0, 1), lvl = Math.max(f, (levels.get(id) ?? 0) - 0.03);
        levels.set(id, lvl); setMeters(id, lvl);
      };
      read('master', g.masterMeter); read('beat', g.beatStrip.m);
      // Beat lights and a small spectrum in the position display
      if (m && now >= m.t) {
        const beatNow = Math.floor(((now - m.t) / (240 / lv.bpm)) * 4) % 4, frac = (((now - m.t) / (60 / lv.bpm)) % 1);
        leds.current.forEach((el, i) => { if (el) el.style.opacity = i === beatNow ? String(1 - frac * 0.6) : '0.16'; });
      }
      const cv = specRef.current;
      if (cv && cv.offsetParent) {
        g.masterMeter.getByteFrequencyData(spec);
        const c2 = cv.getContext('2d')!, w = cv.width, h = cv.height, n = 16; c2.clearRect(0, 0, w, h); c2.fillStyle = C.lcd;
        for (let k = 0; k < n; k++) {
          // log-spaced bands, 40 Hz to 16 kHz
          const lo = Math.floor(spec.length * (40 / 22050) * Math.pow(400, k / n)), hi = Math.max(lo + 1, Math.floor(spec.length * (40 / 22050) * Math.pow(400, (k + 1) / n)));
          let mx = 0; for (let j = lo; j < hi && j < spec.length; j++) mx = Math.max(mx, spec[j]);
          const bh = Math.max(1, (mx / 255) * h); c2.fillRect(k * (w / n), h - bh, w / n - 2, bh);
        }
      }
      g.strips.forEach((s, id) => read(id, s.m));
      e.raf = requestAnimationFrame(draw);
    };
    draw();
    engine.current = e; setPlaying(true);
    return e;
  };

  // ── Recording: one take at a time onto a new track, at the start marker, after a bar of clicks ──
  type Rec = { stream: MediaStream; src: MediaStreamAudioSourceNode; node: AudioWorkletNode; sink: GainNode; chunks: Float32Array[]; firstFrame: number; startT: number; bar: number; bpm: number; sr: number };
  const rec = useRef<Rec | null>(null);
  const workletReady = useRef<Promise<void> | null>(null);
  const record = async () => {
    if (rec.current) { stop(); return; }
    if (!navigator.mediaDevices?.getUserMedia) { setHint('This browser can’t record. Try Chrome, Edge, Firefox or Safari.'); return; }
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }); }
    catch { setHint('The microphone is blocked. Allow it from the icon in the address bar, then press record again.'); return; }
    const ctx = getCtx();
    try {
      if (!workletReady.current) workletReady.current = ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([REC_WORKLET], { type: 'application/javascript' })));
      await workletReady.current;
    } catch { workletReady.current = null; stream.getTracks().forEach(t => t.stop()); setHint('This browser can’t record here. Try Chrome, Edge or Firefox.'); return; }
    stop();
    const bar = clamp(cursor, 0, bars - 1);
    const src = ctx.createMediaStreamSource(stream), node = new AudioWorkletNode(ctx, 'jcr-rec'), sink = ctx.createGain();
    sink.gain.value = 0; src.connect(node).connect(sink).connect(ctx.destination);
    const r: Rec = { stream, src, node, sink, chunks: [], firstFrame: -1, startT: 0, bar, bpm, sr: ctx.sampleRate };
    node.port.onmessage = (m: MessageEvent<{ f: number; d: Float32Array }>) => { if (r.firstFrame < 0) r.firstFrame = m.data.f; r.chunks.push(m.data.d); };
    const e = start(bar, { rec: true });
    r.startT = e.t0;
    rec.current = r; setRecording({ id: 'rec', start: bar });
    scrollRef.current?.style.setProperty('--rec-w', '0px');
    requestAnimationFrame(() => { const sc = scrollRef.current; if (sc) sc.scrollTop = sc.scrollHeight; }); // bring the take's lane into view
    setHint(`Count-in, then recording from bar ${bar + 1}. Use headphones so the beat doesn’t bleed into the mic. Space or the red button stops.`);
  };
  finishRec.current = () => {
    const r = rec.current, ctx = ctxRef.current; if (!r || !ctx) return;
    rec.current = null; setRecording(null);
    r.node.port.onmessage = null; r.src.disconnect(); r.node.disconnect(); r.sink.disconnect(); r.stream.getTracks().forEach(t => t.stop());
    // What you sang in time with reached us late by the output and input latency: line it back up
    const lat = (ctx.outputLatency || 0) + (ctx.baseLatency || 0);
    const total = r.chunks.reduce((n, c) => n + c.length, 0), skip = Math.max(0, Math.round((r.startT + lat) * r.sr) - r.firstFrame);
    if (r.firstFrame < 0 || total - skip < r.sr * 0.25) { setHint('Stopped during the count-in, so nothing was kept.'); return; }
    const data = new Float32Array(total); let o = 0; for (const c of r.chunks) { data.set(c, o); o += c.length; }
    const buf = new AudioBuffer({ length: total - skip, numberOfChannels: 1, sampleRate: r.sr });
    buf.copyToChannel(data.subarray(skip), 0);
    const n = live.current.tracks.filter(t => /^Take \d+$/.test(t.name)).length + 1;
    const id = addTrack(buf, `Take ${n}`, r.bar, { bpm: r.bpm, tempoFrom: 'manual', confidence: 1, lock: true, loop: false, followKey: false, vol: 0.9 });
    wavBlob(buf).arrayBuffer().then(b => keepAudio(id, b));
    detectTrackKey(id, buf, `Take ${n}`);
    setHint(`Take ${n} added at bar ${r.bar + 1}. Split it with S, or drag its edge to trim.`);
  };
  /** Keep your own audio in this browser so it is still there after a reload */
  const keepAudio = (id: string, bytes: ArrayBuffer) => putAudio(id, bytes).then(ok => { if (ok) setTracks(ts => ts.map(t => (t.id === id ? { ...t, stored: true } : t))); });

  // ── Key detection: in a worker after import. It only fills a key nobody has set, so a key you
  // picked by hand (or one from the file's ACID chunk or name) is never replaced. ──
  const keyJobs = useRef(new Map<string, Promise<DetectedKey | null>>());
  const detectTrackKey = (id: string, buffer: AudioBuffer, name: string) => {
    const job = detectKeyOf(buffer);
    keyJobs.current.set(id, job);
    job.then(k => {
      keyJobs.current.delete(id);
      if (!k) return;
      const fill = <T extends { root?: number | null; keyFrom?: string }>(x: T) => x.keyFrom !== 'manual' && x.root == null;
      setTracks(ts => ts.map(t => (t.id === id && fill(t) ? { ...t, root: k.root, minor: k.minor, keyFrom: 'detected' as const, keyConf: k.confidence } : t)));
      setChopKit(c => (c && c.srcId === id && fill(c) ? { ...c, root: k.root, minor: k.minor, keyFrom: 'detected' as const } : c));
      setHint(h => `${h && !h.startsWith('Reading') ? `${h} ` : ''}Key of ${name}: ${keyLabel(k)}.`);
    });
    return job;
  };
  /** A key from the file itself: the ACID chunk's root (with the mode from the name when they agree), else the name */
  const fileKey = (acid: AcidInfo | null, nm: string): Pick<AudioTrack, 'root' | 'minor' | 'keyFrom'> => {
    const named = keyFromName(nm);
    if (acid?.root != null) return { root: acid.root, minor: named?.root === acid.root ? named.minor : null, keyFrom: 'acid' };
    if (named) return { root: named.root, minor: named.minor, keyFrom: 'name' };
    return { root: null, minor: null };
  };
  const toggle = () => (engine.current ? stop() : start());

  // When stopped, the playhead rests on the cursor
  useEffect(() => {
    if (playing) return;
    if (playheadRef.current) playheadRef.current.style.transform = `translateX(${cursor * ppb}px)`;
    showPos(cursor);
  }, [cursor, ppb, playing]); // eslint-disable-line react-hooks/exhaustive-deps

  // Level changes apply at once; anything that changes timing restarts from the current bar
  useEffect(() => { if (engine.current) applyLevels(engine.current.g); }, [laneVol, lanePan, laneMute, laneSolo, beat, tracks, master]); // eslint-disable-line react-hooks/exhaustive-deps
  const restartKey = JSON.stringify([bpm, bars, stretchTick, projectKey, projectMinor, loopOn, region, beat.events, tracks.map(t => [t.id, t.bpm, t.lock, t.mode, t.loop, t.semis, t.followKey, t.root, t.minor, t.events])]);
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) { firstRun.current = false; return; }
    if (engine.current) { const at = nowBar.current; stop(true); start(at); }
  }, [restartKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Tracks ─────────────────────────────────────────────────────────────────
  const updateTrack = (id: string, patch: Partial<AudioTrack>) => setTracks(t => t.map(x => (x.id === id ? { ...x, ...patch } : x)));
  const updateBeat = (patch: Partial<BeatTrack>) => setBeat(b => ({ ...b, ...patch }));
  const updateChops = (patch: Partial<BeatTrack>) => setChops(c => ({ ...c, ...patch }));
  const setEvents = (id: string, evs: Ev[]) => { checkpoint(); if (id === 'beat') updateBeat({ events: evs }); else if (id === 'chops') updateChops({ events: evs }); else updateTrack(id, { events: evs }); };
  const removeTrack = (id: string) => {
    if (chopKit?.srcId === id) { setChopKit(null); setHint('That track was the chop sample, so the pads are empty now. Chop another sample to refill them.'); }
    stretched.current.delete(id); deleteAudio(id); if (clip?.id === id) setClip(null); setTracks(t => t.filter(x => x.id !== id)); if (selectedId === id) setSelectedId('beat'); };
  const selectTrack = (id: string) => { setSelectedId(id); if (!compact) setDockTab(id === 'beat' ? 'beat' : id === 'chops' ? 'chops' : 'clip'); };

  // Clip editing: split at the start marker (or where it's playing), duplicate, delete
  const eventsOf = (id: string) => (id === 'beat' ? beat.events : id === 'chops' ? chops.events : tracks.find(t => t.id === id)?.events ?? []);
  const splitClip = () => {
    const at = engine.current ? nowBar.current : cursor, id = clip?.id ?? selectedId ?? 'beat', evs = eventsOf(id), next = split(evs, at);
    if (next.length === evs.length) { setHint('Put the start marker inside a clip (click the bar numbers), then press S to split it there.'); return; }
    setEvents(id, next); setClip({ id, start: at }); setHint(`Split at bar ${at + 1}. The second half carries on from where it was cut.`);
  };
  const duplicateClip = () => {
    if (!clip) { setHint('Click a clip first, then Ctrl+D copies it right after itself.'); return; }
    const res = duplicate(eventsOf(clip.id), clip.start, 128);
    if (!res) { setHint('The song is at its 128-bar limit.'); return; }
    const end = Math.max(...res.evs.map(e => e.start + e.len));
    if (end > bars) setBars(fitBars(end)); // the song grows to fit, like dragging past the end
    setEvents(clip.id, res.evs); setClip({ id: clip.id, start: res.at });
  };
  const deleteClip = () => {
    if (!clip) return;
    setEvents(clip.id, eventsOf(clip.id).filter(e => e.start !== clip.start)); setClip(null);
  };

  /** Add a track with one clip at `bar`, growing the song if the clip runs past the end */
  const addTrack = (buffer: AudioBuffer, nm: string, at: number, info: Partial<AudioTrack>) => {
    const base: Omit<AudioTrack, 'id' | 'color' | 'events'> = {
      name: nm, buffer, peaks: peaksOf(buffer), bpm: live.current.bpm, tempoFrom: 'none', confidence: 0, root: null, semis: 0, followKey: true,
      lock: false, mode: 'stretch', loop: buffer.duration < 30, vol: 0.8, pan: 0, mute: false, solo: false, ...info,
    };
    const ratio = base.lock && base.bpm > 0 ? live.current.bpm / base.bpm : 1;
    const lenBars = buffer.duration / ratio / (240 / live.current.bpm);
    const len = Math.max(1, base.loop ? Math.round(lenBars) || 1 : Math.ceil(lenBars - 0.01));
    const startBar = clamp(at, 0, 127);
    setBars(b => (startBar + len > b ? fitBars(startBar + len) : b));
    const id = Math.random().toString(36).slice(2);
    setTracks(t => [...t, { ...base, id, color: TRACK_COLORS[t.length % TRACK_COLORS.length], events: [{ start: startBar, len: Math.min(len, 128 - startBar) }] }]);
    setSelectedId(id);
    return id;
  };

  const readAudio = async (bytes: Uint8Array) => {
    const buffer = await decodeCtx().decodeAudioData(bytes.slice(0).buffer);
    return { buffer, acid: readAcid(bytes, buffer.duration) as AcidInfo | null };
  };

  const addFiles = async (files: File[], at = cursor) => {
    const added: { id: string; buffer: AudioBuffer; bpm: number; name: string; key: MusicKey | null }[] = [];
    const midi = files.filter(isMidi);
    if (midi.length) await importMidi(midi);
    for (const file of files.filter(isAudio)) {
      try {
        setBusy(`Reading ${file.name}…`);
        const bytes = new Uint8Array(await file.arrayBuffer());
        const { buffer, acid } = await readAudio(bytes);
        const nm = file.name.replace(/\.[^.]+$/, '');
        const key = fileKey(acid, nm), root = key.root, known = root != null ? { root, minor: key.minor ?? null } : null;
        let id: string;
        if (acid && !acid.oneShot && acid.tempo > 0) {
          id = addTrack(buffer, nm, at, { bpm: acid.tempo, tempoFrom: 'acid', confidence: 1, ...key, lock: true, loop: true });
          keepAudio(id, bytes.buffer as ArrayBuffer); added.push({ id, buffer, bpm: acid.tempo, name: nm, key: known });
          setHint(`${file.name}: ACIDized loop, ${acid.tempo} BPM${known ? ` in ${keyLabel(known)}` : ''}, ${acid.beats} beats. It follows your tempo${known && projectKey != null ? ' and key' : ''}.`);
        } else {
          const mono = buffer.getChannelData(0).subarray(0, Math.min(buffer.length, buffer.sampleRate * 45));
          const { bpm: found, confidence } = detectBpm(mono, buffer.sampleRate);
          id = addTrack(buffer, nm, at, { bpm: found || live.current.bpm, tempoFrom: found ? 'detected' : 'none', confidence, ...key, lock: found > 0, loop: acid?.oneShot ? false : buffer.duration < 30 });
          keepAudio(id, bytes.buffer as ArrayBuffer); added.push({ id, buffer, bpm: found || live.current.bpm, name: nm, key: known });
          setHint(found ? `${file.name}: ${found} BPM${confidence < 0.15 ? ', worth checking (try ×2 or ÷2 in Clip)' : ''}. It follows your tempo at its own pitch.` : `${file.name}: no clear tempo. Set it in the Clip tab.`);
        }
        // No key in the file: listen for one (one-shots marked in their ACID chunk are skipped)
        if (root == null && !acid?.oneShot) detectTrackKey(id, buffer, nm);
      } catch { setHint(`Couldn’t read ${file.name}. Try a WAV or MP3.`); }
    }
    setBusy('');
    return added;
  };

  // ── Chops: slice a sample onto the pads ───────────────────────────────────
  const makeChops = (srcId: string, buffer: AudioBuffer, srcBpm: number, name: string, mode: ChopMode, count: number, win: { from: number; to: number }, key?: MusicKey | null) => {
    const d = buffer.getChannelData(0);
    const marks = mode === 'transients' ? onsets(d, buffer.sampleRate, win.from, win.to, count) : evenMarks(win.from, win.to, srcBpm, mode, count);
    if (!marks.length) { setHint('Nothing to chop in that window. Move it over the sound.'); return; }
    checkpoint();
    // The pads inherit the whole file's key: passed in, kept from the last chop of this source, or the track's
    const src = live.current.tracks.find(t => t.id === srcId), same = (k0: ChopKit | null) => k0?.srcId === srcId && k0.root != null;
    setChopKit(k => {
      const kk = key ? { root: key.root, minor: key.minor, keyFrom: (src?.keyFrom ?? 'detected') } : same(k) ? { root: k!.root, minor: k!.minor, keyFrom: k!.keyFrom }
        : src?.root != null ? { root: src.root, minor: src.minor ?? null, keyFrom: src.keyFrom } : { root: null, minor: null };
      return { srcId, name, marks, end: win.to, pads: marks.map((_, i) => (k?.srcId === srcId && k.pads[i]) || newPad()), mono: k?.mono ?? true, followKey: k?.followKey ?? true, ...kk };
    });
    if (!live.current.chops.events.length) setChops(c => ({ ...c, events: [{ start: 0, len: live.current.bars }] }));
    if (!live.current.chopSteps.some(Boolean)) setChopSteps(starterChops(marks.length));
    setChopSel(0); setDockTab('chops');
    setHint(`${marks.length} chops from ${name}. Click the pads (or press 1–4, Q–R, A–F, Z–V) and hit play: a starter Jersey chop pattern is in.`);
  };
  const chopTrack = (t: AudioTrack) => {
    const w = defaultWindow(t.buffer.getChannelData(0), t.buffer.sampleRate, t.buffer.duration, t.bpm);
    makeChops(t.id, t.buffer, t.bpm, t.name, 'transients', 16, w);
  };
  /** The remix start: drop an acapella, it becomes a muted track and a full set of pads */
  const chopFiles = async (files: File[]) => {
    const added = await addFiles(files.filter(isAudio), cursor);
    const a = added[0]; if (!a) return;
    setTracks(ts => ts.map(t => (t.id === a.id ? { ...t, mute: true } : t)));
    // Find the key on the whole file before slicing, so every pad inherits it
    let key = a.key;
    if (!key) { setBusy(`Finding the key of ${a.name}…`); const k = await keyJobs.current.get(a.id); setBusy(''); key = k ? { root: k.root, minor: k.minor } : null; }
    const w = defaultWindow(a.buffer.getChannelData(0), a.buffer.sampleRate, a.buffer.duration, a.bpm);
    makeChops(a.id, a.buffer, a.bpm, a.name, 'transients', 16, w, key);
    setHint(`Chopped ${a.name}${key ? ` (${keyLabel(key)})` : ''} onto the pads. Its full track is muted (unmute it to hear the whole vocal). Drag the slice points to fine-tune.`);
  };
  const padGraph = useRef<Graph | null>(null);
  const hitPad = (i: number) => {
    const kit = chopKit, buf = kit ? tracks.find(t => t.id === kit.srcId)?.buffer : undefined;
    if (!kit || !buf || i >= kit.marks.length) return;
    const ctx = getCtx(), e = engine.current;
    let g = e?.g;
    if (!g) { if (!padGraph.current) padGraph.current = buildGraph(ctx, []); g = padGraph.current; applyLevels(g, live.current, true); }
    playChop(ctx, g, i, ctx.currentTime + 0.005, null, kit, buf, e?.sources ?? new Set());
    if (padRec && e) {
      // Write it where you heard it: the screen is ahead of your ears by the output latency
      const lat = (ctx.outputLatency || 0) + (ctx.baseLatency || 0), pos = nowPos.current - lat / (240 / bpm), ce = evAt(chops.events, Math.floor(pos));
      if (!ce) { setHint('Paint a Chops clip on the timeline under the playhead to record pads there.'); return; }
      const at = stepAt(pos - ce.start + (ce.off ?? 0));
      checkpoint(); setChopSteps(s => { const n = [...s]; n[at] = { pad: i, rat: 1 }; return n; });
    }
  };

  // ── The site's loops ───────────────────────────────────────────────────────
  const loopCache = useRef(new Map<string, { buffer: AudioBuffer; acid: AcidInfo | null }>());
  const fetchAudio = async (url: string) => {
    let c = loopCache.current.get(url);
    if (!c) {
      const r = await fetch(url);
      if (!r.ok || (r.headers.get('content-type') ?? '').includes('text/html')) throw new Error(url);
      c = await readAudio(new Uint8Array(await r.arrayBuffer()));
      loopCache.current.set(url, c);
    }
    return c;
  };
  const addLoop = async (l: LibLoop, at = cursor) => {
    try {
      setBusy(`Adding ${l.kit} ${l.name}…`);
      const { buffer, acid } = await fetchAudio(l.url);
      addTrack(buffer, `${l.kit} ${l.name}`, at, { bpm: l.bpm, tempoFrom: 'library', confidence: 1, root: acid?.root ?? null, lock: true, loop: true, src: l.url });
      setHint(`${l.kit} ${l.name} added at bar ${at + 1}. Paint more of it with the Draw tool.`);
    } catch { setHint(`Couldn’t load ${l.name}. Check your connection and try again.`); }
    setBusy('');
  };
  const addKit = async (kit: string) => { for (const l of LOOPS.filter(x => x.kit === kit)) await addLoop(l); };

  // Bring back the library tracks saved with the project. A first visit opens on a starter song
  // painted from Harbor Static, so the timeline shows how the studio works before anything is added.
  useEffect(() => {
    const firstVisit = saved.libTracks === undefined && !saved.pattern && !fromKickPage;
    const starter: [string, Ev[], number][] = [
      ['piano', [{ start: 0, len: 16 }], 0.7], ['texture', [{ start: 0, len: 4 }, { start: 12, len: 4 }], 0.55],
      ['808', [{ start: 4, len: 8 }, { start: 14, len: 2 }], 0.85], ['hi-hat', [{ start: 4, len: 12 }], 0.6], ['bell', [{ start: 8, len: 4 }], 0.55],
    ];
    const list: SavedTrack[] = saved.libTracks ?? (firstVisit ? starter.map(([stem, events, vol], i) => {
      const l = LOOPS.find(x => x.id === `harbor-static-${stem}`)!;
      return { id: `starter-${stem}`, name: `${l.kit} ${l.name}`, color: TRACK_COLORS[i % TRACK_COLORS.length], bpm: l.bpm, tempoFrom: 'library' as const, confidence: 1, root: null, semis: 0, followKey: true,
        lock: true, mode: 'stretch' as const, loop: true, vol, pan: 0, mute: false, solo: false, events, src: l.url };
    }) : []);
    if (firstVisit) setHint('This is a starter song made from the Harbor Static loops. Press Space to hear it, or New to start from nothing.');
    if (!list.length) return;
    let alive = true;
    (async () => {
      const out: AudioTrack[] = [];
      for (const s of list) {
        try {
          let buffer: AudioBuffer | null = null;
          if (s.src) buffer = (await fetchAudio(s.src)).buffer;
          else { const bytes = await getAudio(s.id); if (bytes) buffer = await decodeCtx().decodeAudioData(bytes.slice(0)); }
          if (buffer) out.push({ ...s, buffer, peaks: peaksOf(buffer) });
        } catch { /* skip audio that moved or was cleared */ }
      }
      if (alive && out.length) setTracks(t => [...out, ...t]);
      if (alive && out.length < list.length) setHint(`${list.length - out.length} track${list.length - out.length > 1 ? 's' : ''} couldn’t be brought back (the browser may have cleared its storage).`);
    })();
    return () => { alive = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const togglePreview = async (l: LibLoop) => {
    const same = preview.current?.id === l.id;
    stopPreview();
    if (same) return;
    preview.current = { id: l.id }; setPreviewId(l.id);
    try {
      const ctx = getCtx(), { buffer } = await fetchAudio(l.url), tempo = live.current.bpm;
      if (preview.current?.id !== l.id) return;
      const key = `${l.url}@${tempo}`;
      let buf = loopCache.current.get(key)?.buffer;
      if (!buf) { buf = stretchBuffer(buffer, tempo / l.bpm); loopCache.current.set(key, { buffer: buf, acid: null }); }
      const src = ctx.createBufferSource(), gain = ctx.createGain();
      src.buffer = buf; src.loop = true; gain.gain.value = 0.8;
      const e = engine.current;
      if (e && e.marks.length) {
        // Join the song on the next bar, like dropping a record in on the one
        const barSec = 240 / tempo; let t = e.marks[e.marks.length - 1].t;
        while (t < ctx.currentTime + 0.05) t += barSec;
        src.connect(gain).connect(e.g.bus); src.start(t);
      } else { src.connect(gain).connect(ctx.destination); src.start(); }
      preview.current = { id: l.id, src };
    } catch { stopPreview(); setHint(`Couldn’t load ${l.name}.`); }
  };

  // ── Drums: sounds and patterns ─────────────────────────────────────────────
  const audition = (lane: Lane) => {
    const ctx = getCtx(), g = buildGraph(ctx, []);
    applyLevels(g, live.current, true);
    playHit(ctx, g.lanes[lane], lane, ctx.currentTime + 0.01, DEFAULT_VEL, samples[lane]?.buffer);
    setTimeout(() => g.bus.disconnect(), 2000);
  };
  const loadLaneSound = async (lane: Lane, file?: File) => {
    if (!file) return;
    if (isMidi(file)) return importMidi([file]);
    if (!isAudio(file)) return;
    try {
      const buffer = await decodeCtx().decodeAudioData(await file.arrayBuffer());
      setSamples(s => ({ ...s, [lane]: { buffer, name: file.name, from: 'yours' } }));
      setSelectedLane(lane); setHint(`${LANE_LABEL[lane]} now plays ${file.name}`);
    } catch { setHint(`Couldn’t read ${file.name}. Try a WAV or MP3.`); }
  };
  const resetLaneSound = async (lane: Lane) => {
    const kit = await loadKit(new OfflineAudioContext(1, 1, 44100));
    setSamples(s => { const n = { ...s }; if (kit[lane]) n[lane] = { buffer: kit[lane]!, name: `${lane}.wav`, from: 'kit' }; else delete n[lane]; return n; });
  };
  const applyMidi = (res: ReturnType<typeof fromMidi>, label: string, note?: string) => {
    checkpoint(); setPattern(res.pattern); setRoll(false);
    if (res.bpm) setBpm(clamp(Math.round(res.bpm), 60, 200));
    setDockTab('beat'); setSelectedId('beat');
    setHint(`${label}${res.bpm ? ` at ${Math.round(res.bpm)} BPM` : ''}.${res.bars > 2 ? ` Its first 2 bars are in the beat editor (the file is ${res.bars} bars).` : ''}${note ? ` ${note}` : ''}`);
  };
  const loadMidiPattern = async (lp: LibPattern) => {
    try {
      setBusy(`Loading ${lp.name}…`);
      const files = await Promise.all(lp.files.map(async url => {
        const r = await fetch(url); if (!r.ok) throw new Error(url);
        return { name: url.split('/').pop()!, bytes: new Uint8Array(await r.arrayBuffer()) };
      }));
      applyMidi(fromMidi(files), `Loaded ${lp.name}`, lp.note);
    } catch { setHint(`Couldn’t load ${lp.name}. Check your connection and try again.`); }
    setBusy('');
  };
  async function importMidi(files: File[]) {
    try {
      const res = fromMidi(await Promise.all(files.map(async f => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }))));
      applyMidi(res, `Imported ${files.length === 1 ? files[0].name : `${files.length} MIDI files`}`);
    } catch { setHint('That MIDI file couldn’t be read. Try exporting it again as a standard MIDI file.'); }
  }
  const loadPreset = (id: string) => {
    if (id.startsWith('midi:')) { const lp = MIDI_PATTERNS.find(p => `midi:${p.id}` === id); if (lp) loadMidiPattern(lp); return; }
    const pr = PRESETS.find(p => p.id === id);
    if (pr) { checkpoint(); setPattern(clonePattern(pr.pattern)); setRoll(pr.roll); setHint(pr.note); }
  };

  // ── New, export ────────────────────────────────────────────────────────────
  const newProject = () => {
    stop();
    try { localStorage.removeItem(STORE); localStorage.removeItem('jcr-studio-v1'); } catch { }
    past.current = []; future.current = []; stretched.current.clear(); clearAudio(); setClip(null);
    setChopKit(null); setChopSteps(emptyChops()); setChops({ vol: 0.9, pan: 0, mute: false, solo: false, events: [] }); setPadRec(false);
    setName(FRESH.name); setPattern(emptyPattern()); setBpm(FRESH.bpm); setSwing(FRESH.swing); setHumanize(FRESH.humanize); setRoll(FRESH.roll);
    setBars(FRESH.bars); setLaneVol(fullLanes(0.8)); setLanePan(fullLanes(0)); setLaneMute(fullLanes(false)); setLaneSolo(fullLanes(false));
    setBeat({ vol: 0.9, pan: 0, mute: false, solo: false, events: [{ start: 0, len: FRESH.bars }] });
    setTracks([]); setProjectKey(null); setProjectMinor(null); setLoopOn(false); setRegion({ start: 0, len: 4 }); setCursor(0); setMaster(1);
    setSamples(s => Object.fromEntries(Object.entries(s).filter(([, v]) => v?.from === 'kit')));
    setSelectedId('beat'); setDockTab('beat'); setConfirmNew(false);
    fileHandle.current = null; setLinkedFile(null); deleteMeta('projectFile');
    setHint('New project. Program a beat below, add loops from Sounds, or drop your own audio on the timeline.');
  };

  // ── Project files: the whole song, its audio included, in one file you keep ──
  // Chrome and Edge (File System Access): pick a place once, then it saves there as you work.
  // Everywhere else: Save downloads the file and Open reads one back with a file picker.
  type Writable = { write(d: Blob): Promise<void>; close(): Promise<void> };
  type FileHandle = { name: string; getFile(): Promise<File>; createWritable(): Promise<Writable>; queryPermission?(o: { mode: 'readwrite' }): Promise<PermissionState>; requestPermission?(o: { mode: 'readwrite' }): Promise<PermissionState> };
  type Pickers = { showSaveFilePicker(o: object): Promise<FileHandle>; showOpenFilePicker(o: object): Promise<FileHandle[]> };
  const fsa = typeof window !== 'undefined' && 'showSaveFilePicker' in window && 'showOpenFilePicker' in window;
  const FILE_TYPES = [{ description: 'Jersey Club Studio project', accept: { 'application/octet-stream': [PROJECT_EXT] } }];
  const fileHandle = useRef<FileHandle | null>(null);
  /** The file this song saves to; ok is false until the browser lets us write without asking */
  const [linkedFile, setLinkedFile] = useState<{ name: string; ok: boolean } | null>(null);
  const openInput = useRef<HTMLInputElement>(null);
  useEffect(() => { // after a reload, link the same file again (writing may need one click on Save)
    if (!fsa) return;
    getMeta<FileHandle>('projectFile').then(async h => {
      if (!h?.createWritable) return;
      fileHandle.current = h;
      const perm = await h.queryPermission?.({ mode: 'readwrite' }).catch(() => 'prompt');
      setLinkedFile({ name: h.name, ok: perm === 'granted' });
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** The song plus every track's own audio (as imported, or recorded) packed into one file */
  const projectBytes = async () => {
    const s = savedNow(), audio: Record<string, Uint8Array> = {};
    for (const t of tracks.filter(x => !x.src)) audio[t.id] = new Uint8Array((await getAudio(t.id)) ?? (await wavBlob(t.buffer).arrayBuffer()));
    s.libTracks = tracks.filter(t => t.src || audio[t.id]).map(({ buffer: _b, peaks: _p, ...rest }) => (audio[rest.id] ? { ...rest, stored: true } : rest));
    return packProject(s as unknown as Record<string, unknown>, audio);
  };
  const latestBytes = useRef(projectBytes); latestBytes.current = projectBytes;
  const writing = useRef<Promise<boolean> | null>(null), writeAgain = useRef(false);
  /** Write the linked file. Changes made during a write are written straight after it. */
  const writeFile = (): Promise<boolean> => {
    const h = fileHandle.current;
    if (!h) return Promise.resolve(false);
    if (writing.current) { writeAgain.current = true; return writing.current; }
    writing.current = (async () => {
      try {
        do { writeAgain.current = false; const data = await latestBytes.current(), w = await h.createWritable(); await w.write(new Blob([data])); await w.close(); } while (writeAgain.current);
        return true;
      } catch { setLinkedFile(f => f && { ...f, ok: false }); return false; } finally { writing.current = null; }
    })();
    return writing.current;
  };
  // Autosave to the linked file, a moment after each change
  useEffect(() => {
    if (!linkedFile?.ok || opening.current) return;
    const t = setTimeout(() => { writeFile(); }, 1500);
    return () => clearTimeout(t);
  }, [linkedFile?.ok, name, pattern, bpm, swing, humanize, roll, bars, laneVol, lanePan, laneMute, laneSolo, beat, tracks, chopKit, chopSteps, chops, projectKey, projectMinor, loopOn, region, master]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveProject = async () => {
    persistStorage();
    if (fsa) {
      try {
        let h = fileHandle.current;
        if (!h) h = await (window as unknown as Pickers).showSaveFilePicker({ suggestedName: `${fileBase}${PROJECT_EXT}`, types: FILE_TYPES });
        else if ((await h.queryPermission?.({ mode: 'readwrite' })) !== 'granted' && (await h.requestPermission?.({ mode: 'readwrite' })) !== 'granted') {
          setHint(`The browser didn’t allow saving to ${h.name}. Press Save again to allow it.`); return;
        }
        fileHandle.current = h; putMeta('projectFile', h);
        setBusy(`Saving ${h.name}…`); const ok = await writeFile(); setBusy('');
        if (ok) { setLinkedFile({ name: h.name, ok: true }); setHint(`Saved to ${h.name}. It keeps saving there as you work.`); }
        else { fileHandle.current = null; setLinkedFile(null); deleteMeta('projectFile'); setHint(`Couldn’t write ${h.name}. Press Save to pick another place.`); }
      } catch (e) { setBusy(''); if ((e as Error)?.name !== 'AbortError') setHint('Couldn’t save the project file. Try again, or export a WAV to be safe.'); }
      return;
    }
    setBusy('Saving…');
    try {
      const data = await projectBytes();
      saveFile(new Blob([data], { type: 'application/octet-stream' }), `${fileBase}${PROJECT_EXT}`);
      setHint(`Downloaded ${fileBase}${PROJECT_EXT}. Open it here on any device to carry on, audio included.`);
    } catch { setHint('Couldn’t save the project file. Try again, or export a WAV to be safe.'); }
    setBusy('');
  };

  /** Open a project file: its audio goes into this browser's storage, then the studio reloads into it */
  const loadProjectFile = async (file: File, handle: FileHandle | null) => {
    let parsed: ReturnType<typeof unpackProject>;
    try { parsed = unpackProject(new Uint8Array(await file.arrayBuffer())); }
    catch (e) { setHint(e instanceof ProjectFileError ? e.message : `Couldn’t open ${file.name}.`); return; }
    if ((tracks.length || events(pattern).length) && !window.confirm(`Open ${file.name}? It replaces the song in the studio now.`)) return;
    opening.current = true; stop(); setBusy(`Opening ${file.name}…`);
    const fail = (msg: string) => { opening.current = false; setBusy(''); setHint(msg); };
    await clearAudio();
    for (const [id, data] of Object.entries(parsed.audio)) {
      if (!(await putAudio(id, data.slice().buffer as ArrayBuffer))) return fail('This browser is out of room for the project’s audio. Free some space and try again.');
    }
    const p = parsed.manifest.project as Partial<Saved>;
    if (Array.isArray(p.libTracks)) p.libTracks = p.libTracks.map(t => (parsed.audio[t.id] ? { ...t, stored: true } : t));
    try { localStorage.setItem(STORE, JSON.stringify(p)); } catch { return fail('This browser is out of room for the project. Free some space and try again.'); }
    if (handle) await putMeta('projectFile', handle); else await deleteMeta('projectFile');
    persistStorage();
    window.location.reload();
  };
  const openProject = async () => {
    if (!fsa) { openInput.current?.click(); return; }
    try {
      const [h] = await (window as unknown as Pickers).showOpenFilePicker({ types: FILE_TYPES });
      if (h) await loadProjectFile(await h.getFile(), h);
    } catch (e) { if ((e as Error)?.name !== 'AbortError') setHint('Couldn’t open that file.'); }
  };
  const saveTitle = linkedFile ? `Saving to ${linkedFile.name}${linkedFile.ok ? ' as you work' : '. Press to allow saving again'}` : fsa ? 'Save the project to a file. It keeps saving there as you work' : 'Download the project as one file, audio included';

  const fileBase = (name.trim() || 'jersey-club-beat').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'jersey-club-beat';
  const exportWav = async () => {
    const v = live.current, from = v.loopOn ? v.region.start : 0, to = Math.min(v.bars, v.loopOn ? v.region.start + v.region.len : v.bars), barSec = 240 / v.bpm;
    setBusy(`Rendering bars ${from + 1} to ${to}…`);
    await new Promise(r => setTimeout(r, 30));
    const ctx = new OfflineAudioContext(2, Math.ceil(((to - from) * barSec + 1.5) * 44100), 44100), g = buildGraph(ctx, v.tracks.map(t => t.id));
    applyLevels(g, v);
    for (let b = from; b < to; b++) scheduleBar(ctx, g, b, (b - from) * barSec, b === from, v, true);
    saveFile(wavBlob(await ctx.startRendering()), `${fileBase}-${v.bpm}bpm.wav`);
    setBusy(''); setHint(`Saved ${fileBase}-${v.bpm}bpm.wav (bars ${from + 1} to ${to}).`);
  };
  /** Every track as its own WAV, same length and start, no master processing: ready for a mix engineer or another DAW */
  const exportStems = async () => {
    const v = live.current, from = v.loopOn ? v.region.start : 0, to = Math.min(v.bars, v.loopOn ? v.region.start + v.region.len : v.bars), barSec = 240 / v.bpm;
    const stems = [...(v.beat.events.length ? [{ id: 'beat', name: 'beat' }] : []), ...(v.chopKit && v.chops.events.length ? [{ id: 'chops', name: 'chops' }] : []), ...v.tracks.filter(t => t.events.length).map(t => ({ id: t.id, name: t.name }))];
    for (const [i, st] of stems.entries()) {
      setBusy(`Rendering stem ${i + 1} of ${stems.length}: ${st.name}…`);
      await new Promise(r => setTimeout(r, 30));
      const only = { ...v, beat: st.id === 'beat' ? { ...v.beat, mute: false, solo: false } : { ...v.beat, events: [] }, chops: st.id === 'chops' ? { ...v.chops, mute: false, solo: false } : { ...v.chops, events: [] },
        // the chop stem needs its source track's audio, but not the track itself playing
        tracks: v.tracks.filter(t => t.id === st.id || (st.id === 'chops' && t.id === v.chopKit?.srcId)).map(t => ({ ...t, mute: false, solo: false, events: t.id === st.id ? t.events : [] })) };
      const ctx = new OfflineAudioContext(2, Math.ceil(((to - from) * barSec + 2.5) * 44100), 44100), g = buildGraph(ctx, only.tracks.map(t => t.id), true);
      applyLevels(g, only);
      for (let b = from; b < to; b++) scheduleBar(ctx, g, b, (b - from) * barSec, b === from, only, true);
      saveFile(wavBlob(await ctx.startRendering()), `${fileBase}-${String(i + 1).padStart(2, '0')}-${slug(st.name) || 'track'}-${v.bpm}bpm.wav`);
      await new Promise(r => setTimeout(r, 400)); // give the browser a moment to start each download
    }
    setBusy(''); setHint(`Saved ${stems.length} stems, bars ${from + 1} to ${to}. Each starts at the same point, so they line up in any DAW.`);
  };
  const exportMidi = () => saveFile(new Blob([toMidi(pattern, bpm, { loops: Math.max(1, bars / 2), swing, roll })], { type: 'audio/midi' }), `${fileBase}-${bpm}bpm.mid`);
  const exportAcid = async (t: AudioTrack) => {
    const bytes = new Uint8Array(await wavBlob(t.buffer).arrayBuffer());
    const out = withAcid(bytes, { tempo: t.bpm, beats: Math.round((t.buffer.duration * t.bpm) / 60), root: t.root, oneShot: !t.loop });
    const safe = t.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'loop';
    saveFile(new Blob([out], { type: 'audio/wav' }), `${safe}-${Math.round(t.bpm)}bpm${t.root != null ? `-${KEY_NAMES[t.root].replace('#', 's')}` : ''}.wav`);
    setHint(`Saved ${t.name} as an ACIDized WAV: ACID, FL Studio and other DAWs will read its tempo${t.root != null ? ' and key' : ''}.`);
  };

  // ── Tap tempo and shortcuts ────────────────────────────────────────────────
  const taps = useRef<number[]>([]);
  const tap = () => {
    const now = performance.now();
    if (taps.current.length && now - taps.current[taps.current.length - 1] > 2000) taps.current = [];
    taps.current = [...taps.current, now].slice(-5);
    if (taps.current.length >= 2) {
      const d = taps.current.slice(1).map((t, i) => t - taps.current[i]), avg = d.reduce((a, b) => a + b, 0) / d.length;
      setBpm(clamp(Math.round(60000 / avg), 60, 200));
    }
  };
  const saveRef = useRef(saveProject); saveRef.current = saveProject;
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const el = ev.target as HTMLElement, tag = el?.tagName;
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') { ev.preventDefault(); saveRef.current(); return; } // Save project, not the web page
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const mod = ev.ctrlKey || ev.metaKey, k = ev.key.toLowerCase();
      if (mod && k === 'z') { ev.preventDefault(); ev.shiftKey ? redo() : undo(); return; }
      if (mod && k === 'y') { ev.preventDefault(); redo(); return; }
      if (mod && k === 'd') { ev.preventDefault(); duplicateClip(); return; }
      if (ev.code === 'Space' && tag !== 'BUTTON' && el?.getAttribute('role') !== 'slider') { ev.preventDefault(); toggle(); return; }
      if (el?.closest('[data-chops]') && PAD_KEYS.includes(k) && !mod) return; // the pads have the keyboard
      if (el?.getAttribute('aria-pressed') !== null && el?.closest('[data-beat-grid]')) return; // T on a step is a triplet switch
      if (mod) return;
      if (ev.key === 'Delete' || ev.key === 'Backspace') { if (clip) { ev.preventDefault(); deleteClip(); } return; }
      if (ev.key === 'Escape') { setClip(null); return; }
      if (k === 's') { splitClip(); return; }
      if (k === 'r') { record(); return; }
      if (k === 'm') { setMetronome(x => !x); return; }
      if (k === 'd') setTool('draw'); else if (k === 'v') setTool('select'); else if (k === 'e') setTool('erase');
      else if (k === 'l') setLoopOn(x => !x); else if (ev.key === 'Home') setCursor(0);
    };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  });

  // ── Dock resize ────────────────────────────────────────────────────────────
  const dockDrag = (e: React.PointerEvent) => {
    const y0 = e.clientY, h0 = dockH;
    const mv = (m: PointerEvent) => setDockH(clamp(h0 + (y0 - m.clientY), 150, 620));
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  };

  const selTrack = tracks.find(t => t.id === selectedId) ?? null;
  const kicks = events(pattern, { roll }).filter(e => e.lane === 'kick');
  const strips: Strip[] = [
    { id: 'beat', name: 'Beat', color: '#B44DFF', ...beat, set: x => updateBeat(x) },
    ...(chopKit ? [{ id: 'chops', name: 'Chops', color: '#FF4FA3', ...chops, set: (x: Partial<BeatTrack>) => updateChops(x) }] : []),
    ...tracks.map(t => ({ id: t.id, name: t.name, color: t.color, vol: t.vol, pan: t.pan, mute: t.mute, solo: t.solo, filter: t.filter, verb: t.verb, set: (x: Partial<AudioTrack>) => updateTrack(t.id, x) })),
  ];
  const status = busy || hint || (compact
    ? ({
        song: 'Press play. Move: tap a clip, then drag it. Draw paints clips with your finger. The tool bar splits, copies and deletes the selected clip.',
        beat: 'Pick a drum, then tap the grid. Triplet buttons turn a beat into three quick hits.',
        chops: 'Load a sample, press Chop, then tap the pads. Rec pads writes what you play into the pattern.',
        sounds: 'Tap a loop to hear it, then add it to the song.',
        mixer: 'Levels, filter and reverb for every track.',
        clip: 'Tempo, key and transpose for the selected track.',
      } as Record<string, string>)[view] ?? ''
    : 'Space plays. D paints clips, V moves and resizes, E erases. Click a clip, then S splits it at the marker, Ctrl+D duplicates, Delete removes. R records, M is the click, L loops.');
  const sq = compact ? 'w-10 h-10' : 'w-8 h-8';
  const toolButton = (id: Tool, label: string, key: string, Icon: typeof Pencil) => (
    <button onClick={() => setTool(id)} aria-pressed={tool === id} aria-label={`${label} tool (${key})`} title={`${label} (${key})`}
      className={`${sq} shrink-0 rounded-md flex items-center justify-center`} style={{ background: tool === id ? C.accent : C.raised, border: `1px solid ${tool === id ? C.accent : C.line}`, color: tool === id ? '#fff' : C.dim }}>
      <Icon className="w-3.5 h-3.5" aria-hidden="true" />
    </button>
  );
  const tabs: [DockTab, string, typeof Drum][] = [['beat', 'Beat editor', Drum], ['chops', 'Chops', Scissors], ['sounds', 'Sounds', Library], ['mixer', 'Mixer', SlidersVertical], ['clip', 'Clip', AudioWaveform]];

  // ── Pieces shared by the full layout and the compact (phone and tablet) layout ──
  const newDialog = confirmNew && (
    <div role="dialog" aria-label="Start a new project" className="absolute top-10 left-0 z-50 w-72 max-w-[calc(100vw-2rem)] p-3 rounded-lg text-xs" style={{ background: C.panel, border: `1px solid ${C.line}`, boxShadow: '0 12px 30px rgba(0,0,0,0.6)' }}>
      <p className="text-[#ECE6F7] font-semibold">Start a new project?</p>
      <p className="text-[#A99DBF] mt-1">This clears the song, the beat, your loaded sounds and tracks on this device. Export first if you want to keep it.</p>
      <div className="flex gap-2 mt-3">
        <button onClick={() => { newProject(); setMenuOpen(false); }} className="h-9 px-3 rounded-md font-bold text-white" style={{ background: C.hot }}>Clear and start new</button>
        <button onClick={() => setConfirmNew(false)} className={`${toolBtn} h-9`} style={toolStyle}>Cancel</button>
      </div>
    </div>
  );
  const undoRedo = <>
    <button onClick={undo} disabled={!past.current.length} className={`${toolBtn} ${compact ? 'h-10 w-10 justify-center' : 'h-8'}`} style={toolStyle} aria-label="Undo" title="Undo (Ctrl+Z)"><Undo2 className="w-3.5 h-3.5" aria-hidden="true" /></button>
    <button onClick={redo} disabled={!future.current.length} className={`${toolBtn} ${compact ? 'h-10 w-10 justify-center' : 'h-8'}`} style={toolStyle} aria-label="Redo" title="Redo (Ctrl+Shift+Z)"><Redo2 className="w-3.5 h-3.5" aria-hidden="true" /></button>
  </>;
  const clipTools = <>
    <button onClick={splitClip} aria-label="Split the clip at the marker (S)" title="Split the clip at the marker (S)" className={`${sq} shrink-0 rounded-md flex items-center justify-center hover:bg-[#251C37]`} style={toolStyle}><Scissors className="w-3.5 h-3.5" aria-hidden="true" /></button>
    <button onClick={duplicateClip} aria-label="Duplicate the selected clip (Ctrl+D)" title="Duplicate the selected clip (Ctrl+D)" className={`${sq} shrink-0 rounded-md flex items-center justify-center hover:bg-[#251C37]`} style={toolStyle}><Copy className="w-3.5 h-3.5" aria-hidden="true" /></button>
    {compact && <button onClick={deleteClip} disabled={!clip} aria-label="Delete the selected clip" className={`${sq} shrink-0 rounded-md flex items-center justify-center disabled:opacity-40`} style={toolStyle}><Trash2 className="w-3.5 h-3.5" aria-hidden="true" /></button>}
  </>;
  const backBtn = <button onClick={() => { stop(); setCursor(loopOn ? region.start : 0); }} aria-label="Go to the start" title="Go to the start (Home)" className={`${compact ? 'w-10 h-11' : 'w-8 h-9'} shrink-0 rounded-md flex items-center justify-center hover:bg-[#251C37]`} style={toolStyle}><SkipBack className="w-3.5 h-3.5" aria-hidden="true" /></button>;
  const playBtn = (
    <button onClick={toggle} aria-label={playing ? 'Stop' : 'Play'} title="Play / stop (Space)" className={`${compact ? 'w-14 h-11' : 'w-12 h-9'} shrink-0 rounded-md flex items-center justify-center`}
      style={{ background: playing ? C.lcd : 'linear-gradient(135deg, #9D00FF, #FF0080)', color: playing ? '#05030A' : '#fff' }}>
      {playing ? <Square className="w-4 h-4 fill-current" aria-hidden="true" /> : <Play className="w-4 h-4 fill-current" aria-hidden="true" />}
    </button>
  );
  const recBtn = (
    <button onClick={record} aria-pressed={!!recording} aria-label={recording ? 'Stop recording' : 'Record from the microphone (R)'} title={recording ? 'Stop recording' : 'Record a take from the microphone at the marker (R)'}
      className={`${compact ? 'w-11 h-11' : 'w-9 h-9'} shrink-0 rounded-md flex items-center justify-center`} style={{ background: recording ? '#FF3355' : C.raised, border: `1px solid ${recording ? '#FF3355' : C.line}` }}>
      <Mic className="w-3.5 h-3.5" aria-hidden="true" style={{ color: recording ? '#fff' : '#FF5577' }} />
    </button>
  );
  const loopToggle = <Toggle on={loopOn} onClick={() => setLoopOn(x => !x)} label="Loop the region" color={C.amber} title="Loop the region (L)"><Repeat className="w-3.5 h-3.5" aria-hidden="true" /></Toggle>;
  const clickToggle = <Toggle on={metronome} onClick={() => setMetronome(x => !x)} label="Metronome click (M)" color={C.lcd} title="Metronome click (M)"><Timer className="w-3.5 h-3.5" aria-hidden="true" /></Toggle>;
  const lcd = (
    <div className={`pl-3 pr-2 ${compact ? 'h-11 flex-1 min-w-0' : 'h-10'} rounded-md flex items-center gap-2.5 font-mono`} style={lcdStyle}>
      <div className="flex flex-col justify-center">
        <span ref={posText} className="text-base leading-none font-bold tabular-nums">001.1.1</span>
        <span ref={timeText} className="text-[10px] leading-none mt-1 opacity-80 tabular-nums">00:00.000</span>
      </div>
      <div className="flex flex-col items-center justify-center gap-1.5" aria-hidden="true">
        <div className="flex gap-1">{[0, 1, 2, 3].map(i => <span key={i} ref={el => { leds.current[i] = el; }} className="w-1.5 h-1.5 rounded-full" style={{ background: i === 0 ? C.hot : C.lcd, opacity: 0.16 }} />)}</div>
        <canvas ref={specRef} width={96} height={28} className="hidden 2xl:block w-12 h-3.5" />
      </div>
    </div>
  );
  const tempoBox = (
    <div className={`pl-2.5 pr-1 ${compact ? 'h-11' : 'h-10'} shrink-0 rounded-md flex items-center gap-1 font-mono`} style={lcdStyle}>
      <label className="flex flex-col justify-center">
        <span className="text-[9px] leading-none opacity-70">tempo</span>
        <input type="number" inputMode="numeric" min={60} max={200} step={1} value={bpm} onChange={e => setBpm(clamp(Number(e.target.value) || 140, 60, 200))} aria-label="Tempo in BPM"
          className="w-11 bg-transparent text-lg leading-none font-bold tabular-nums mt-0.5" style={{ color: C.lcd }} />
      </label>
      {!compact && <div className="flex flex-col gap-0.5">
        <button onClick={() => setBpm(b => clamp(Math.round(b * 2), 60, 200))} className="h-4 px-1 rounded text-[9px] leading-none hover:bg-[#1B1428]" aria-label="Double the tempo" title="Double the tempo">×2</button>
        <button onClick={() => setBpm(b => clamp(Math.round(b / 2), 60, 200))} className="h-4 px-1 rounded text-[9px] leading-none hover:bg-[#1B1428]" aria-label="Halve the tempo" title="Halve the tempo">÷2</button>
      </div>}
      <button onClick={tap} className={`${compact ? 'h-9' : 'h-8'} px-1.5 rounded text-[10px] font-bold hover:bg-[#1B1428]`} style={{ border: `1px solid ${C.line}` }} title="Tap along to set the tempo">TAP</button>
    </div>
  );
  const keySelect = (
    <label className={`px-2.5 ${compact ? 'h-11' : 'h-10'} rounded-md flex flex-col justify-center font-mono`} style={lcdStyle}>
      <span className="text-[9px] leading-none opacity-70">key</span>
      <select value={projectKey == null ? '' : projectMinor == null ? `${projectKey}` : `${projectKey}:${projectMinor ? 'm' : 'M'}`} aria-label="Project key"
        onChange={e => { const [r, m] = e.target.value.split(':'); setProjectKey(r === '' ? null : Number(r)); setProjectMinor(m == null ? null : m === 'm'); }}
        className="bg-transparent text-sm font-bold leading-none mt-0.5" style={{ color: C.lcd }}>
        <option value="">none</option>
        {projectKey != null && projectMinor == null && <option value={`${projectKey}`}>{KEY_NAMES[projectKey]}</option>}
        {KEY_NAMES.flatMap((k, i) => [false, true].map(minor => <option key={`${k}${minor}`} value={`${i}:${minor ? 'm' : 'M'}`}>{k}{minor ? 'm' : ''} {camelot(i, minor)}</option>))}
      </select>
    </label>
  );
  const lengthZoom = <>
    <label className="flex items-center" title="Song length">
      <select value={bars} onChange={e => setBars(Number(e.target.value))} className={`${compact ? 'h-9' : 'h-6'} px-1 rounded text-xs text-white`} style={{ background: C.well, border: `1px solid ${C.line}` }} aria-label="Song length">
        {BAR_OPTIONS.map(b => <option key={b} value={b}>{b} bars</option>)}
      </select>
    </label>
    <label className="flex items-center gap-1 text-[#A99DBF]" title="Zoom the timeline">
      <ZoomIn className="w-3.5 h-3.5" aria-hidden="true" />
      <input type="range" min={20} max={200} value={ppb} onChange={e => setPpb(Number(e.target.value))} aria-label="Timeline zoom" className={`${compact ? 'w-28' : 'w-14'} accent-[#9D00FF]`} />
    </label>
  </>;
  const trackView = (
    <TrackView bars={bars} ppb={ppb} tool={tool} bpm={bpm} beat={beat} tracks={tracks} kicks={kicks}
      selectedId={selectedId} onSelect={selectTrack} setEvents={setEvents} updateBeat={updateBeat} updateTrack={updateTrack} removeTrack={removeTrack}
      cursor={cursor} setCursor={b => { setCursor(b); if (engine.current) { stop(true); start(b); } }} loopOn={loopOn} region={region} setRegion={r => { setRegion(r); setLoopOn(true); }}
      onDropFiles={addFiles} onDropLoop={(id, bar) => { const l = LOOPS.find(x => x.id === id); if (l) addLoop(l, bar); }} onAddAudio={f => addFiles(f)}
      playheadRef={playheadRef} scrollRef={scrollRef} register={register} onHint={setHint}
      clip={clip} onSelectClip={setClip} recording={recording}
      chops={chopKit ? { track: chops, steps: chopSteps, name: chopKit.name } : null} updateChops={updateChops} compact={compact} />
  );
  const panelBody = (tab: DockTab) => {
    if (tab === 'beat') return (
      <BeatEditor pattern={pattern} setPattern={fn => setPattern(fn)} checkpoint={checkpoint} setHint={setHint} compact={compact}
        selected={selectedLane} setSelected={setSelectedLane} step={playing ? step : -1} samples={samples}
        laneVol={laneVol} setLaneVol={setLaneVol} lanePan={lanePan} setLanePan={setLanePan} laneMute={laneMute} setLaneMute={setLaneMute} laneSolo={laneSolo} setLaneSolo={setLaneSolo}
        onAudition={audition} onLoadSound={loadLaneSound} onResetSound={resetLaneSound} onLoadPreset={loadPreset}
        controls={<>
          <div className="flex items-center gap-1.5">
            <Knob size={compact ? 30 : 24} value={swing} min={50} max={75} reset={50} onChange={v => setSwing(Math.round(v))} label="Swing" format={v => `${Math.round(v)}%`} onHint={setHint} />
            <span className="text-[10px] text-[#A99DBF] leading-tight">Swing<span className="block text-white font-mono">{swing}%</span></span>
          </div>
          <div className="flex items-center gap-1.5">
            <Knob size={compact ? 30 : 24} value={humanize} min={0} max={1} reset={0} onChange={setHumanize} label="Humanize" color={C.lcd} format={v => `${Math.round(v * 100)}%`} onHint={setHint} />
            <span className="text-[10px] text-[#A99DBF] leading-tight">Humanize<span className="block text-white font-mono">{Math.round(humanize * 100)}%</span></span>
          </div>
          <Toggle on={roll} onClick={() => setRoll(r => !r)} label="Kick roll at the end of every 2 bars" color={C.hot}>Roll</Toggle>
        </>} />
    );
    if (tab === 'chops') {
      const src = chopKit ? tracks.find(t => t.id === chopKit.srcId) : undefined;
      return (
        <ChopPanel kit={src ? chopKit : null} buffer={src?.buffer ?? null} srcBpm={src?.bpm ?? bpm} compact={compact}
          sources={tracks.map(t => ({ id: t.id, name: t.name, bpm: t.bpm, buffer: t.buffer }))}
          steps={chopSteps} setSteps={setChopSteps} checkpoint={checkpoint} step={playing && chopKit ? chopStep : -1}
          selected={chopSel} setSelected={setChopSel} padRec={padRec} setPadRec={setPadRec} playing={playing}
          registerPad={(i, el) => { padEls.current[i] = el; }} onPad={hitPad}
          onChop={(id, mode, count, win) => { const t = tracks.find(x => x.id === id); if (t) makeChops(t.id, t.buffer, t.bpm, t.name, mode, count, win); }}
          setKit={fn => setChopKit(k => (k ? fn(k) : k))} onDropFiles={chopFiles} onHint={setHint} />
      );
    }
    if (tab === 'sounds') return (
      <SoundBrowser loops={LOOPS} patterns={MIDI_PATTERNS} previewId={previewId} bpm={bpm} playing={playing} busy={!!busy} compact={compact}
        onPreview={togglePreview} onAdd={l => addLoop(l)} onAddKit={addKit} onLoadPattern={loadMidiPattern} onImportMidi={importMidi} />
    );
    if (tab === 'mixer') return <Mixer strips={strips} master={master} setMaster={setMaster} register={register} onHint={setHint} />;
    return (
      <ClipPanel track={selTrack} bpm={bpm} projectKey={projectKey} projectMinor={projectMinor} update={p => selTrack && updateTrack(selTrack.id, p)} compact={compact}
        onRemove={() => selTrack && removeTrack(selTrack.id)} onExportAcid={() => selTrack && exportAcid(selTrack)} onChop={() => selTrack && chopTrack(selTrack)} />
    );
  };
  const views: ['song' | DockTab, string, typeof Drum][] = [['song', 'Song', ListMusic], ['beat', 'Beat', Drum], ['chops', 'Chops', Scissors], ['sounds', 'Sounds', Library], ['mixer', 'Mixer', SlidersVertical], ['clip', 'Clip', AudioWaveform]];

  const compactFrame = (
    <div className="relative rounded-xl overflow-hidden flex flex-col text-[#ECE6F7] h-[calc(100dvh-210px)] md:h-[calc(100dvh-7.5rem)] min-h-[500px]" style={{ background: C.frame, border: `1px solid ${C.line}` }}>
      <div className="px-2.5 py-2 flex flex-col gap-2 shrink-0" style={{ background: C.panel, borderBottom: `1px solid ${C.line}` }}>
        <div className="flex items-center gap-1.5 relative">
          <div className="flex-1 min-w-0">
            <h1 className="text-[10px] font-semibold text-[#A99DBF] leading-none">Jersey Club Studio</h1>
            <input value={name} onChange={e => setName(e.target.value.slice(0, 60))} aria-label="Project name" className="w-full bg-transparent text-sm font-bold text-white truncate rounded focus:bg-[#07050C]" />
          </div>
          {undoRedo}
          <button onClick={() => setMenuOpen(v => !v)} aria-expanded={menuOpen} aria-label="Project and export" className="h-10 px-3 rounded-md text-xs font-bold flex items-center gap-1.5" style={{ background: menuOpen ? C.accent : C.raised, border: `1px solid ${menuOpen ? C.accent : C.line}` }}>
            <MoreHorizontal className="w-4 h-4" aria-hidden="true" /> Export
          </button>
        </div>
        <div className="flex items-center gap-1.5">{backBtn}{playBtn}{recBtn}{lcd}{tempoBox}</div>
      </div>

      {menuOpen && <>
        <div className="absolute inset-0 z-30" style={{ background: 'rgba(5,3,10,0.55)' }} onClick={() => { setMenuOpen(false); setConfirmNew(false); }} aria-hidden="true" />
        <div role="dialog" aria-label="Project and export" className="absolute z-40 right-2 left-2 top-14 p-3 rounded-xl flex flex-col gap-3 max-h-[75%] overflow-y-auto" style={{ background: C.panel, border: `1px solid ${C.line}`, boxShadow: '0 16px 40px rgba(0,0,0,0.7)' }}>
          <div className="flex items-center justify-between">
            <span className="text-sm font-bold">Project</span>
            <button onClick={() => { setMenuOpen(false); setConfirmNew(false); }} aria-label="Close" className="w-9 h-9 rounded-md flex items-center justify-center" style={toolStyle}><X className="w-4 h-4" aria-hidden="true" /></button>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <button onClick={() => { exportWav(); setMenuOpen(false); }} disabled={!!busy} className="h-12 rounded-md text-xs font-bold flex flex-col items-center justify-center gap-0.5 disabled:opacity-40" style={toolStyle}><FileAudio className="w-4 h-4" aria-hidden="true" /> WAV</button>
            <button onClick={() => { exportStems(); setMenuOpen(false); }} disabled={!!busy} className="h-12 rounded-md text-xs font-bold flex flex-col items-center justify-center gap-0.5 disabled:opacity-40" style={toolStyle}><Layers className="w-4 h-4" aria-hidden="true" /> Stems</button>
            <button onClick={() => { exportMidi(); setMenuOpen(false); }} className="h-12 rounded-md text-xs font-bold flex flex-col items-center justify-center gap-0.5" style={toolStyle}><Download className="w-4 h-4" aria-hidden="true" /> MIDI</button>
          </div>
          <p className="text-[11px] text-[#8F82A8] -mt-1">{loopOn ? `Exports the loop region, bars ${region.start + 1} to ${region.start + region.len}.` : 'Exports the whole song.'}</p>
          <div className="flex flex-wrap items-center gap-2">
            {keySelect}
            <div className="flex items-center gap-1">
              <button onClick={() => setBpm(b => clamp(Math.round(b * 2), 60, 200))} className="h-11 px-3 rounded-md text-xs font-bold" style={toolStyle} aria-label="Double the tempo">Tempo ×2</button>
              <button onClick={() => setBpm(b => clamp(Math.round(b / 2), 60, 200))} className="h-11 px-3 rounded-md text-xs font-bold" style={toolStyle} aria-label="Halve the tempo">÷2</button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">{lengthZoom}</div>
          <div className="flex items-center gap-2 text-xs text-[#A99DBF]">{loopToggle}<span>Loop region</span>{clickToggle}<span>Click</span></div>
          <div className="grid grid-cols-2 gap-2">
            <button onClick={() => { saveProject(); setMenuOpen(false); }} disabled={!!busy} className="h-12 rounded-md text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-40" style={toolStyle} title={saveTitle}><SaveIcon className="w-4 h-4" aria-hidden="true" /> Save project</button>
            <button onClick={() => { openProject(); setMenuOpen(false); }} disabled={!!busy} className="h-12 rounded-md text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-40" style={toolStyle}><FolderOpen className="w-4 h-4" aria-hidden="true" /> Open project</button>
          </div>
          {linkedFile && <p className="text-[11px] text-[#A99DBF] -mt-1">{saveTitle}.</p>}
          <div className="relative">
            <button onClick={() => setConfirmNew(v => !v)} aria-expanded={confirmNew} className={`${toolBtn} h-10`} style={toolStyle}><FilePlus2 className="w-3.5 h-3.5" aria-hidden="true" /> New project</button>
            {newDialog}
          </div>
        </div>
      </>}

      <div className="flex-1 min-h-0 flex flex-col">
        {view === 'song' ? <>
          <div className="flex items-center gap-1.5 px-2 py-1.5 overflow-x-auto shrink-0" role="toolbar" aria-label="Edit tools" style={{ background: C.panel, borderBottom: `1px solid ${C.lineSoft}` }}>
            {toolButton('select', 'Move', 'V', MousePointer2)}{toolButton('draw', 'Draw', 'D', Pencil)}{toolButton('erase', 'Erase', 'E', Eraser)}
            <span aria-hidden="true" className="w-px h-6 mx-0.5 shrink-0" style={{ background: C.line }} />
            {clipTools}
            <span aria-hidden="true" className="w-px h-6 mx-0.5 shrink-0" style={{ background: C.line }} />
            {loopToggle}{clickToggle}
          </div>
          <div className="flex-1 min-h-0">{trackView}</div>
        </> : (
          <div className="flex-1 min-h-0 overflow-auto overscroll-contain" data-beat-grid={view === 'beat' ? '' : undefined}>{panelBody(view)}</div>
        )}
      </div>
      <div role="status" className="px-3 py-1.5 text-[11px] leading-snug text-[#A99DBF] line-clamp-2 shrink-0" style={{ background: C.well, borderTop: `1px solid ${C.line}` }}>{status}</div>
      <nav role="tablist" aria-label="Studio views" className="grid grid-cols-6 shrink-0" style={{ background: C.panel, borderTop: `1px solid ${C.line}` }}>
        {views.map(([id, label, Icon]) => {
          const on = view === id;
          return (
            <button key={id} role="tab" aria-selected={on} onClick={() => { setView(id); setHint(''); if (id !== 'song') setDockTab(id); }}
              className="h-14 flex flex-col items-center justify-center gap-1 text-[10px] font-semibold relative" style={{ color: on ? C.text : C.faint }}>
              {on && <span aria-hidden="true" className="absolute top-0 inset-x-3 h-0.5 rounded-b" style={{ background: id === 'chops' ? C.hot : C.lcd }} />}
              <Icon className="w-[18px] h-[18px]" aria-hidden="true" style={{ color: on ? (id === 'chops' ? C.hot : C.lcd) : undefined }} />
              {label}
            </button>
          );
        })}
      </nav>
    </div>
  );

  const fullFrame = (
    <div className="overflow-x-auto rounded-xl" style={{ border: `1px solid ${C.line}`, boxShadow: '0 20px 60px rgba(0,0,0,0.5)' }}>
      <div className="flex flex-col text-[#ECE6F7]" style={{ height: 'max(640px, calc(100dvh - 8.5rem))', background: C.frame }}>

        {/* ── Toolbar and transport ── */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-2 px-3 py-2 shrink-0" style={{ background: C.panel, borderBottom: `1px solid ${C.line}` }}>
          <div className="flex flex-col shrink-0 w-[104px]">
            <h1 className="text-[11px] font-semibold text-[#A99DBF] leading-none whitespace-nowrap">Jersey Club Studio</h1>
            <input value={name} onChange={e => setName(e.target.value.slice(0, 60))} aria-label="Project name"
              className="mt-1 bg-transparent text-sm font-bold text-white truncate rounded px-1 -mx-1 hover:bg-[#1B1428] focus:bg-[#07050C]" />
          </div>
          <div className="flex items-center gap-1.5 relative">
            <button onClick={() => setConfirmNew(v => !v)} aria-expanded={confirmNew} aria-label="New project" className={`${toolBtn} h-8`} style={toolStyle} title="Start a new project on this device"><FilePlus2 className="w-3.5 h-3.5" aria-hidden="true" /><span className="hidden 2xl:inline">New</span></button>
            {newDialog}
            <button onClick={saveProject} disabled={!!busy} aria-label="Save project" className={`${toolBtn} h-8`} style={linkedFile?.ok ? { ...toolStyle, borderColor: C.lcd } : toolStyle} title={saveTitle}><SaveIcon className="w-3.5 h-3.5" aria-hidden="true" /><span className="hidden 2xl:inline">Save</span></button>
            <button onClick={openProject} disabled={!!busy} aria-label="Open project" className={`${toolBtn} h-8`} style={toolStyle} title={`Open a ${PROJECT_EXT} project file`}><FolderOpen className="w-3.5 h-3.5" aria-hidden="true" /><span className="hidden 2xl:inline">Open</span></button>
            {undoRedo}
          </div>
          <div className="flex items-center gap-1" role="group" aria-label="Edit tools">
            {toolButton('draw', 'Draw', 'D', Pencil)}{toolButton('select', 'Select and move', 'V', MousePointer2)}{toolButton('erase', 'Erase', 'E', Eraser)}
            {clipTools}
          </div>
          <div className="flex items-center gap-1.5">{backBtn}{playBtn}{recBtn}{loopToggle}{clickToggle}</div>
          <div className="flex items-stretch gap-1.5">{lcd}{tempoBox}{keySelect}</div>
          <div className="ml-auto flex items-center gap-2">
            <Meter id="master" register={register} className="hidden 2xl:block w-12 h-2.5" />
            <button onClick={exportWav} disabled={!!busy} className={`${toolBtn} h-8`} style={toolStyle} title={loopOn ? 'Render the loop region to WAV' : 'Render the whole song to WAV'}><FileAudio className="w-3.5 h-3.5" aria-hidden="true" /> WAV</button>
            <button onClick={exportStems} disabled={!!busy} aria-label="Export stems" className={`${toolBtn} h-8`} style={toolStyle} title={`Every track as its own WAV${loopOn ? ' (loop region)' : ''}, lined up for any DAW`}><Layers className="w-3.5 h-3.5" aria-hidden="true" /><span className="hidden 2xl:inline">Stems</span></button>
            <button onClick={exportMidi} className={`${toolBtn} h-8`} style={toolStyle} title="The beat as MIDI with velocity and triplets"><Download className="w-3.5 h-3.5" aria-hidden="true" /> MIDI</button>
          </div>
        </div>

        {/* ── Track view ── */}
        <div className="flex-1 min-h-[160px]">{trackView}</div>

        {/* ── Dock: beat editor, chops, sounds, mixer, clip ── */}
        <div role="separator" aria-orientation="horizontal" aria-label="Resize the bottom panel" tabIndex={0} onPointerDown={dockDrag}
          onKeyDown={e => { if (e.key === 'ArrowUp') setDockH(h => clamp(h + 20, 150, 620)); if (e.key === 'ArrowDown') setDockH(h => clamp(h - 20, 150, 620)); }}
          className="h-2 shrink-0 cursor-ns-resize flex items-center justify-center touch-none" style={{ background: C.panel, borderTop: `1px solid ${C.line}` }}>
          <span aria-hidden="true" className="w-10 h-0.5 rounded-full" style={{ background: C.line }} />
        </div>
        <div className="shrink-0 flex flex-col" style={{ height: dockH }}>
          <div role="tablist" aria-label="Panels" className="flex items-center gap-1 px-2 h-9 shrink-0 overflow-x-auto" style={{ background: C.panel, borderBottom: `1px solid ${C.lineSoft}` }}>
            {tabs.map(([id, label, Icon]) => (
              <button key={id} role="tab" aria-selected={dockTab === id} onClick={() => setDockTab(id)}
                className="h-7 px-3 rounded-md text-xs font-semibold flex items-center gap-1.5 max-w-[260px] shrink-0"
                style={{ background: dockTab === id ? C.raisedHover : 'transparent', color: dockTab === id ? C.text : C.dim, border: `1px solid ${dockTab === id ? C.line : 'transparent'}` }}>
                <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" style={{ color: dockTab === id ? (id === 'chops' ? C.hot : C.lcd) : undefined }} />
                <span className="truncate">{label}{id === 'clip' && selTrack ? `: ${selTrack.name}` : ''}</span>
                {id === 'chops' && chopKit && <span className="text-[10px] font-mono text-[#8F82A8]">{chopKit.marks.length}</span>}
              </button>
            ))}
          </div>
          <div role="tabpanel" className="flex-1 min-h-0 overflow-auto" style={{ background: C.frame }} data-beat-grid={dockTab === 'beat' ? '' : undefined}>
            {panelBody(dockTab)}
          </div>
        </div>

        {/* ── Status bar ── */}
        <div className="px-3 h-8 shrink-0 flex items-center gap-3 text-[11px] text-[#A99DBF]" style={{ background: C.well, borderTop: `1px solid ${C.line}` }}>
          <span role="status" className="flex-1 min-w-0 truncate">{status}</span>
          {lengthZoom}
        </div>
      </div>
    </div>
  );

  return (
    <div ref={wrapRef} className="w-full max-w-[1600px] mx-auto pb-10 flex flex-col gap-5">
      <input ref={openInput} type="file" accept={`${PROJECT_EXT},application/zip,application/octet-stream`} className="sr-only" tabIndex={-1} aria-hidden="true" data-project-open=""
        onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) loadProjectFile(f, null); }} />
      {compact ? compactFrame : fullFrame}

      <section className="px-1 grid gap-5 md:grid-cols-3 text-sm text-[#C9BFDB] leading-relaxed">
        <div>
          <h2 className="text-base font-black text-white mb-1">Chop it, flip it, paint it</h2>
          <p className="mb-2">Drop an acapella on the Chops tab: it's sliced where each word starts, laid onto 16 pads with a Jersey stutter pattern, and ready to play from your keyboard.</p>
          <p>Pick the Draw tool and drag across a track to paint its loop over as many bars as you want. Loops follow your tempo at their own pitch, and with a project key set they follow the key too. ACIDized WAVs come in with their exact tempo and key.</p>
        </div>
        <div>
          <h2 className="text-base font-black text-white mb-1">Real triplet kicks, real velocity</h2>
          <p>The beat editor splits any beat into three triplets, the bounce a plain 16-step grid can’t play, and every hit has its own velocity. Export the beat as MIDI, the song as WAV, or any clip as an ACIDized WAV for your other DAW.</p>
        </div>
        <div>
          <h2 className="text-base font-black text-white mb-1">Your project stays on this device</h2>
          <p>The song saves in this browser as you work, your own audio and recorded takes included. Save project puts it all in one file you can open on any device. <Link to="/jersey-club-kick-pattern" className="font-semibold text-[#C77DFF] hover:text-white">How the Jersey club kick works</Link></p>
        </div>
      </section>

      <section className="grid gap-5 lg:grid-cols-3 items-start" aria-labelledby="studio-onair">
        <div className="px-1">
          <h2 id="studio-onair" className="text-xl font-black text-white">Finished a beat? Get it on the station.</h2>
          <p className="text-sm text-[#C9BFDB] leading-relaxed mt-2">Export the WAV, put it on SoundCloud, and send us the link. We listen to every track for rotation, and anything that plays credits you as the producer.</p>
        </div>
        <SubmitTrackCard />
      </section>
    </div>
  );
}
