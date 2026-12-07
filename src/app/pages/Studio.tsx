import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { Play, Square, SkipBack, Download, FileAudio, Undo2, Redo2, FilePlus2, Repeat, Pencil, MousePointer2, Eraser, ZoomIn, ZoomOut, Hand, Flag, Headphones, Mic, Layers, Scissors, Copy, Timer, Drum, Library, SlidersVertical, AudioWaveform, ListMusic, MoreHorizontal, Trash2, X, Save as SaveIcon, FolderOpen } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';
import { wavBlob, saveFile } from '../lib/audioFile';
import type { Grid } from '../lib/jerseyDrums';
import {
  LANES, LANE_LABEL, LANE_COLOR, PRESETS, DEFAULT_VEL, KEY_NAMES,
  clonePattern, emptyPattern, fromGrid, events, barHits, playHit, loadKit, detectBpm, toMidi, fromMidi, stretch,
  evAt, evsIn, split, duplicate, paint, readAcid, withAcid, LOOPS, MIDI_PATTERNS,
  SNAPS, snapTo, posLabel, tidyMarks, addMark, nextMark, markLabel, freeGroup, type Mark,
  patternBars, resizePattern, phase, fadesOf, fadeCurve, compMakeup, softClipCurve,
  type Lane, type Pattern, type LibLoop, type LibPattern, type Ev, type AcidInfo,
} from '../lib/studio';
import { putAudio, getAudio, deleteAudio, clearAudio, putMeta, getMeta, deleteMeta } from '../lib/audioStore';
import { tidyAuto, autoCurve, autoGain, autoBipolar, autoParam, type Auto, type AutoParam, type AutoPt } from '../lib/auto';
import { packProject, unpackProject, ProjectFileError, PROJECT_EXT } from '../lib/projectFile';
import { keyShiftFull, keyFromName, keyLabel, camelot, type MusicKey, type DetectedKey } from '../lib/key';
import { detectKeyOf } from '../lib/keyClient';
import { C, TRACK_COLORS, Knob, Meter, Toggle, clamp, filterHz, peaksOf, toolBtn, toolStyle, lcdStyle, COMP0, DUCK0, DELAY0, delayToneHz, tidyDelay, BAND_HZ, MIX_KEYS, usesBands, ducking, type AudioTrack, type BeatTrack, type Fx } from '../components/studio/ui';
import { eqOf, eqDefault, eqActive, eqStages, eqSlots, eqUsesMs, eqWiring, dynBands, dynShape, dynQ, dynDrive, dynFull, dynSmoothHz, DYN0, STAGES_PER_BAND, type Eq, type EqChan } from '../lib/eq';
import { TrackView, HEAD, COMPACT_HEAD, PPB_MIN, PPB_MAX, type Tool, type ClipRef } from '../components/studio/TrackView';
import { BeatEditor } from '../components/studio/BeatEditor';
import { SoundBrowser, Mixer, ClipPanel, type Strip, type FxTab } from '../components/studio/Panels';
import { ChopPanel } from '../components/studio/ChopPanel';
import { PianoRoll } from '../components/studio/PianoRoll';
import { startVoice, barNotes, tidyInst, instDefault, INSTS, BAR_TICKS, type Inst, type InstKind } from '../lib/inst';
import { SubmitTrackCard } from '../components/GrowthSection';
import { chopHits, sliceOf, onsets, evenMarks, defaultWindow, newPad, padEnv, starterChops, emptyChops, stepAt, PAD_KEYS, type ChopKit, type ChopStep, type ChopMode } from '../lib/chops';

// ── Saved project ────────────────────────────────────────────────────────────
type SavedTrack = Omit<AudioTrack, 'buffer' | 'peaks'>;
type Saved = {
  name: string; pattern: Pattern; bpm: number; swing: number; humanize: number; roll: boolean; bars: number;
  laneVol: Record<Lane, number>; lanePan: Record<Lane, number>; laneMute: Record<Lane, boolean>; laneSolo: Record<Lane, boolean>;
  beat: BeatTrack; libTracks: SavedTrack[]; chopKit: ChopKit | null; chopSteps: ChopStep[]; chops: BeatTrack; projectKey: number | null; projectMinor?: boolean | null; loopOn: boolean; region: Ev; cursor: number; ppb: number; master: number; masterEq?: Eq; dockH: number;
  /** The clip grid in bars, the markers, and the tracks that were dragged taller or shorter */
  snap?: number; marks?: Mark[]; rowH?: Record<string, number>;
  /** An EQ for each drum of the beat, before the Beat track's own */
  laneEq?: Partial<Record<Lane, Eq>>;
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
/** Audio this long counts as a song to remix, not a loop or a one-shot: importing one offers to match the project key to it */
const SONG_SECONDS = 20;
/** What an empty track holds until a take is recorded into it */
const silence = () => new AudioBuffer({ length: 2205, numberOfChannels: 1, sampleRate: 44100 });
// The site's player bar (a fixed bar at the bottom) and the padding the page keeps for it. They are
// found by the classes the site gives them, so the rest of the site needs no change for the Studio;
// tests/e2e/studio-view.mjs checks the bar really is gone.
const STUDIO_PAGE_CSS = String.raw`
html[data-studio]:not([data-studio-radio]) div.fixed.z-50.left-0.right-0.bottom-\[44px\] { display: none !important; }
html[data-studio]:not([data-studio-radio]) .pb-\[200px\] { padding-bottom: 44px !important; }
@media (min-width: 768px) { html[data-studio]:not([data-studio-radio]) .md\:pb-24 { padding-bottom: 0 !important; } }
@keyframes jcs-bar { 0%, 100% { transform: scaleY(0.3); } 50% { transform: scaleY(1); } }
.jcs-bar { transform-origin: bottom; animation: jcs-bar 0.9s ease-in-out infinite; }
@media (prefers-reduced-motion: reduce) { .jcs-bar { animation: none; transform: scaleY(0.6); } }
`;
/** One channel or two: an instrument is one, unless it plays one of your sounds and that sound is stereo */
const trackMono = (t: AudioTrack | undefined, all: AudioTrack[]) => (t?.inst ? (t.inst.kind === 'sampler' ? all.find(x => x.id === t.inst!.srcId)?.buffer.numberOfChannels !== 2 : true) : t?.buffer.numberOfChannels === 1);
/** An instrument clip with fades has its own volume for the whole clip, kept here per audio graph */
const instFades = new WeakMap<object, Map<string, GainNode>>();
type KeyAsk = { id: string; name: string; root: number; minor: boolean | null; conf?: number; from: 'file' | 'detected'; edited?: boolean };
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
/** The band compressors: 4 to 1 with a hard knee, so the gain they add by themselves can be undone exactly */
const COMP_RATIO = 4, LIMIT_DB = -3, LIMIT_RATIO = 20;
const COMP_ATTACK = [0.02, 0.008, 0.003], COMP_RELEASE = [0.2, 0.14, 0.09];
/** Offline renders start this late, so tracks that play early to make up for a compressor's delay still fit */
const LEAD = 0.05;
let clipCurve: Float32Array | null = null, dynLevelCurve: Float32Array | null = null;
const RECT = new Float32Array([1, 0, 1]), ABOVE_ZERO = new Float32Array([0, 0, 1]); // WaveShaper curves: |x|, and max(0, x)
/** A browser's compressor delays its sound a little (about 6 ms). Measured once, so a compressed track can start that much early. */
let compLatency = 0.006, latencyAsked = false;
function measureCompLatency() {
  if (latencyAsked) return; latencyAsked = true;
  try {
    const ctx = new OfflineAudioContext(1, 2048, 44100), b = new AudioBuffer({ length: 8, numberOfChannels: 1, sampleRate: 44100 });
    b.getChannelData(0)[0] = 1;
    const s = ctx.createBufferSource(), c = ctx.createDynamicsCompressor();
    s.buffer = b; c.threshold.value = 0; c.ratio.value = 1; c.knee.value = 0;
    s.connect(c).connect(ctx.destination); s.start(0);
    ctx.startRendering().then(out => {
      const d = out.getChannelData(0); let at = 0, pk = 0;
      for (let i = 0; i < d.length; i++) if (Math.abs(d[i]) > pk) { pk = Math.abs(d[i]); at = i; }
      if (pk > 1e-4 && at < 1500) compLatency = at / 44100;
    }).catch(() => { });
  } catch { /* keep the usual value */ }
}
const trimStart = (buf: AudioBuffer, sec: number) => {
  const o = Math.min(buf.length - 1, Math.round(sec * buf.sampleRate)), out = new AudioBuffer({ length: buf.length - o, numberOfChannels: buf.numberOfChannels, sampleRate: buf.sampleRate });
  for (let c = 0; c < buf.numberOfChannels; c++) out.copyToChannel(buf.getChannelData(c).subarray(o), c);
  return out;
};
/** Captures the microphone sample by sample, with the audio clock frame of each block */
const REC_WORKLET = `class R extends AudioWorkletProcessor{process(i){const c=i[0];if(c&&c[0])this.port.postMessage({f:currentFrame,d:c[0].slice(0)});return true}}registerProcessor('jcr-rec',R)`;

/** /studio: a browser DAW for Jersey club. Tracks and painted clips, loops that follow the tempo
 *  and key, a velocity beat editor with triplets, a mixer, and WAV / MIDI / ACIDized export. */
export function Studio() {
  const { isPlaying: stationPlaying, togglePlay } = usePlayer();
  // The radio steps aside while the Studio is open: it is paused and its player bar is put away.
  // If it was playing when you came in, it carries on when you leave.
  const station = useRef({ playing: stationPlaying, toggle: togglePlay, paused: false, asked: false }); station.current.playing = stationPlaying; station.current.toggle = togglePlay;
  // The radio tab on the right edge brings the player back on purpose: then it is left alone
  const [radio, setRadio] = useState(false), radioRef = useRef(false);
  useEffect(() => {
    const s = station.current;
    if (radioRef.current) return;
    if (!stationPlaying) { s.asked = false; return; }
    if (s.asked) return; // already asked it to pause: asking twice would start it again
    s.asked = true; s.paused = true; togglePlay();
  }, [stationPlaying]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    document.documentElement.dataset.studio = '';
    return () => {
      delete document.documentElement.dataset.studio; delete document.documentElement.dataset.studioRadio;
      const s = station.current;
      if (s.paused && !s.playing) { s.paused = false; window.setTimeout(() => s.toggle(), 0); }
    };
  }, []);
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
  const [laneEq, setLaneEq] = useState<Partial<Record<Lane, Eq>>>(() => Object.fromEntries(LANES.filter(l => saved.laneEq?.[l]).map(l => [l, eqOf(saved.laneEq![l])])));
  /** The drum whose EQ the Mixer shows for the Beat track (null: the whole beat's) */
  const [fxDrum, setFxDrum] = useState<Lane | null>(null);
  /** Which automation lane is open under each track */
  const [autoShown, setAutoShown] = useState<Record<string, AutoParam>>({});
  const [beat, setBeat] = useState<BeatTrack>(saved.beat ? { ...saved.beat, auto: tidyAuto(saved.beat.auto), delay: tidyDelay(saved.beat.delay) } : { vol: 0.9, pan: 0, mute: false, solo: false, events: [{ start: 0, len: saved.bars ?? FRESH.bars }] });
  const [tracks, setTracks] = useState<AudioTrack[]>([]);
  const [projectKey, setProjectKey] = useState<number | null>(saved.projectKey ?? null);
  // Major or minor; null on projects saved before keys had a mode (then roots alone are matched)
  const [projectMinor, setProjectMinor] = useState<boolean | null>(saved.projectMinor ?? null);
  const pkey = pkOf({ projectKey, projectMinor });
  const [loopOn, setLoopOn] = useState(saved.loopOn ?? false);
  const [region, setRegion] = useState<Ev>(saved.region ?? { start: 0, len: 4 });
  const [cursor, setCursor] = useState(saved.cursor ?? 0);
  const [ppb, setPpb] = useState(() => clamp(Number(saved.ppb) || 72, PPB_MIN, PPB_MAX));
  const [snap, setSnap] = useState(() => (SNAPS.some(([v]) => v === saved.snap) ? saved.snap! : 1));
  const [marks, setMarks] = useState<Mark[]>(() => tidyMarks(saved.marks));
  const [rowHts, setRowHts] = useState<Record<string, number>>(() => Object.fromEntries(Object.entries(saved.rowH && typeof saved.rowH === 'object' ? saved.rowH : {}).filter(([, v]) => Number.isFinite(v))));
  const [master, setMaster] = useState(saved.master ?? 1);
  const [masterEq, setMasterEq] = useState<Eq>(() => eqOf(saved.masterEq));
  // The Mixer's effects view: which effect, and whether it shows the master. Kept here so it is still there when you come back to the Mixer.
  const [fxTab, setFxTab] = useState<FxTab>('eq');
  const [fxMaster, setFxMaster] = useState(false);
  const [dockH, setDockH] = useState(saved.dockH ?? 300);
  const [dockTab, setDockTab] = useState<DockTab>('beat');
  const [tool, setTool] = useState<Tool>('draw');
  const [selectedId, setSelectedId] = useState<string | null>('beat');
  useEffect(() => setFxMaster(false), [selectedId]); // highlighting a track shows that track's effects again
  const [selectedLane, setSelectedLane] = useState<Lane>('kick');
  const [samples, setSamples] = useState<Partial<Record<Lane, Sample>>>({});
  const [playing, setPlaying] = useState(false);
  const [step, setStep] = useState(-1);
  const [busy, setBusy] = useState('');
  const [hint, setHint] = useState('');
  const [confirmNew, setConfirmNew] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [stretchTick, setStretchTick] = useState(0);
  // Selected clips. The last one picked is "the clip": the one Split, Duplicate and the Clip tab work on.
  const [sel, setSel] = useState<ClipRef[]>([]);
  const [multi, setMulti] = useState(false);
  const clip = sel[sel.length - 1] ?? null;
  const setClip = (c: ClipRef | null) => setSel(c ? [c] : []);
  const [metronome, setMetronome] = useState(false);
  const [recording, setRecording] = useState<{ id: string; start: number } | null>(null);
  /** Songs just imported whose key differs from the project's: each is offered as the project key, one at a time */
  const [keyAsk, setKeyAsk] = useState<KeyAsk[]>([]);
  /** A track to scroll into view once it is on the page */
  const [reveal, setReveal] = useState<{ id: string; bar?: number } | null>(null);
  const [chopKit, setChopKit] = useState<ChopKit | null>(saved.chopKit ?? null);
  const [chopSteps, setChopSteps] = useState<ChopStep[]>(saved.chopSteps ?? emptyChops());
  const [chops, setChops] = useState<BeatTrack>(saved.chops ? { ...saved.chops, auto: tidyAuto(saved.chops.auto), delay: tidyDelay(saved.chops.delay) } : { vol: 0.9, pan: 0, mute: false, solo: false, events: [] });
  const [chopSel, setChopSel] = useState(0);
  /** The EQ band being listened to on its own, and on which track ('master' for the master EQ) */
  const [eqListen, setEqListenState] = useState<{ id: string; band: number } | null>(null);
  const eqListenRef = useRef(eqListen); eqListenRef.current = eqListen;
  const [padRec, setPadRec] = useState(false);
  /** The grid pads are recorded onto, in 16th steps */
  const [padSnap, setPadSnap] = useState(1);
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
    const libTracks: SavedTrack[] = tracks.filter(t => t.src || t.stored || t.blank || t.inst).map(({ buffer: _b, peaks: _p, ...rest }) => rest);
    return { name, pattern, bpm, swing, humanize, roll, bars, laneVol, lanePan, laneMute, laneSolo, beat, libTracks, chopKit, chopSteps, chops, projectKey, projectMinor, loopOn, region, cursor, ppb, master, masterEq, dockH, snap, marks, rowH: rowHts, laneEq };
  };
  const opening = useRef(false), firstSave = useRef(true);
  /** Ask the browser not to clear this site's storage under pressure. Once, at the first real save; a refusal changes nothing. */
  const persisted = useRef(false);
  const persistStorage = () => { if (persisted.current) return; persisted.current = true; navigator.storage?.persist?.().catch(() => false); };
  useEffect(() => {
    if (opening.current) return; // a project file is being opened: don't write the old song over it
    try { localStorage.setItem(STORE, JSON.stringify(savedNow())); } catch { }
    if (firstSave.current) firstSave.current = false; else persistStorage();
  }, [name, pattern, bpm, swing, humanize, roll, bars, laneVol, lanePan, laneMute, laneSolo, beat, tracks, chopKit, chopSteps, chops, projectKey, projectMinor, loopOn, region, cursor, ppb, master, masterEq, dockH, snap, marks, rowHts, laneEq]);

  // Everything the audio engine reads while playing
  const live = useRef({ pattern, bpm, swing, humanize, roll, bars, samples, tracks, beat, loopOn, region, projectKey, projectMinor, laneVol, lanePan, laneMute, laneSolo, laneEq, master, masterEq, ppb, metronome, chopKit, chopSteps, chops, marks });
  live.current = { pattern, bpm, swing, humanize, roll, bars, samples, tracks, beat, loopOn, region, projectKey, projectMinor, laneVol, lanePan, laneMute, laneSolo, laneEq, master, masterEq, ppb, metronome, chopKit, chopSteps, chops, marks };

  // ── Undo / redo: the pattern, every track's clips, and the mix (faders, pans, mutes, effects) ──
  type Mix = Pick<BeatTrack, typeof MIX_KEYS[number]>;
  type Snap = { pattern: Pattern; beat: Ev[]; tracks: Record<string, Ev[]>; chops: Ev[]; chopSteps: ChopStep[]; inst: Record<string, Inst>; marks: Mark[]; auto: Record<string, Auto | undefined>;
    mix: { beat: Mix; chops: Mix; tracks: Record<string, Mix>; master: number; masterEq: Eq; laneVol: Record<Lane, number>; lanePan: Record<Lane, number>; laneMute: Record<Lane, boolean>; laneSolo: Record<Lane, boolean>; laneEq: Partial<Record<Lane, Eq>> } };
  const mixOf = (x: Mix): Mix => Object.fromEntries(MIX_KEYS.map(k => [k, x[k]])) as Mix;
  const shot = (): Snap => {
    const v = live.current;
    return { pattern: clonePattern(v.pattern), beat: v.beat.events.map(e => ({ ...e })), chops: v.chops.events.map(e => ({ ...e })), chopSteps: [...v.chopSteps], tracks: Object.fromEntries(v.tracks.map(t => [t.id, t.events.map(e => ({ ...e }))])),
      inst: Object.fromEntries(v.tracks.filter(t => t.inst).map(t => [t.id, t.inst!])), // notes are never changed in place, so the instrument as it stands is the snapshot
      marks: v.marks, auto: { beat: v.beat.auto, chops: v.chops.auto, ...Object.fromEntries(v.tracks.map(t => [t.id, t.auto])) }, // points are never changed in place
      mix: { beat: mixOf(v.beat), chops: mixOf(v.chops), tracks: Object.fromEntries(v.tracks.map(t => [t.id, mixOf(t)])), master: v.master, masterEq: v.masterEq, laneVol: v.laneVol, lanePan: v.lanePan, laneMute: v.laneMute, laneSolo: v.laneSolo, laneEq: v.laneEq } };
  };
  const restore = (s: Snap) => {
    const m = s.mix;
    setPattern(s.pattern); setBeat(b => ({ ...b, ...m.beat, events: s.beat, auto: s.auto.beat })); setChops(c => ({ ...c, ...m.chops, events: s.chops, auto: s.auto.chops })); setChopSteps(s.chopSteps);
    setTracks(ts => ts.map(t => (s.tracks[t.id] ? { ...t, ...m.tracks[t.id], events: s.tracks[t.id], auto: s.auto[t.id], ...(t.inst && s.inst[t.id] ? { inst: s.inst[t.id] } : {}) } : t)));
    setMaster(m.master); setMasterEq(m.masterEq); setLaneVol(m.laneVol); setLanePan(m.lanePan); setLaneMute(m.laneMute); setLaneSolo(m.laneSolo); setLaneEq(m.laneEq);
    setMarks(s.marks);
  };
  const past = useRef<Snap[]>([]), future = useRef<Snap[]>([]);
  const [, bump] = useState(0);
  /** What the last mixer change was and when: one long drag of a knob is one step back, not hundreds */
  const lastTouch = useRef({ key: '', t: 0 });
  const checkpoint = () => { lastTouch.current.key = ''; past.current.push(shot()); if (past.current.length > 100) past.current.shift(); future.current = []; bump(n => n + 1); };
  /** Call before a mixer change. Changes to the same control within a second of each other share one Undo step. */
  const touch = (key: string) => {
    const now = performance.now(), l = lastTouch.current;
    if (key !== l.key || now - l.t > 1000) checkpoint();
    lastTouch.current = { key, t: now };
  };
  const undo = () => { const s = past.current.pop(); if (!s) return; lastTouch.current.key = ''; future.current.push(shot()); restore(s); bump(n => n + 1); };
  const redo = () => { const s = future.current.pop(); if (!s) return; lastTouch.current.key = ''; past.current.push(shot()); restore(s); bump(n => n + 1); };

  // ── Audio ──────────────────────────────────────────────────────────────────
  const ctxRef = useRef<AudioContext | null>(null);
  const getCtx = useCallback(() => {
    if (!ctxRef.current) ctxRef.current = new AudioContext({ latencyHint: 'interactive' });
    if (ctxRef.current.state === 'suspended') ctxRef.current.resume().catch(() => { });
    return ctxRef.current;
  }, []);

  useEffect(measureCompLatency, []);
  // The site kit, if there is one; lanes without a file keep the built-in sound
  useEffect(() => {
    let alive = true;
    loadKit(new OfflineAudioContext(1, 1, 44100)).then(kit => {
      if (alive) setSamples(s => ({ ...Object.fromEntries(Object.entries(kit).map(([l, b]) => [l, { buffer: b!, name: `${l}.wav`, from: 'kit' as const }])), ...s }));
    });
    return () => { alive = false; };
  }, []);

  /** Mixer graph: drum lanes → Beat track, each track (EQ, three-band compressor and sidechain, fader,
   *  filter, pan, reverb send), all into the master: master fader, glue, limiter, soft clipper.
   *  `raw` leaves the master processing off, for stems. */
  function buildGraph(ctx: BaseAudioContext, ids: string[], raw = false, v: Pick<typeof live.current, 'beat' | 'chops' | 'tracks' | 'masterEq' | 'chopKit' | 'laneEq'> = live.current) {
    const an = () => { const a = ctx.createAnalyser(); a.fftSize = 512; return a; };
    /** An EQ: six bands of two filters each, always in line. A band that is off passes audio
     *  untouched, so switching bands on and off never rewires anything. Two things do change the
     *  wiring: a band set to the middle or the sides (the sound is split into the two, each gets
     *  its own six bands, and they are put back together), and a dynamic band (see lib/eq).
     *  A mono sound is all middle, so it is never split: a band on its sides does nothing. */
    const eqBlock = (eq: Eq, mono = false) => {
      const slots = eqSlots(eq); // six bands, or twelve once more have been added
      const chain = (from: AudioNode) => {
        const fs = Array.from({ length: slots * STAGES_PER_BAND }, () => { const f = ctx.createBiquadFilter(); f.type = 'peaking'; f.gain.value = 0; return f; });
        fs.reduce<AudioNode>((a, f) => a.connect(f), from); return fs;
      };
      const gain = (x: number) => { const g = ctx.createGain(); g.gain.value = x; return g; };
      // The spectrum drawn behind the EQ curve is read at the end, so it shows what the EQ did
      const input = ctx.createGain(), post = ctx.createGain(), spec = ctx.createAnalyser();
      spec.fftSize = 2048; spec.smoothingTimeConstant = 0.82; post.connect(spec);
      const chains: { fs: BiquadFilterNode[]; only?: 'mid' | 'side' }[] = [];
      // Where a dynamic band listens, and where it adds itself back in
      const taps = {} as Record<EqChan, { from: AudioNode; into: AudioNode }>;
      if (eqUsesMs(eq) && !mono) {
        input.channelCount = 2; input.channelCountMode = 'explicit'; // a mono track becomes two equal channels: all middle, no sides
        const split = ctx.createChannelSplitter(2), join = ctx.createChannelMerger(2), mid = gain(0.5), side = gain(0.5), flipIn = gain(-1), flipOut = gain(-1), midOut = gain(1), sideOut = gain(1);
        input.connect(split); split.connect(mid, 0); split.connect(mid, 1); split.connect(side, 0); split.connect(flipIn, 1); flipIn.connect(side); // middle: (L + R) / 2, sides: (L - R) / 2
        const m = chain(mid), s = chain(side);
        m[m.length - 1].connect(midOut); s[s.length - 1].connect(sideOut);
        midOut.connect(join, 0, 0); sideOut.connect(join, 0, 0); midOut.connect(join, 0, 1); sideOut.connect(flipOut).connect(join, 0, 1); // L: middle + sides, R: middle - sides
        join.connect(post);
        chains.push({ fs: m, only: 'mid' }, { fs: s, only: 'side' });
        taps.st = { from: join, into: post }; taps.mid = { from: m[m.length - 1], into: midOut }; taps.side = { from: s[s.length - 1], into: sideOut };
      } else {
        const fs = chain(input); fs[fs.length - 1].connect(post);
        chains.push({ fs, only: mono ? 'mid' : undefined }); taps.st = taps.mid = taps.side = { from: fs[fs.length - 1], into: post };
      }
      // Dynamic bands: a band-pass copy of the sound, its level followed, and that much of the copy added back or taken away
      const dyns = dynBands(eq).filter(i => !(mono && eq.bands[i].ch === 'side')).map(i => {
        const { from, into } = taps[eq.bands[i].ch ?? 'st'];
        const bp = ctx.createBiquadFilter(), rect = ctx.createWaveShaper(), smooth = ctx.createBiquadFilter(), drive = ctx.createGain(), shape = ctx.createWaveShaper(), depth = ctx.createGain(), vca = ctx.createGain();
        bp.type = 'bandpass'; rect.curve = RECT; smooth.type = 'lowpass'; smooth.Q.value = -3.0103; shape.curve = (dynLevelCurve ??= dynShape()); vca.gain.value = 0; depth.gain.value = 0;
        from.connect(bp); bp.connect(rect).connect(smooth).connect(drive).connect(shape).connect(depth).connect(vca.gain);
        bp.connect(vca).connect(into);
        return { i, bp, smooth, drive, depth };
      });
      /** `listen`: a band to hear on its own (everything else in this EQ steps aside) */
      const apply = (e: Eq, listen: number | null = null) => {
        for (const c of chains) eqStages(e, c.only, { slots, listen }).forEach((st, i) => { const f = c.fs[i]; if (f.type !== st.type) f.type = st.type; f.frequency.value = st.hz; f.gain.value = st.gain; f.Q.value = st.q; });
        for (const d of dyns) {
          const b = e.bands[d.i], dy = b.dyn ?? DYN0;
          d.bp.frequency.value = b.hz; d.bp.Q.value = dynQ(b); d.smooth.frequency.value = dynSmoothHz(b.hz); d.drive.gain.value = dynDrive(dy);
          d.depth.gain.value = e.on && b.on && dy.on && listen == null ? dynFull(dy) : 0;
        }
      };
      return { input, out: spec as AudioNode, spec, apply };
    };
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = LIMIT_DB; limiter.knee.value = 0; limiter.ratio.value = LIMIT_RATIO; limiter.attack.value = 0.001; limiter.release.value = 0.09;
    const glue = ctx.createDynamicsCompressor();
    glue.threshold.value = -14; glue.knee.value = 8; glue.ratio.value = 2.5; glue.attack.value = 0.01; glue.release.value = 0.15;
    // pre is the master fader: before the limiter, so turning it up can't push the output past full scale
    const bus = ctx.createGain(), pre = ctx.createGain(), out = ctx.createGain(), masterMeter = an();
    bus.gain.value = 0.85;
    // The master EQ works on the whole mix, before the master fader. Stems leave it off, like the rest of the master.
    const masterEq = raw ? null : eqBlock(eqOf(v.masterEq));
    if (raw) bus.connect(pre).connect(out);
    else {
      // The limiter holds the level; its own added gain is taken back off. What still gets through
      // in its first millisecond is rounded off by the soft clipper, so the output never hard-clips.
      const trim = ctx.createGain(), into = ctx.createGain(), clipper = ctx.createWaveShaper();
      trim.gain.value = 1.12 / compMakeup(LIMIT_DB, LIMIT_RATIO); into.gain.value = 1 / 4; // held just under -1 dB of full scale
      clipper.curve = (clipCurve ??= softClipCurve(4)); clipper.oversample = '4x';
      bus.connect(masterEq!.input); masterEq!.out.connect(pre).connect(glue).connect(limiter).connect(trim).connect(into).connect(clipper).connect(out);
    }
    out.connect(masterMeter).connect(ctx.destination);
    const verbIn = ctx.createGain(), conv = ctx.createConvolver();
    conv.buffer = impulse(ctx.sampleRate); verbIn.connect(conv).connect(bus);
    /** Two filters in a row at the same corner (Linkwitz-Riley): split bands add back up flat */
    const cross = (type: 'lowpass' | 'highpass', hz: number) => {
      const a = ctx.createBiquadFilter(), b = ctx.createBiquadFilter();
      for (const f of [a, b]) { f.type = type; f.frequency.value = hz; f.Q.value = -3.0103; } // Q is in dB here: Butterworth
      a.connect(b); return { in: a, out: b };
    };
    const strip = (fx: Fx = {}, mono = false) => {
      const input = ctx.createGain(), g = ctx.createGain(), lp = ctx.createBiquadFilter(), hp = ctx.createBiquadFilter(), p = ctx.createStereoPanner(), m = an(), send = ctx.createGain();
      lp.type = 'lowpass'; hp.type = 'highpass'; lp.Q.value = 0.9; hp.Q.value = 0.9; send.gain.value = 0;
      // Automation has its own gain, filters and panner after the manual ones, so a drawn line adds
      // to the knobs instead of fighting them. They sit at neutral until a bar with a line is scheduled.
      const ag = ctx.createGain(), ap = ctx.createStereoPanner(), alp = ctx.createBiquadFilter(), ahp = ctx.createBiquadFilter();
      // at rest the two sit at the very edges, where a biquad passes the sound through unchanged
      alp.type = 'lowpass'; ahp.type = 'highpass'; alp.Q.value = 0.9; ahp.Q.value = 0.9; alp.frequency.value = ctx.sampleRate / 2; ahp.frequency.value = 0;
      const eq = eqBlock(eqOf(fx.eq), mono), spec = eq.spec;
      input.connect(eq.input);
      let tail: AudioNode = eq.out;
      const comps: DynamicsCompressorNode[] = [], makeups: GainNode[] = [], ducks: GainNode[] = [];
      if (usesBands(fx)) {
        // Low, mid and high, each with its own compressor (when on) and its own ducking gain
        const low = cross('lowpass', BAND_HZ[0]), rest = cross('highpass', BAND_HZ[0]), mid = cross('lowpass', BAND_HZ[1]), high = cross('highpass', BAND_HZ[1]), sum = ctx.createGain();
        tail.connect(low.in); tail.connect(rest.in); rest.out.connect(mid.in); rest.out.connect(high.in);
        [low.out, mid.out, high.out].forEach((band, i) => {
          let n: AudioNode = band;
          if (fx.comp?.on) {
            const c = ctx.createDynamicsCompressor(), mk = ctx.createGain();
            c.knee.value = 0; c.ratio.value = COMP_RATIO; c.attack.value = COMP_ATTACK[i]; c.release.value = COMP_RELEASE[i];
            n.connect(c).connect(mk); n = mk; comps.push(c); makeups.push(mk);
          }
          const d = ctx.createGain(); n.connect(d).connect(sum); ducks.push(d);
        });
        tail = sum;
      }
      tail.connect(g).connect(ag).connect(lp).connect(hp).connect(alp).connect(ahp).connect(p).connect(ap).connect(m).connect(bus); ap.connect(send).connect(verbIn);
      // The delay: a send after the pan, fed back through a low-pass so each repeat is a little darker.
      // Ping-pong is two delays feeding each other, one panned left and one right.
      const delays: DelayNode[] = [], fbs: GainNode[] = [], tones: BiquadFilterNode[] = [];
      let dsend: GainNode | null = null;
      if (fx.delay?.on) {
        dsend = ctx.createGain(); dsend.gain.value = 0;
        const wet = ctx.createGain();
        const tap = () => { const d = ctx.createDelay(4), t = ctx.createBiquadFilter(), f = ctx.createGain(); t.type = 'lowpass'; t.Q.value = 0.5; d.connect(t).connect(f); delays.push(d); tones.push(t); fbs.push(f); return { d, f }; };
        ap.connect(dsend);
        if (fx.delay.pingpong) {
          const a = tap(), b = tap(), pl = ctx.createStereoPanner(), pr = ctx.createStereoPanner(); pl.pan.value = -0.85; pr.pan.value = 0.85;
          dsend.connect(a.d); a.f.connect(b.d); b.f.connect(a.d); a.d.connect(pl).connect(wet); b.d.connect(pr).connect(wet);
        } else { const a = tap(); dsend.connect(a.d); a.f.connect(a.d); a.d.connect(wet); }
        wet.connect(m);
      }
      // A compressed track is played early by the compressor's own delay, so it stays in time with the rest
      return { input, g, p, m, lp, hp, send, eq, spec, comps, makeups, ducks, ag, ap, alp, ahp, dsend, delays, fbs, tones, late: comps.length ? compLatency : 0, det: null as null | { fast: BiquadFilterNode; slow: BiquadFilterNode; depth: GainNode } };
    };
    const beatStrip = strip(v.beat);
    const pans = {} as Record<Lane, StereoPannerNode>, laneGain = {} as Record<Lane, GainNode>, laneEqs = {} as Record<Lane, ReturnType<typeof eqBlock>>;
    // lanes are where drum hits go in; each drum then has its own EQ, level and pan before the Beat track's strip
    const lanes = Object.fromEntries(LANES.map(l => {
      const i = ctx.createGain(), e = eqBlock(eqOf(v.laneEq?.[l]), true), g = ctx.createGain(), p = ctx.createStereoPanner();
      i.connect(e.input); e.out.connect(g).connect(p).connect(beatStrip.input); pans[l] = p; laneGain[l] = g; laneEqs[l] = e; return [l, i];
    })) as Record<Lane, GainNode>;
    const fxOf = (id: string): Fx => (id === 'chops' ? v.chops : v.tracks.find(t => t.id === id) ?? {});
    const monoOf = (id: string) => trackMono(v.tracks.find(t => t.id === (id === 'chops' ? v.chopKit?.srcId : id)), v.tracks);
    const strips = new Map([...ids, 'chops'].map(id => [id, strip(fxOf(id), monoOf(id))]));
    // Sidechain: follow how loud the source is (before its fader, so a muted kick still ducks), and
    // turn the chosen bands down by that much. Two followers, a quick one so the duck lands with the
    // hit and a slow one that sets how long it takes to come back.
    const wire = (s: ReturnType<typeof strip>, fx: Fx) => {
      if (!ducking(fx) || !s.ducks.length) return;
      const from = fx.duck!.src, node = from === 'kick' ? lanes.kick : from === 'beat' ? beatStrip.input : strips.get(from!)?.input;
      if (!node || node === s.input) return;
      const rect = ctx.createWaveShaper(), fast = ctx.createBiquadFilter(), slow = ctx.createBiquadFilter(), fastUp = ctx.createGain(), slowUp = ctx.createGain(), top = ctx.createWaveShaper(), depth = ctx.createGain();
      rect.curve = RECT; top.curve = ABOVE_ZERO;
      for (const f of [fast, slow]) { f.type = 'lowpass'; f.Q.value = -3.0103; }
      fast.frequency.value = 40; fastUp.gain.value = 5; slowUp.gain.value = 5;
      node.connect(rect); rect.connect(fast).connect(fastUp).connect(top); rect.connect(slow).connect(slowUp).connect(top);
      top.connect(depth);
      fx.duck!.bands.forEach((on, i) => { if (on && s.ducks[i]) depth.connect(s.ducks[i].gain); });
      s.det = { fast, slow, depth };
    };
    wire(beatStrip, v.beat); strips.forEach((s, id) => wire(s, fxOf(id)));
    const chop = { last: null as null | { src: AudioBufferSourceNode; gain: GainNode; t: number } };
    return { bus, pre, out, masterMeter, masterEq, beatStrip, lanes, laneGain, laneEqs, pans, strips, chop };
  }
  type Graph = ReturnType<typeof buildGraph>;
  const dbGain = (db: number) => 10 ** (db / 20);

  /** `hear`: the EQ band being listened to on its own. Exports pass null, so a file never has it in. */
  const applyLevels = (g: Graph, v = live.current, auditionLanes = false, hear = eqListenRef.current) => {
    const heard = (id: string) => (hear?.id === id ? hear.band : null);
    const anyLane = LANES.some(l => v.laneSolo[l]);
    for (const l of LANES) {
      g.laneGain[l].gain.value = !auditionLanes && (v.laneMute[l] || (anyLane && !v.laneSolo[l])) ? 0 : v.laneVol[l];
      g.pans[l].pan.value = v.lanePan[l];
      g.laneEqs[l].apply(eqOf(v.laneEq[l]), heard(`lane:${l}`));
    }
    const anyTrack = v.beat.solo || v.chops.solo || v.tracks.some(t => t.solo);
    const set = (s: Graph['beatStrip'], x: { vol: number; pan: number; mute: boolean; solo: boolean } & Fx, id: string) => {
      s.g.gain.value = !auditionLanes && (x.mute || (anyTrack && !x.solo)) ? 0 : x.vol; s.p.pan.value = x.pan;
      const f = filterHz(x.filter); s.lp.frequency.value = f.lp; s.hp.frequency.value = f.hp; s.send.gain.value = (x.verb ?? 0) * 0.7;
      if (s.dsend) {
        const d = x.delay ?? DELAY0;
        s.dsend.gain.value = d.mix; s.delays.forEach(n => { n.delayTime.value = Math.min(4, (d.time * 60) / v.bpm); });
        s.fbs.forEach(n => { n.gain.value = clamp(d.fb, 0, 0.9); }); s.tones.forEach(n => { n.frequency.value = delayToneHz(d.tone); });
      }
      s.eq.apply(eqOf(x.eq), heard(id));
      const comp = x.comp ?? COMP0;
      s.comps.forEach((c, i) => { c.threshold.value = comp.thr[i]; s.makeups[i].gain.value = dbGain(comp.gain[i]) / compMakeup(comp.thr[i], COMP_RATIO); });
      if (s.det) { const d = x.duck ?? DUCK0; s.det.depth.gain.value = -clamp(d.amt, 0, 1); s.det.slow.frequency.value = 14 * 0.12 ** clamp(d.rel, 0, 1); }
    };
    set(g.beatStrip, auditionLanes ? { ...v.beat, mute: false } : v.beat, 'beat');
    for (const t of v.tracks) { const s = g.strips.get(t.id); if (s) set(s, t, t.id); }
    set(g.strips.get('chops')!, auditionLanes ? { ...v.chops, mute: false } : v.chops, 'chops');
    g.pre.gain.value = v.master; g.masterEq?.apply(eqOf(v.masterEq), heard('master'));
  };

  // ── Tempo and key changes that keep the sound: each clip is re-timed once per setting ──
  // One re-timed copy per track and per clip transpose in use on it (most tracks have just one)
  const stretched = useRef(new Map<string, { key: string; buf: AudioBuffer }>());
  const slot = (id: string, cs: number) => `${id}|${cs}`;
  /** Semitones a clip plays at: the track's transpose, the clip's own, and the move to the project key */
  const effSemis = (t: AudioTrack, key: MusicKey | null, cs = 0) => (t.mode === 'speed' ? 0 : t.semis + cs + (t.followKey && key && t.root != null ? keyShiftFull({ root: t.root, minor: t.minor ?? null }, key) : 0));
  const stretchKey = (t: AudioTrack, at: number, key: MusicKey | null, cs = 0) => `${at}|${t.bpm}|${t.lock}|${effSemis(t, key, cs)}`;
  const needsWork = (t: AudioTrack, at: number, key: MusicKey | null, cs = 0) => {
    if (t.mode === 'speed') return false;
    const T = t.lock && t.bpm > 0 ? at / t.bpm : 1;
    return Math.abs(T - 1) > 1e-4 || effSemis(t, key, cs) !== 0;
  };
  const clipSemis = (t: AudioTrack) => [...new Set(t.events.map(e => e.semis ?? 0))];
  const stretchBuffer = (buf: AudioBuffer, speed: number) => {
    const ch = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c));
    const out = stretch(ch, speed, buf.sampleRate);
    const res = new AudioBuffer({ length: out[0].length, numberOfChannels: out.length, sampleRate: buf.sampleRate });
    out.forEach((d, c) => res.copyToChannel(d, c));
    return res;
  };
  /** The buffer and playback rate for a clip at a tempo and key. While a stretch is still being
   *  made it plays sped up for a moment; `sync` makes it now (used for export). */
  const playable = (t: AudioTrack, at: number, key: MusicKey | null, sync = false, cs = 0): { buf: AudioBuffer; rate: number } => {
    const T = t.lock && t.bpm > 0 ? at / t.bpm : 1;
    if (t.mode === 'speed') return { buf: t.buffer, rate: T };
    if (!needsWork(t, at, key, cs)) return { buf: t.buffer, rate: 1 };
    const P = 2 ** (effSemis(t, key, cs) / 12), k = stretchKey(t, at, key, cs), c = stretched.current.get(slot(t.id, cs));
    if (c?.key === k) return { buf: c.buf, rate: P };
    if (sync) { const buf = stretchBuffer(t.buffer, T / P); stretched.current.set(slot(t.id, cs), { key: k, buf }); return { buf, rate: P }; }
    return { buf: t.buffer, rate: T };
  };
  useEffect(() => {
    // Copies nobody plays any more (a removed track, a transpose no clip uses) are let go
    const inUse = new Set(tracks.flatMap(t => clipSemis(t).map(cs => slot(t.id, cs))));
    for (const k of stretched.current.keys()) if (!inUse.has(k)) stretched.current.delete(k);
    const todo = tracks.flatMap(t => clipSemis(t).map(cs => ({ t, cs }))).filter(({ t, cs }) => needsWork(t, bpm, pkey, cs) && stretched.current.get(slot(t.id, cs))?.key !== stretchKey(t, bpm, pkey, cs));
    if (!todo.length) return;
    let cancelled = false, started = false;
    const timer = setTimeout(async () => {
      const names = [...new Set(todo.map(x => x.t.name))];
      started = true; setBusy(`Fitting ${names.length === 1 ? names[0] : `${names.length} tracks`} to ${bpm} BPM${pkey ? ` in ${keyLabel(pkey, false)}` : ''}…`);
      for (const { t, cs } of todo) {
        await new Promise(r => setTimeout(r, 0));
        if (cancelled) return;
        playable(t, bpm, pkey, true, cs);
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
    const len = (end - start) / rate, play = dur == null ? len : Math.min(len, dur * 0.94), strip = g.strips.get('chops')!;
    if (play <= 0.005) return;
    t = Math.max(0, t - strip.late);
    if (kit.mono && g.chop.last && g.chop.last.t <= t) {
      const last = g.chop.last;
      last.gain.gain.cancelScheduledValues(t); last.gain.gain.setTargetAtTime(0, t, 0.004);
      try { last.src.stop(t + 0.03); } catch { /* already stopped */ }
    }
    const src = ctx.createBufferSource(), gn = ctx.createGain();
    src.buffer = pad.rev ? revOf(buf) : buf; src.playbackRate.value = rate;
    // The pad's own attack and release (a few milliseconds each when they are at zero, so it never clicks)
    const env = padEnv(pad, len, play);
    gn.gain.setValueAtTime(0, t); gn.gain.linearRampToValueAtTime(env.top, t + env.up);
    gn.gain.setValueAtTime(env.top, t + env.down); gn.gain.linearRampToValueAtTime(0, t + env.end);
    src.connect(gn).connect(strip.input);
    src.start(t, pad.rev ? buf.duration - end : start); src.stop(t + env.end + 0.01);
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
      for (const h of barHits(v.pattern, phase(b, be, patternBars(v.pattern)), { swing: v.swing, humanize: v.humanize, roll: v.roll, seed: b + 1 })) {
        playHit(ctx, g.lanes[h.lane], h.lane, Math.max(0, Math.max(t, t + h.at * step + h.jitter) - g.beatStrip.late), h.vel, v.samples[h.lane]?.buffer);
      }
    }
    const ce = evAt(v.chops.events, b), kit = v.chopKit, cbuf = kit ? v.tracks.find(x => x.id === kit.srcId)?.buffer : undefined;
    if (ce && kit && cbuf) {
      const half = phase(b, ce, 2) as 0 | 1;
      for (const h of chopHits(v.chopSteps, half, v.swing)) if (h.pad < kit.marks.length) playChop(ctx, g, h.pad, t + h.at * step, h.len == null ? null : h.len * step, kit, cbuf, sources);
    }
    const passEnd = Math.min(v.bars, v.loopOn ? v.region.start + v.region.len : v.bars);
    // Automation: each drawn line over this bar, as a value curve on the strip's own automation nodes.
    // The curve stops half a millisecond short of the next bar's, so the two never touch.
    const automate = (s: Graph['beatStrip'] | undefined, a: Auto | undefined) => {
      if (!s || !a) return;
      const line = (pts: AutoPt[]) => autoCurve(pts, b, b + 1), len = barSec - 0.0005;
      try {
        if (a.vol?.length) s.ag.gain.setValueCurveAtTime(line(a.vol).map(autoGain), t, len);
        if (a.pan?.length) s.ap.pan.setValueCurveAtTime(line(a.pan).map(autoBipolar), t, len);
        // send lines set the send itself, in place of the knob
        if (a.verb?.length) s.send.gain.setValueCurveAtTime(line(a.verb).map(x => clamp(x, 0, 1) * 0.7), t, len);
        if (a.delay?.length && s.dsend) s.dsend.gain.setValueCurveAtTime(line(a.delay).map(x => clamp(x, 0, 1)), t, len);
        if (a.filter?.length) {
          // the middle of the lane is a true pass-through, not a filter parked at the end of its range
          const c = line(a.filter).map(autoBipolar), nyq = s.alp.context.sampleRate / 2;
          s.alp.frequency.setValueCurveAtTime(c.map(x => (x < -0.001 ? filterHz(x).lp : nyq)), t, len); s.ahp.frequency.setValueCurveAtTime(c.map(x => (x > 0.001 ? filterHz(x).hp : 0)), t, len);
        }
      } catch { /* a curve that lands on another is left out; the sound carries on */ }
    };
    automate(g.beatStrip, v.beat.auto); automate(g.strips.get('chops'), v.chops.auto);
    for (const tr of v.tracks) {
      const s = g.strips.get(tr.id);
      if (!s) continue;
      automate(s, tr.auto);
      // Audio and instrument clips can start and stop inside a bar, so one bar can hold several of them
      for (const ev of evsIn(tr.events, b, b + 1)) {
        // `from` is where this clip is picked up in this bar: its own start, or the bar line if it is already running
        const end = Math.min(ev.start + ev.len, passEnd), from = Math.max(b, ev.start);
        if (end <= from) continue;
        const at0 = Math.max(0, t + (from - b) * barSec - s.late);
        if (tr.inst) {
          // An instrument plays its pattern bar by bar, so a note you change is heard the next time round
          const inst = tr.inst, sample = inst.kind === 'sampler' ? v.tracks.find(x => x.id === inst.srcId)?.buffer : undefined, fd = fadesOf(ev);
          let into: AudioNode = s.input;
          if (fd.fi || fd.fo) {
            let m = instFades.get(g); if (!m) instFades.set(g, (m = new Map()));
            const key = `${tr.id}:${ev.start}`; let cg = m.get(key);
            if (!cg || ev.start >= b || pass) { cg = ctx.createGain(); cg.connect(s.input); m.set(key, cg); clipEnvelope(cg.gain, tr.events, ev, from, end, at0, barSec); }
            into = cg;
          }
          // The pattern runs on from wherever the clip was cut: p0 to p1 is the stretch of it this bar plays
          const shift = (ev.off ?? 0) - ev.start, p0 = from + shift, p1 = Math.min(b + 1, end) + shift;
          for (let k = Math.floor(p0 + 1e-9); k < p1 - 1e-9; k++) {
            for (const x of barNotes(inst, ((k % inst.bars) + inst.bars) % inst.bars)) {
              const pt = k + x.t / BAR_TICKS;
              if (pt < p0 - 1e-9 || pt >= p1 - 1e-9) continue;
              const at = (pt - p0) * barSec;
              // a note still held when the clip ends is let go there
              startVoice(ctx, into, inst, x.n + (ev.semis ?? 0), x.v, at0 + at, Math.min((x.len / BAR_TICKS) * barSec, (end - from) * barSec - at), sample);
            }
          }
          continue;
        }
        if (!(ev.start >= b || pass)) continue; // it started in an earlier bar and is still playing
        const { buf, rate } = playable(tr, v.bpm, pkOf(v), sync, ev.semis ?? 0);
        let off = (from - ev.start + (ev.off ?? 0)) * barSec * rate;
        if (tr.loop) off = ((off % buf.duration) + buf.duration) % buf.duration; else if (off >= buf.duration) continue; else off = Math.max(0, off);
        const src = ctx.createBufferSource(), cg = ctx.createGain();
        src.buffer = buf; src.playbackRate.value = rate; src.loop = tr.loop;
        src.connect(cg).connect(s.input);
        // a clip that runs straight into the next one stops exactly there, so the join is never heard twice
        const runsOn = clipEnvelope(cg.gain, tr.events, ev, from, end, at0, barSec);
        src.start(at0, off); src.stop(at0 + (end - from) * barSec + (runsOn ? 0 : 0.02));
        if (sources) { sources.add(src); src.onended = () => sources.delete(src); }
      }
    }
  }
  /** A clip's volume over the bars being scheduled (b to end): its fades, or a few milliseconds of
   *  fade where it starts and stops so the cut doesn't click. Clips that carry on from each other
   *  (a split clip) run straight through with no dip: true is returned when this one does at its end. */
  function clipEnvelope(gain: AudioParam, evs: Ev[], ev: Ev, b: number, end: number, at: number, barSec: number): boolean {
    const { fi, fo } = fadesOf(ev), p0 = b - ev.start, p1 = end - ev.start, stop = at + (p1 - p0) * barSec, IN = 0.003, OUT = 0.006;
    const joins = (x: Ev | undefined, y: Ev | undefined) => !!x && !!y && x.start + x.len === y.start && (x.off ?? 0) + x.len === (y.off ?? 0) && (x.semis ?? 0) === (y.semis ?? 0) && !x.fo && !y.fi;
    try {
      let inEnd = at;
      if (fi > 0 && p0 < fi) {
        const to = Math.min(fi, p1), c = fadeCurve(ev.fic, p0 / fi, to / fi, false);
        if (p0 > 0) c[0] = 0; // joining mid-fade
        inEnd = at + (to - p0) * barSec; gain.setValueCurveAtTime(c, at, inEnd - at);
      } else if (!(p0 === 0 && joins(evs.find(x => x.start + x.len === ev.start), ev))) {
        inEnd = at + IN; gain.setValueCurveAtTime(new Float32Array([0, 1]), at, IN);
      }
      const whole = p1 === ev.len, runsOn = whole && !fo && joins(ev, evs.find(x => x.start === ev.start + ev.len));
      if (fo > 0 && p1 > ev.len - fo) {
        const from = Math.max(p0, ev.len - fo), c = fadeCurve(ev.foc, (from - (ev.len - fo)) / fo, (p1 - (ev.len - fo)) / fo, true), startAt = Math.max(inEnd, at + (from - p0) * barSec);
        c[c.length - 1] = 0;
        if (stop - startAt > 0.001) gain.setValueCurveAtTime(c, startAt, stop - startAt);
      } else if (!runsOn && stop - OUT > inEnd) {
        gain.setValueCurveAtTime(new Float32Array([1, 0]), stop - OUT, OUT);
      }
      return runsOn;
    } catch { gain.cancelScheduledValues(0); gain.value = 1; } // never let a fade stop the clip from playing
    return false;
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
    // A few milliseconds of fade, then cut: stopping dead mid-wave makes a click
    const g = e.g, ctx = ctxRef.current, srcs = [...e.sources];
    const cut = () => { srcs.forEach(s => { try { s.stop(); } catch { } }); g.bus.disconnect(); g.out.disconnect(); }; // also silences drum hits already scheduled
    if (ctx && ctx.state === 'running') {
      const now = ctx.currentTime;
      g.out.gain.cancelScheduledValues(now); g.out.gain.setValueAtTime(1, now); g.out.gain.linearRampToValueAtTime(0, now + 0.012);
      window.setTimeout(cut, 50);
    } else cut();
    engine.current = null; setPlaying(false); setStep(-1);
    meters.current.forEach((_, id) => setMeters(id, 0));
    leds.current.forEach(el => { if (el) el.style.opacity = '0.16'; });
    specRef.current?.getContext('2d')?.clearRect(0, 0, specRef.current.width, specRef.current.height);
  }, [stopPreview]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { stop(); ctxRef.current?.close().catch(() => { }); }, [stop]);

  /** Play from a bar. `rec` adds a one-bar count-in, keeps the click on and ignores the loop. */
  const start = (fromBar?: number, opts: { rec?: boolean } = {}) => {

    const v = live.current, ctx = getCtx(), g = buildGraph(ctx, v.tracks.map(t => t.id));
    applyLevels(g);
    g.out.gain.setValueAtTime(0, ctx.currentTime); g.out.gain.linearRampToValueAtTime(1, ctx.currentTime + 0.01);
    let b = clamp(Math.floor(fromBar ?? cursor), 0, v.bars - 1); // playing starts on the bar line at or before the start position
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
        const st = be ? phase(Math.floor(pos), be, patternBars(lv.pattern)) * 16 + Math.floor((pos % 1) * 16) : -1;
        if (st !== lastStep) { lastStep = st; setStep(st); }
        const ce = evAt(lv.chops.events, Math.floor(pos));
        const cs = ce ? phase(Math.floor(pos), ce, 2) * 16 + Math.floor((pos % 1) * 16) : -1;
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
      // How hard each band's compressor is working, for the FX panel
      const gr = (id: string, s: Graph['beatStrip']) => s.comps.forEach((c, i) => setMeters(`gr:${id}:${i}`, clamp(-c.reduction / 18, 0, 1)));
      gr('beat', g.beatStrip); g.strips.forEach((s, id) => gr(id, s));
      e.raf = requestAnimationFrame(draw);
    };
    draw();
    engine.current = e; setPlaying(true);
    return e;
  };

  // ── Recording: one take at a time, at the start marker, after a bar of clicks. It goes onto the
  // highlighted track when that one is empty, and onto a new track otherwise. ──
  type Rec = { into?: string; stream: MediaStream; src: MediaStreamAudioSourceNode; node: AudioWorkletNode; sink: GainNode; chunks: Float32Array[]; firstFrame: number; startT: number; bar: number; bpm: number; sr: number };
  const rec = useRef<Rec | null>(null);
  const workletReady = useRef<Promise<void> | null>(null);
  const record = async (target?: unknown) => {
    if (rec.current) { stop(); return; }
    const picked = live.current.tracks.find(t => t.id === selectedId);
    const into = typeof target === 'string' ? target : picked?.blank ? picked.id : undefined;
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
    const bar = clamp(Math.floor(cursor), 0, bars - 1);
    const src = ctx.createMediaStreamSource(stream), node = new AudioWorkletNode(ctx, 'jcr-rec'), sink = ctx.createGain();
    sink.gain.value = 0; src.connect(node).connect(sink).connect(ctx.destination);
    const r: Rec = { into, stream, src, node, sink, chunks: [], firstFrame: -1, startT: 0, bar, bpm, sr: ctx.sampleRate };
    node.port.onmessage = (m: MessageEvent<{ f: number; d: Float32Array }>) => { if (r.firstFrame < 0) r.firstFrame = m.data.f; r.chunks.push(m.data.d); };
    const e = start(bar, { rec: true });
    r.startT = e.t0;
    rec.current = r; setRecording({ id: into ?? 'rec', start: bar });
    scrollRef.current?.style.setProperty('--rec-w', '0px');
    if (into) { setSelectedId(into); setReveal({ id: into, bar }); }
    else requestAnimationFrame(() => { const sc = scrollRef.current; if (sc) sc.scrollTop = sc.scrollHeight; }); // bring the take's lane into view
    setHint(`Count-in, then recording ${into ? 'onto the empty track ' : ''}from bar ${bar + 1}. Use headphones so the beat doesn’t bleed into the mic. Space or the red button stops.`);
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
    const dest = r.into ? live.current.tracks.find(t => t.id === r.into && t.blank) : undefined;
    const n = live.current.tracks.filter(t => /^Take \d+$/.test(t.name)).length + 1, label = dest?.name ?? `Take ${n}`;
    let id: string;
    if (dest) {
      // The take fills the empty track it was recorded onto
      const tempo = live.current.bpm, len = Math.max(1, Math.ceil(buf.duration / (tempo / r.bpm) / (240 / tempo) - 0.01));
      setBars(b => (r.bar + len > b ? fitBars(r.bar + len) : b));
      updateTrack(dest.id, { buffer: buf, peaks: peaksOf(buf), bpm: r.bpm, tempoFrom: 'manual', confidence: 1, lock: true, loop: false, followKey: false, blank: false, events: [{ start: r.bar, len: Math.min(len, 128 - r.bar) }] });
      id = dest.id; setSelectedId(id);
    } else id = addTrack(buf, label, r.bar, { bpm: r.bpm, tempoFrom: 'manual', confidence: 1, lock: true, loop: false, followKey: false, vol: 0.9 });
    wavBlob(buf).arrayBuffer().then(b => keepAudio(id, b));
    detectTrackKey(id, buf, label);
    setHint(`${dest ? `Recorded onto ${label}` : `${label} added`} at bar ${r.bar + 1}. Split it with S, or drag its edge to trim.`);
  };
  /** Keep your own audio in this browser so it is still there after a reload */
  const keepAudio = (id: string, bytes: ArrayBuffer) => putAudio(id, bytes).then(ok => { if (ok) setTracks(ts => ts.map(t => (t.id === id ? { ...t, stored: true } : t))); });

  // ── Key detection: in a worker after import. It only fills a key nobody has set, so a key you
  // picked by hand (or one from the file's ACID chunk or name) is never replaced. ──
  const keyJobs = useRef(new Map<string, Promise<DetectedKey | null>>());
  /** A song was imported and its key is not the project's: offer to make it the project key */
  const offerKey = (id: string, name: string, key: MusicKey, seconds: number, from: KeyAsk['from'], conf?: number) => {
    const v = live.current;
    if (seconds < SONG_SECONDS) return false;
    if (v.projectKey === key.root && (v.projectMinor == null || key.minor == null || v.projectMinor === key.minor)) return false;
    setKeyAsk(q => [...q.filter(x => x.id !== id), { id, name, root: key.root, minor: key.minor, conf, from }]);
    return true;
  };
  const detectTrackKey = (id: string, buffer: AudioBuffer, name: string, ask = false) => {
    const job = detectKeyOf(buffer);
    keyJobs.current.set(id, job);
    job.then(k => {
      keyJobs.current.delete(id);
      if (!k) return;
      const fill = <T extends { root?: number | null; keyFrom?: string }>(x: T) => x.keyFrom !== 'manual' && x.root == null;
      setTracks(ts => ts.map(t => (t.id === id && fill(t) ? { ...t, root: k.root, minor: k.minor, keyFrom: 'detected' as const, keyConf: k.confidence } : t)));
      setChopKit(c => (c && c.srcId === id && fill(c) ? { ...c, root: k.root, minor: k.minor, keyFrom: 'detected' as const } : c));
      // A sample that follows the project key says how far it moved; a whole song is offered as the project key
      const asked = ask && offerKey(id, name, k, buffer.duration, 'detected', k.confidence);
      const v = live.current, pk = pkOf(v), t = v.tracks.find(x => x.id === id);
      const sh = !asked && pk && t?.followKey && t.mode !== 'speed' ? keyShiftFull(k, pk) : null, by = Math.abs(sh ?? 0);
      const fit = sh == null ? '' : sh === 0 ? ' It fits the project key as it is.' : ` It plays ${by} semitone${by > 1 ? 's' : ''} ${sh > 0 ? 'up' : 'down'} to fit the project key, ${keyLabel(pk, false)}.`;
      setHint(h => `${h && !h.startsWith('Reading') ? `${h} ` : ''}Key of ${name}: ${keyLabel(k)}.${fit}`);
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

  // A track that was just added (or is being recorded onto) is scrolled into view
  useEffect(() => {
    if (!reveal) return;
    const sc = scrollRef.current, row = sc?.querySelector<HTMLElement>(`[data-lane="${reveal.id}"]`);
    if (!sc || !row) return; // not on the page yet: this runs again when the tracks change
    const head = compact ? COMPACT_HEAD : HEAD, top = row.offsetTop, h = row.offsetHeight;
    if (top - 60 < sc.scrollTop) sc.scrollTop = top - 60;
    else if (top + h > sc.scrollTop + sc.clientHeight) sc.scrollTop = top + h - sc.clientHeight + 8;
    if (reveal.bar != null) { const x = reveal.bar * ppb; if (x < sc.scrollLeft || x > sc.scrollLeft + sc.clientWidth - head - ppb) sc.scrollLeft = Math.max(0, x - ppb); }
    setReveal(null);
  }, [reveal, tracks]); // eslint-disable-line react-hooks/exhaustive-deps

  // When stopped, the playhead rests on the cursor
  useEffect(() => {
    if (playing) return;
    if (playheadRef.current) playheadRef.current.style.transform = `translateX(${cursor * ppb}px)`;
    showPos(cursor);
  }, [cursor, ppb, playing]); // eslint-disable-line react-hooks/exhaustive-deps

  // Level changes apply at once; anything that changes timing restarts from the current bar
  useEffect(() => { if (engine.current) applyLevels(engine.current.g); }, [laneVol, lanePan, laneMute, laneSolo, beat, chops, tracks, master, masterEq, eqListen, bpm]); // eslint-disable-line react-hooks/exhaustive-deps
  // Switching a compressor or a sidechain on or off rewires the track, so that restarts too (turning their knobs doesn't).
  // So does making an EQ band dynamic, or setting one to the middle or the sides.
  const wiring = (x: Fx) => [!!x.comp?.on, ducking(x) ? [x.duck!.src, x.duck!.bands] : 0, eqWiring(eqOf(x.eq)), x.delay?.on ? (x.delay.pingpong ? 2 : 1) : 0];
  /** What decides how the tracks are wired together: a change here means a new audio graph */
  const graphKey = JSON.stringify([eqWiring(masterEq), wiring(beat), wiring(chops), LANES.map(l => eqWiring(eqOf(laneEq[l]))), tracks.map(t => [t.id, wiring(t), trackMono(t, tracks)])]);
  const restartKey = JSON.stringify([bpm, bars, stretchTick, projectKey, projectMinor, loopOn, region, beat.events, graphKey, tracks.map(t => [t.id, t.bpm, t.lock, t.mode, t.loop, t.semis, t.followKey, t.root, t.minor, t.events])]);
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) { firstRun.current = false; return; }
    if (engine.current) { const at = nowBar.current; stop(true); start(at); }
  }, [restartKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Tracks ─────────────────────────────────────────────────────────────────
  /** A change that is only mixing (a fader, a pan, a mute, an effect) goes into Undo */
  const mixing = (id: string, patch: object) => { const k = Object.keys(patch); if (k.length && k.every(x => (MIX_KEYS as readonly string[]).includes(x))) touch(`${id}:${k.join()}`); };
  const updateTrack = (id: string, patch: Partial<AudioTrack>) => { mixing(id, patch); setTracks(t => t.map(x => (x.id === id ? { ...x, ...patch } : x))); };
  const updateInst = (id: string, patch: Partial<Inst> | ((now: Inst) => Partial<Inst>)) => setTracks(t => t.map(x => (x.id === id && x.inst ? { ...x, inst: { ...x.inst, ...(typeof patch === 'function' ? patch(x.inst) : patch) } } : x)));
  const updateBeat = (patch: Partial<BeatTrack>) => { mixing('beat', patch); setBeat(b => ({ ...b, ...patch })); };
  const updateChops = (patch: Partial<BeatTrack>) => { mixing('chops', patch); setChops(c => ({ ...c, ...patch })); };
  const putEvents = (id: string, evs: Ev[]) => { if (id === 'beat') updateBeat({ events: evs }); else if (id === 'chops') updateChops({ events: evs }); else updateTrack(id, { events: evs }); };
  const setEvents = (id: string, evs: Ev[]) => { checkpoint(); putEvents(id, evs); };
  const removeTrack = (id: string) => {
    if (chopKit?.srcId === id) { setChopKit(null); setHint('That track was the chop sample, so the pads are empty now. Chop another sample to refill them.'); }
    deleteAudio(id); setSel(s => s.filter(x => x.id !== id)); setTracks(t => t.filter(x => x.id !== id)); if (selectedId === id) setSelectedId('beat'); };
  // The bottom panel follows the highlighted track: its drums, its chops or its clip. The Chops and
  // Mixer tabs stay open and switch to the track instead, so the sampler and the effects stay in sync with it.
  const selectTrack = (id: string) => {
    setSelectedId(id);
    if (!compact) setDockTab(d => (d === 'mixer' ? d : id === 'beat' ? 'beat' : id === 'chops' ? 'chops' : d === 'chops' ? d : 'clip'));
  };

  // Clip editing: split at the start marker (or where it's playing), duplicate, delete
  const eventsOf = (id: string) => (id === 'beat' ? beat.events : id === 'chops' ? chops.events : tracks.find(t => t.id === id)?.events ?? []);
  const splitClip = () => {
    // Drum and chop clips split on bar lines. Audio and instrument clips split on the Snap grid: at the
    // start position, or at the grid line nearest the playhead while the song plays.
    const id = clip?.id ?? selectedId ?? 'beat', fine = id !== 'beat' && id !== 'chops' && snap < 1;
    const at = engine.current ? (fine ? snapTo(nowPos.current, snap) : nowBar.current) : fine ? cursor : Math.floor(cursor);
    const evs = eventsOf(id), next = split(evs, at);
    if (next.length === evs.length) { setHint(`Put the start position inside a clip (click the bar numbers), then press S to split it there.${fine || id === 'beat' || id === 'chops' ? '' : ' Set Snap finer than a bar to cut inside a bar.'}`); return; }
    setEvents(id, next); setClip({ id, start: at }); setHint(`Split at ${posLabel(at)}. The second half carries on from where it was cut.`);
  };
  const duplicateClip = (ref?: unknown) => {
    const c = ref && typeof (ref as ClipRef).id === 'string' && typeof (ref as ClipRef).start === 'number' ? ref as ClipRef : clip;
    if (!c) { setHint('Click a clip first, then Ctrl+D copies it right after itself.'); return; }
    const res = duplicate(eventsOf(c.id), c.start, 128);
    if (!res) { setHint('The song is at its 128-bar limit.'); return; }
    const end = Math.max(...res.evs.map(e => e.start + e.len));
    if (end > bars) setBars(fitBars(end)); // the song grows to fit, like dragging past the end
    setEvents(c.id, res.evs); setClip({ id: c.id, start: res.at });
  };
  /** The selection, without clips that have since been painted over or erased */
  const selLive = sel.filter(s => eventsOf(s.id).some(e => e.start === s.start));
  const picked = (id: string, e: Ev) => selLive.some(s => s.id === id && s.start === e.start);
  const deleteClip = () => {
    if (!selLive.length) return;
    checkpoint();
    for (const id of new Set(selLive.map(s => s.id))) putEvents(id, eventsOf(id).filter(e => !picked(id, e)));
    if (selLive.length > 1) setHint(`${selLive.length} clips deleted. Undo brings them back.`);
    setSel([]);
  };
  const moveSelection = (d: number, refs: ClipRef[] = selLive) => {
    const on = (id: string, e: Ev) => refs.some(s => s.id === id && s.start === e.start);
    checkpoint();
    for (const id of new Set(refs.map(s => s.id))) {
      const evs = eventsOf(id), moving = evs.filter(e => on(id, e));
      let rest = evs.filter(e => !on(id, e));
      for (const m of moving) rest = paint(rest, { ...m, start: m.start + d });
      putEvents(id, rest);
    }
    setSel(refs.map(s => ({ id: s.id, start: s.start + d })));
  };
  // Groups: clips tied together select, move and delete as one
  const groupClips = (refs: ClipRef[] = selLive) => {
    if (refs.length < 2) { setHint('Select two or more clips first (Shift-click them, or drag a box with the Move tool). Ctrl+G then groups them.'); return; }
    checkpoint();
    const n = freeGroup([beat.events, chops.events, ...tracks.map(t => t.events)]);
    for (const id of new Set(refs.map(s => s.id))) putEvents(id, eventsOf(id).map(e => (refs.some(s => s.id === id && s.start === e.start) ? { ...e, grp: n } : e)));
    setSel(refs); setHint(`${refs.length} clips grouped: click one and they are all selected, drag one and they all move. Ctrl+Shift+G lets them go.`);
  };
  const ungroupClips = (refs: ClipRef[] = selLive) => {
    const gone = new Set(refs.flatMap(s => { const n = eventsOf(s.id).find(e => e.start === s.start)?.grp; return n ? [n] : []; }));
    if (!gone.size) { setHint('None of the selected clips is in a group.'); return; }
    checkpoint();
    for (const id of ['beat', 'chops', ...tracks.map(t => t.id)]) {
      const evs = eventsOf(id);
      if (evs.some(e => e.grp && gone.has(e.grp))) putEvents(id, evs.map(e => { if (!e.grp || !gone.has(e.grp)) return e; const { grp: _g, ...rest } = e; return rest; }));
    }
    setHint('Ungrouped. Those clips move on their own again.');
  };

  // Automation: a lane under a track where a parameter is drawn over the song. Points go into Undo.
  const autoOf = (id: string) => (id === 'beat' ? beat.auto : id === 'chops' ? chops.auto : tracks.find(t => t.id === id)?.auto);
  const setAutoPts = (id: string, param: AutoParam, pts: AutoPt[]) => {
    checkpoint();
    const now = autoOf(id) ?? {}, next: Auto = { ...now, [param]: pts };
    if (!pts.length) delete next[param];
    const auto = Object.keys(next).length ? next : undefined;
    if (id === 'beat') setBeat(b => ({ ...b, auto })); else if (id === 'chops') setChops(c => ({ ...c, auto })); else setTracks(ts => ts.map(t => (t.id === id ? { ...t, auto } : t)));
  };
  const showAuto = (id: string, param: AutoParam | null) => setAutoShown(s => { const n = { ...s }; if (param) n[id] = param; else delete n[id]; return n; });
  const toggleAuto = (id: string) => {
    if (autoShown[id]) { showAuto(id, null); return; }
    const a = autoOf(id), first = a ? (Object.keys(a) as AutoParam[])[0] : undefined;
    showAuto(id, first ?? 'vol');
    setHint(compact ? 'Envelope: tap the line to add a point, drag points to move them, double-tap one to remove it. Draw paints a line freehand. Pick which line from the track’s menu.'
      : 'Envelope: click the line to add a point, drag points to move them, double-click one to remove it. Draw (D) paints a line freehand over this track, Erase (E) sweeps points away. Volume, pan and filter lines add to the knobs; send lines set the send.');
  };
  /** Open a drum's own EQ in the Mixer */
  const openLaneEq = (lane: Lane) => { setSelectedId('beat'); setFxMaster(false); setFxTab('eq'); setFxDrum(lane); setDockTab('mixer'); if (compact) setView('mixer'); };
  const setLaneEqOf = (lane: Lane, eq: Eq) => { touch(`lanes:eq:${lane}`); setLaneEq(x => ({ ...x, [lane]: eq })); };
  /** The radio: brought back on purpose from the tab on the right edge, and put away again from it */
  const toggleRadio = () => {
    const on = !radio; radioRef.current = on; setRadio(on);
    const s = station.current;
    if (on) { if (!s.playing) { s.paused = false; togglePlay(); } setHint('Jersey Club Radio is on: its player is at the bottom. Press the tab again to put it away.'); }
    else { if (s.playing) togglePlay(); setHint('The radio is off.'); }
  };
  useEffect(() => { if (radio) document.documentElement.dataset.studioRadio = ''; else delete document.documentElement.dataset.studioRadio; }, [radio]);

  // Markers: named places on the ruler. They are part of Undo.
  const putMarks = (m: Mark[]) => { checkpoint(); setMarks([...m, ...marks.filter(x => x.at >= bars)].sort((a, b) => a.at - b.at)); };
  const goTo = (pos: number) => { setCursor(pos); if (engine.current) { stop(true); start(pos); } };
  const addMarker = (where?: number) => {
    const at = clamp(where ?? (engine.current ? snapTo(heardPos() ?? nowPos.current, snap) : cursor), 0, bars - snap), res = addMark(marks, at);
    if (!res) { setHint(marks.length >= 99 ? 'A song holds 99 markers. Remove one to add another.' : `There is already a marker at ${posLabel(at)}.`); return; }
    checkpoint(); setMarks(res.marks);
    setHint(`Marker ${markLabel(res.marks, res.marks.find(m => m.id === res.id)!)} added at ${posLabel(at)}. Click it to start from there, double-click it to name it, drag it to move it.`);
  };
  const jumpMark = (dir: 1 | -1) => {
    const m = nextMark(marks.filter(x => x.at < bars), engine.current ? nowPos.current - (dir < 0 ? 0.5 : 0) : cursor, dir);
    if (!m) { setHint(marks.length ? `No marker ${dir > 0 ? 'after' : 'before'} this point.` : 'No markers yet. Press K to drop one, or double-click the strip above the bar numbers.'); return; }
    goTo(m.at); setHint(`Marker ${markLabel(marks, m)}, ${posLabel(m.at)}.`);
  };

  // Zoom: the point under the pointer (or the playhead, or the middle of the view) stays where it is on screen
  const zoomAnchor = useRef<{ pos: number; px: number } | null>(null);
  const zoomTo = (next: number, clientX?: number) => {
    const sc = scrollRef.current, now = live.current.ppb, to = clamp(Math.round(next * 100) / 100, PPB_MIN, PPB_MAX);
    if (sc && to !== now) {
      const hw = headW.current, room = Math.max(0, sc.clientWidth - hw), at = (engine.current ? nowPos.current : cursor) * now - sc.scrollLeft;
      const px = clientX != null ? clamp(clientX - sc.getBoundingClientRect().left - hw, 0, room) : at >= 0 && at <= room ? at : room / 2;
      zoomAnchor.current = { pos: (sc.scrollLeft + px) / now, px };
    }
    setPpb(to);
  };
  useLayoutEffect(() => {
    const a = zoomAnchor.current, sc = scrollRef.current; zoomAnchor.current = null;
    if (a && sc) sc.scrollLeft = Math.max(0, a.pos * ppb - a.px);
  }, [ppb]);
  const fitSong = () => {
    const sc = scrollRef.current; if (!sc) return;
    zoomAnchor.current = null; setPpb(clamp(Math.floor(((sc.clientWidth - headW.current - 12) / bars) * 100) / 100, PPB_MIN, PPB_MAX)); sc.scrollLeft = 0;
    setHint('The whole song is on screen. The mouse wheel zooms in on the pointer; Shift + wheel scrolls along the song, Alt + wheel scrolls the tracks.');
  };
  /** A track's height in the song view. No id: every track. No height: back to the usual one. */
  const setRowHeight = (id: string | null, h: number | null) => setRowHts(now => {
    if (id == null) return h == null ? {} : Object.fromEntries(['beat', 'chops', ...live.current.tracks.map(t => t.id)].map(k => [k, h]));
    const next = { ...now }; if (h == null) delete next[id]; else next[id] = h;
    return next;
  });
  const selectAll = () => {
    const all = [...beat.events.map(e => ({ id: 'beat', start: e.start })), ...(chopKit ? chops.events.map(e => ({ id: 'chops', start: e.start })) : []), ...tracks.flatMap(t => t.events.map(e => ({ id: t.id, start: e.start })))];
    setSel(all); setHint(`${all.length} clips selected. Delete removes them, Esc lets go.`);
  };
  /** Change the selected audio clips: their own transpose and fades */
  const audioSel = selLive.filter(s => s.id !== 'beat' && s.id !== 'chops');
  const updateClips = (patch: Partial<Ev>) => {
    if (!audioSel.length) return;
    checkpoint();
    for (const id of new Set(audioSel.map(s => s.id))) putEvents(id, eventsOf(id).map(e => {
      if (!picked(id, e)) return e;
      const n = { ...e, ...patch }, f = fadesOf(n); // fades never run past the clip or into each other
      return { ...n, fi: f.fi || undefined, fo: f.fo || undefined, semis: n.semis || undefined };
    }));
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
    setSelectedId(id); setReveal({ id, bar: startBar });
    return id;
  };
  /** An empty audio track: record a take into it with R or the mic button */
  const addBlankTrack = (base = 'Audio') => {
    const used = live.current.tracks.map(t => t.name.match(new RegExp(`^${base} (\\d+)$`))).map(m => (m ? Number(m[1]) : 0));
    const nm = `${base} ${Math.max(0, ...used) + 1}`, id = Math.random().toString(36).slice(2), buffer = silence();
    setTracks(t => [...t, {
      id, name: nm, color: TRACK_COLORS[t.length % TRACK_COLORS.length], buffer, peaks: peaksOf(buffer), bpm: live.current.bpm, tempoFrom: 'none', confidence: 0, root: null, semis: 0, followKey: false,
      lock: false, mode: 'stretch', loop: false, vol: 0.9, pan: 0, mute: false, solo: false, events: [], blank: true,
    }]);
    setSelectedId(id); setReveal({ id });
    setHint(`${nm} is ready. Put the start marker where the take should begin, then press R or the mic button to record into it.`);
    return id;
  };
  const recordNew = () => record(addBlankTrack('Vocals'));
  /** An instrument track: notes in a piano roll, played by a built-in sound or by one of your own sounds (`from`) */
  const addInstTrack = (kind: InstKind = 'sub808', from?: AudioTrack) => {
    const v = live.current, base = from ? `${from.name} keys`.slice(0, 56) : INSTS[kind].short;
    const used = v.tracks.filter(t => t.name === base || t.name.startsWith(`${base} `)).length, nm = used ? `${base} ${used + 1}` : base;
    const id = Math.random().toString(36).slice(2), buffer = silence();
    const inst: Inst = from ? { ...instDefault('sampler'), srcId: from.id, root: 60 + (from.root ?? 0) } : instDefault(kind);
    setTracks(t => [...t, {
      id, name: nm, color: TRACK_COLORS[t.length % TRACK_COLORS.length], buffer, peaks: peaksOf(buffer), bpm: v.bpm, tempoFrom: 'none', confidence: 0, root: null, semis: 0, followKey: false,
      lock: false, mode: 'stretch', loop: false, vol: 0.8, pan: 0, mute: false, solo: false, events: [{ start: 0, len: v.bars }], inst,
    }]);
    setSelectedId(id); setReveal({ id }); setDockTab('clip'); if (compact) setView('clip');
    setHint(from
      ? `${nm} plays ${from.name} on the keys${from.root != null ? `, in ${KEY_NAMES[from.root]}` : ' (set the note the sound is in, next to its name)'}. Click the grid to add notes, or play A W S E D F… on the keyboard.`
      : `${nm} is ready. Click the grid to add notes, or play A W S E D F… on the keyboard. Its clip covers the whole song: trim it on the timeline to choose where it plays.`);
    return id;
  };
  /** A copy of a track right under it: same audio, clips and settings */
  const duplicateTrack = (id: string) => {
    const t = live.current.tracks.find(x => x.id === id); if (!t) return;
    const { buffer, peaks, ...rest } = t, nid = Math.random().toString(36).slice(2);
    const copy: AudioTrack = { ...(JSON.parse(JSON.stringify(rest)) as typeof rest), buffer, peaks, id: nid, name: `${t.name} copy`.slice(0, 60), solo: false, stored: false };
    copy.events = copy.events.map(({ grp: _g, ...e }) => e); // the copy's clips are not in the original's groups
    setTracks(ts => { const i = ts.findIndex(x => x.id === id); return [...ts.slice(0, i + 1), { ...copy, color: TRACK_COLORS[ts.length % TRACK_COLORS.length] }, ...ts.slice(i + 1)]; });
    // your own audio is kept under the new track too, so the copy is still there after a reload
    if (!t.src && !t.blank && !t.inst) getAudio(id).then(async b => keepAudio(nid, b ?? await wavBlob(buffer).arrayBuffer()));
    setSelectedId(nid); setReveal({ id: nid });
    setHint(`${t.name} duplicated, with its clips and settings. The copy is highlighted.`);
  };
  const renameTrack = (id: string) => {
    setSelectedId(id); setDockTab('clip'); if (compact) setView('clip');
    setTimeout(() => { const el = document.querySelector<HTMLInputElement>('[data-track-name]'); el?.focus(); el?.select(); }, 80);
  };

  const readAudio = async (bytes: Uint8Array) => {
    const buffer = await decodeCtx().decodeAudioData(bytes.slice(0).buffer);
    return { buffer, acid: readAcid(bytes, buffer.duration) as AcidInfo | null };
  };

  const addFiles = async (files: File[], at = Math.floor(cursor)) => {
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
          setHint(found ? `${file.name}: ${found} BPM${confidence < 0.15 ? ', worth checking (try ×2 or ÷2 in Clip)' : ''}. It follows your tempo.` : `${file.name}: no clear tempo. Set it in the Clip tab.`);
        }
        // No key in the file: listen for one (one-shots marked in their ACID chunk are skipped)
        if (known) offerKey(id, nm, known, buffer.duration, 'file');
        else if (!acid?.oneShot) detectTrackKey(id, buffer, nm, true);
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
    const added = await addFiles(files.filter(isAudio), Math.floor(cursor));
    const a = added[0]; if (!a) return;
    setTracks(ts => ts.map(t => (t.id === a.id ? { ...t, mute: true } : t)));
    // Find the key on the whole file before slicing, so every pad inherits it
    let key = a.key;
    if (!key) { setBusy(`Finding the key of ${a.name}…`); const k = await keyJobs.current.get(a.id); setBusy(''); key = k ? { root: k.root, minor: k.minor } : null; }
    const w = defaultWindow(a.buffer.getChannelData(0), a.buffer.sampleRate, a.buffer.duration, a.bpm);
    makeChops(a.id, a.buffer, a.bpm, a.name, 'transients', 16, w, key);
    setHint(`Chopped ${a.name}${key ? ` (${keyLabel(key)})` : ''} onto the pads. Its full track is muted (unmute it to hear the whole vocal). Drag the slice points to fine-tune.`);
  };
  // Pads and instrument keys sound through the song's own tracks (their EQ, effects and levels) when
  // the song is stopped too. That graph is built when it is first needed and again when the wiring changes.
  const padGraph = useRef<{ key: string; g: Graph } | null>(null);
  const idleGraph = (ctx: AudioContext) => {
    if (padGraph.current?.key !== graphKey) {
      const old = padGraph.current?.g;
      if (old) window.setTimeout(() => { old.bus.disconnect(); old.out.disconnect(); }, 3000); // after anything still ringing
      padGraph.current = { key: graphKey, g: buildGraph(ctx, live.current.tracks.map(t => t.id)) };
    }
    applyLevels(padGraph.current.g, live.current, true);
    return padGraph.current.g;
  };
  /** Sound one note of an instrument track now. dur null holds it until the returned function is called. */
  const playNote = (id: string, midi: number, vel = 0.8, dur: number | null = 0.22) => {
    const v = live.current, inst = v.tracks.find(x => x.id === id)?.inst, ctx = getCtx();
    const s = inst ? (engine.current?.g.strips.get(id) ?? idleGraph(ctx).strips.get(id)) : undefined;
    if (!inst || !s) return () => { };
    const voice = startVoice(ctx, s.input, inst, midi, vel, ctx.currentTime + 0.003, dur, inst.kind === 'sampler' ? v.tracks.find(x => x.id === inst.srcId)?.buffer : undefined);
    return () => voice.stop(ctx.currentTime);
  };
  /** Where the song is as it is heard, in bars: the screen runs ahead of the speakers by the output delay */
  const heardPos = () => {
    const ctx = ctxRef.current; if (!engine.current || !ctx) return null;
    return nowPos.current - ((ctx.outputLatency || 0) + (ctx.baseLatency || 0)) / (240 / live.current.bpm);
  };
  const hitPad = (i: number) => {
    const kit = chopKit, buf = kit ? tracks.find(t => t.id === kit.srcId)?.buffer : undefined;
    if (!kit || !buf || i >= kit.marks.length) return;
    const ctx = getCtx(), e = engine.current;
    let g = e?.g;
    if (!g) g = idleGraph(ctx);
    playChop(ctx, g, i, ctx.currentTime + 0.005, null, kit, buf, e?.sources ?? new Set());
    if (padRec && e) {
      // Write it where you heard it: the screen is ahead of your ears by the output latency
      const lat = (ctx.outputLatency || 0) + (ctx.baseLatency || 0), pos = nowPos.current - lat / (240 / bpm), ce = evAt(chops.events, Math.floor(pos));
      if (!ce) { setHint('Paint a Chops clip on the timeline under the playhead to record pads there.'); return; }
      const at = stepAt(pos - ce.start + (ce.off ?? 0), padSnap);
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
  /** A library loop's key: stems that play notes follow the project key, drums have no key and stay put */
  const libKey = (l: LibLoop, acid?: AcidInfo | null): Pick<AudioTrack, 'root' | 'minor' | 'keyFrom'> =>
    (l.root != null ? { root: l.root, minor: l.minor ?? null, keyFrom: 'library' } : { root: acid?.root ?? null, minor: null });
  const addLoop = async (l: LibLoop, at = Math.floor(cursor)) => {
    try {
      setBusy(`Adding ${l.kit} ${l.name}…`);
      const { buffer, acid } = await fetchAudio(l.url);
      addTrack(buffer, `${l.kit} ${l.name}`, at, { bpm: l.bpm, tempoFrom: 'library', confidence: 1, ...libKey(l, acid), lock: true, loop: true, src: l.url });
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
      return { id: `starter-${stem}`, name: `${l.kit} ${l.name}`, color: TRACK_COLORS[i % TRACK_COLORS.length], bpm: l.bpm, tempoFrom: 'library' as const, confidence: 1, ...libKey(l), semis: 0, followKey: true,
        lock: true, mode: 'stretch' as const, loop: true, vol, pan: 0, mute: false, solo: false, events, src: l.url };
    }) : []);
    if (firstVisit) { setProjectKey(5); setProjectMinor(true); setHint('This is a starter song made from the Harbor Static loops, in F minor. Press Space to hear it, or New to start from nothing.'); }
    if (!list.length) return;
    let alive = true;
    (async () => {
      const out: AudioTrack[] = [];
      for (const s of list) {
        try {
          let buffer: AudioBuffer | null = null;
          if (s.src) buffer = (await fetchAudio(s.src)).buffer;
          else { const bytes = await getAudio(s.id); if (bytes) buffer = await decodeCtx().decodeAudioData(bytes.slice(0)); }
          if (!buffer && (s.blank || s.inst)) buffer = silence();
          // Library loops saved before they carried a key get it now, so they follow the project key
          const lib = s.src && s.root == null && s.keyFrom !== 'manual' ? LOOPS.find(l => l.url === s.src) : undefined;
          if (buffer) out.push({ ...s, ...(lib?.root != null ? libKey(lib) : {}), ...(s.inst ? { inst: tidyInst(s.inst) } : {}), auto: tidyAuto(s.auto), delay: tidyDelay(s.delay), buffer, peaks: peaksOf(buffer) });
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
    const pb = patternBars(res.pattern);
    setHint(`${label}${res.bpm ? ` at ${Math.round(res.bpm)} BPM` : ''}.${res.bars > 8 ? ` Its first 8 bars are in the beat editor (the file is ${res.bars} bars).` : pb > 2 ? ` The pattern is ${pb} bars long now; the song's length hasn't changed.` : ''}${note ? ` ${note}` : ''}`);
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
    past.current = []; future.current = []; stretched.current.clear(); clearAudio(); setSel([]); setMulti(false);
    setChopKit(null); setChopSteps(emptyChops()); setChops({ vol: 0.9, pan: 0, mute: false, solo: false, events: [] }); setPadRec(false);
    setName(FRESH.name); setPattern(emptyPattern()); setBpm(FRESH.bpm); setSwing(FRESH.swing); setHumanize(FRESH.humanize); setRoll(FRESH.roll);
    setBars(FRESH.bars); setLaneVol(fullLanes(0.8)); setLanePan(fullLanes(0)); setLaneMute(fullLanes(false)); setLaneSolo(fullLanes(false)); setLaneEq({}); setFxDrum(null); setAutoShown({});
    setBeat({ vol: 0.9, pan: 0, mute: false, solo: false, events: [{ start: 0, len: FRESH.bars }] });
    setTracks([]); setProjectKey(null); setProjectMinor(null); setLoopOn(false); setRegion({ start: 0, len: 4 }); setCursor(0); setMaster(1); setMasterEq(eqDefault()); setFxMaster(false);
    setMarks([]); setRowHts({}); setSnap(1);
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
    for (const t of tracks.filter(x => !x.src && !x.inst)) audio[t.id] = new Uint8Array((await getAudio(t.id)) ?? (await wavBlob(t.buffer).arrayBuffer())); // an instrument has no audio of its own
    s.libTracks = tracks.filter(t => t.src || t.inst || audio[t.id]).map(({ buffer: _b, peaks: _p, ...rest }) => (audio[rest.id] ? { ...rest, stored: true } : rest));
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
    const ctx = new OfflineAudioContext(2, Math.ceil(((to - from) * barSec + 1.5 + LEAD) * 44100), 44100), g = buildGraph(ctx, v.tracks.map(t => t.id), false, v);
    applyLevels(g, v, false, null);
    for (let b = from; b < to; b++) scheduleBar(ctx, g, b, LEAD + (b - from) * barSec, b === from, v, true);
    saveFile(wavBlob(trimStart(await ctx.startRendering(), LEAD)), `${fileBase}-${v.bpm}bpm.wav`);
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
        // the chop stem needs its source track's audio, and so does an instrument that plays one of your sounds, but not the track itself playing
        tracks: v.tracks.filter(t => t.id === st.id || (st.id === 'chops' && t.id === v.chopKit?.srcId) || t.id === v.tracks.find(x => x.id === st.id)?.inst?.srcId).map(t => ({ ...t, mute: false, solo: false, events: t.id === st.id ? t.events : [] })) };
      const ctx = new OfflineAudioContext(2, Math.ceil(((to - from) * barSec + 2.5 + LEAD) * 44100), 44100), g = buildGraph(ctx, only.tracks.map(t => t.id), true, only);
      applyLevels(g, only, false, null);
      for (let b = from; b < to; b++) scheduleBar(ctx, g, b, LEAD + (b - from) * barSec, b === from, only, true);
      saveFile(wavBlob(trimStart(await ctx.startRendering(), LEAD)), `${fileBase}-${String(i + 1).padStart(2, '0')}-${slug(st.name) || 'track'}-${v.bpm}bpm.wav`);
      await new Promise(r => setTimeout(r, 400)); // give the browser a moment to start each download
    }
    setBusy(''); setHint(`Saved ${stems.length} stems, bars ${from + 1} to ${to}. Each starts at the same point, so they line up in any DAW.`);
  };
  const exportMidi = () => saveFile(new Blob([toMidi(pattern, bpm, { loops: Math.max(1, Math.round(bars / patternBars(pattern))), swing, roll })], { type: 'audio/midi' }), `${fileBase}-${bpm}bpm.mid`);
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
      if (mod && k === 'g') { ev.preventDefault(); if (ev.shiftKey) ungroupClips(); else groupClips(); return; }
      if (mod && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') && !el?.closest('[data-piano]')) { ev.preventDefault(); jumpMark(ev.key === 'ArrowLeft' ? -1 : 1); return; }
      // Space is always play and stop, even with a button or a step in focus (Enter still presses buttons)
      if (ev.code === 'Space') { ev.preventDefault(); if (!ev.repeat) toggle(); return; }
      if (mod && k === 'a') { ev.preventDefault(); selectAll(); return; }
      if (el?.closest('[data-chops]') && PAD_KEYS.includes(k) && !mod) return; // the pads have the keyboard
      if (el?.closest('[data-piano]') && !mod && k.length === 1 && k !== ' ') return; // so does the piano roll: letters are notes there, never song shortcuts
      if (el?.getAttribute('aria-pressed') !== null && el?.closest('[data-beat-grid]')) return; // T on a step is a triplet switch
      if (mod) return;
      if (ev.key === 'Delete' || ev.key === 'Backspace') { if (selLive.length) { ev.preventDefault(); deleteClip(); } return; }
      if (ev.key === 'Escape') { setSel([]); return; }
      if (k === 's') { splitClip(); return; }
      if (k === 'r') { record(); return; }
      if (k === 'm') { setMetronome(x => !x); return; }
      if (k === 'k') { addMarker(); return; }
      if (k === 'a') { toggleAuto(clip?.id ?? selectedId ?? 'beat'); return; }
      if (ev.key === '=' || ev.key === '+') { zoomTo(ppb * 1.4); return; }
      if (ev.key === '-' || ev.key === '_') { zoomTo(ppb / 1.4); return; }
      if (k === 'd') setTool('draw'); else if (k === 'v') setTool('select'); else if (k === 'e') setTool('erase'); else if (k === 'h') setTool('hand');
      else if (k === 'l') setLoopOn(x => !x); else if (ev.key === 'Home') setCursor(0);
    };
    // A focused button "clicks" when Space is let go: stop that, so Space never flips a step or a switch
    const onKeyUp = (ev: KeyboardEvent) => {
      const tag = (ev.target as HTMLElement)?.tagName;
      if (ev.code === 'Space' && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') ev.preventDefault();
    };
    window.addEventListener('keydown', onKey); window.addEventListener('keyup', onKeyUp);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('keyup', onKeyUp); };
  });

  /** A track's spectrum right now, for the drawing behind its EQ curve; null while nothing plays */
  const specBuf = useRef<Float32Array | null>(null);
  const readSpectrum = useCallback((id: string) => {
    const g = engine.current?.g, spec = g ? (id === 'master' ? g.masterEq?.spec : id === 'beat' ? g.beatStrip.spec : id.startsWith('lane:') ? g.laneEqs[id.slice(5) as Lane]?.spec : g.strips.get(id)?.spec) : undefined;
    if (!spec) return null;
    const db = (specBuf.current ??= new Float32Array(spec.frequencyBinCount));
    spec.getFloatFrequencyData(db);
    return { db, sr: spec.context.sampleRate };
  }, []);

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
    ...tracks.map(t => ({ id: t.id, name: t.name, color: t.color, vol: t.vol, pan: t.pan, mute: t.mute, solo: t.solo, filter: t.filter, verb: t.verb, eq: t.eq, comp: t.comp, duck: t.duck, delay: t.delay, mono: trackMono(t, tracks), set: (x: Partial<AudioTrack>) => updateTrack(t.id, x) })),
  ];
  const status = busy || hint || (compact
    ? ({
        song: 'Press play. Move: tap a clip, then drag it. Draw paints clips with your finger. Multi lets you tap several clips to delete or move together.',
        beat: 'Pick a drum, then tap the grid. Triplet buttons turn a beat into three quick hits.',
        chops: 'Load a sample, press Chop, then tap the pads. Rec pads writes what you play into the pattern.',
        sounds: 'Tap a loop to hear it, then add it to the song.',
        mixer: 'Levels, filter and reverb for every track. Tap FX on a track for its EQ, compressor, sidechain and delay.',
        clip: selTrack?.inst ? 'Tap the grid to add a note, drag a note to move it. The sound, its attack and release, the grid and Quantize are above the notes.' : 'Tempo, key and transpose for the selected track, and fades for the selected clip.',
      } as Record<string, string>)[view] ?? ''
    : 'Space plays. D paints and stretches clips, V moves them and drags a box to select several, E erases, H drags the view. Click a clip: S splits it at the start position, Ctrl+D duplicates, Delete removes, Ctrl+G groups the selected ones. K drops a marker, A shows a track’s envelopes, the mouse wheel zooms. Right-click a track or a clip for more.');
  const sq = compact ? 'w-10 h-10' : 'w-8 h-8';
  const toolButton = (id: Tool, label: string, key: string, Icon: typeof Pencil, tip = label) => (
    <button onClick={() => setTool(id)} aria-pressed={tool === id} aria-label={`${label} tool (${key})`} title={`${tip} (${key})`}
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
    <button onClick={deleteClip} disabled={!selLive.length} aria-label={selLive.length > 1 ? `Delete the ${selLive.length} selected clips (Delete)` : 'Delete the selected clip (Delete)'} title={selLive.length > 1 ? `Delete the ${selLive.length} selected clips (Delete)` : 'Delete the selected clip (Delete)'}
      className={`${sq} shrink-0 rounded-md flex items-center justify-center hover:bg-[#251C37] disabled:opacity-40`} style={toolStyle}><Trash2 className="w-3.5 h-3.5" aria-hidden="true" /></button>
    <button onClick={() => addMarker()} aria-label="Add a marker (K)" title="Add a marker at the start position, or where the song is playing (K)" className={`${sq} shrink-0 rounded-md flex items-center justify-center hover:bg-[#251C37]`} style={toolStyle}><Flag className="w-3.5 h-3.5" aria-hidden="true" /></button>
    {compact && <Toggle on={multi} onClick={() => { setMulti(m => !m); setHint(multi ? '' : 'Multi is on: tap clips to add them to the selection, then delete or drag them together.'); }} label="Select several clips" color={C.lcd}>Multi{selLive.length > 1 ? ` ${selLive.length}` : ''}</Toggle>}
  </>;
  const backBtn = <button onClick={() => { stop(); setCursor(loopOn ? region.start : 0); }} aria-label="Go to the start" title="Go to the start (Home)" className={`${compact ? 'w-10 h-11' : 'w-8 h-9'} shrink-0 rounded-md flex items-center justify-center hover:bg-[#251C37]`} style={toolStyle}><SkipBack className="w-3.5 h-3.5" aria-hidden="true" /></button>;
  const playBtn = (
    <button onClick={toggle} aria-label={playing ? 'Stop' : 'Play'} title="Play / stop (Space)" className={`${compact ? 'w-14 h-11' : 'w-12 h-9'} shrink-0 rounded-md flex items-center justify-center`}
      style={{ background: playing ? C.lcd : 'linear-gradient(135deg, #9D00FF, #FF0080)', color: playing ? '#05030A' : '#fff' }}>
      {playing ? <Square className="w-4 h-4 fill-current" aria-hidden="true" /> : <Play className="w-4 h-4 fill-current" aria-hidden="true" />}
    </button>
  );
  const recBtn = (
    <button onClick={record} aria-pressed={!!recording} aria-label={recording ? 'Stop recording' : 'Record from the microphone (R)'} title={recording ? 'Stop recording' : 'Record a take from the microphone at the marker (R). It goes onto the highlighted track when that one is empty, and onto a new track otherwise.'}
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
  const [bpmText, setBpmText] = useState<string | null>(null);
  const tempoDrag = useRef<{ y: number; bpm: number; moved: boolean } | null>(null);
  /** Set the project key and say which tracks moved, so a change is never silent */
  const pickKey = (val: string) => {
    const [r, m] = val.split(':');
    applyKey(r === '' ? null : Number(r), m == null ? null : m === 'm');
  };
  const applyKey = (root: number | null, minor: boolean | null) => {
    setProjectKey(root); setProjectMinor(minor);
    if (root == null) { setHint('No project key: every track plays at its own pitch.'); return; }
    const n = tracks.filter(t => t.followKey && t.root != null && t.mode !== 'speed').length, still = tracks.length - n;
    setHint(`Project key: ${keyLabel({ root, minor })}. ${n ? `${n} track${n > 1 ? 's' : ''} with a key move${n > 1 ? '' : 's'} to it` : 'No track has a key set, so nothing is transposed yet'}${still ? `. ${still} with no key (drums, or Follow key off) stay${still > 1 ? '' : 's'} put: set a key in the Clip tab to make a track follow` : ''}.`);
  };
  // ── The offer made when a song is imported: make its key the project's, or move the song ──
  const ask = keyAsk.find(a => tracks.some(t => t.id === a.id)) ?? null;
  const answerKey = (use: boolean) => {
    if (!ask) return;
    const song: MusicKey = { root: ask.root, minor: ask.minor };
    setKeyAsk(q => q.filter(x => x.id !== ask.id));
    if (ask.edited) updateTrack(ask.id, { root: ask.root, minor: ask.minor, keyFrom: 'manual' });
    if (use) {
      setProjectKey(ask.root); setProjectMinor(ask.minor);
      setHint(`Project key: ${keyLabel(song)}, from ${ask.name}. Loops and samples that have a key, like an 808, now play in it.`);
    } else if (pkey) {
      const sh = keyShiftFull(song, pkey), by = Math.abs(sh);
      setHint(sh ? `${ask.name} plays ${by} semitone${by > 1 ? 's' : ''} ${sh > 0 ? 'up' : 'down'} to fit ${keyLabel(pkey, false)}. Turn off Follow key in the Clip tab to hear it at its own pitch.` : `${ask.name} fits ${keyLabel(pkey, false)} as it is.`);
    } else setHint('No project key: every track plays at its own pitch. You can set one from the key box at any time.');
  };
  const keyCard = ask && (() => {
    const song: MusicKey = { root: ask.root, minor: ask.minor }, sh = pkey ? keyShiftFull(song, pkey) : 0, by = Math.abs(sh);
    const source = ask.edited ? 'set by you' : ask.from === 'file' ? 'from the file' : ask.conf != null && ask.conf < 0.65 ? 'detected, worth checking' : 'detected from the audio';
    return (
      <div role="dialog" aria-label="Use this song’s key for the remix" data-key-offer=""
        className={`absolute z-40 ${compact ? 'left-2 right-2 top-14' : 'right-3 top-14 w-[400px]'} p-3.5 rounded-xl flex flex-col gap-3 text-xs`}
        style={{ background: C.panel, border: `1px solid ${C.lcd}`, boxShadow: '0 16px 40px rgba(0,0,0,0.7)' }}
        onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setKeyAsk(q => q.filter(x => x.id !== ask.id)); } }}>
        <div className="flex items-start gap-2">
          <div className="flex-1 min-w-0">
            <h2 className="text-sm font-bold text-white break-words">Match the project to {ask.name}?</h2>
            <p className="mt-1 text-[#A99DBF]">{pkey ? `The project is in ${keyLabel(pkey)}.` : 'The project has no key yet.'} Pick one key for the remix, and the 808s, loops and samples you add will play in it.</p>
          </div>
          <button onClick={() => setKeyAsk(q => q.filter(x => x.id !== ask.id))} aria-label="Close" className="w-8 h-8 shrink-0 rounded-md flex items-center justify-center" style={toolStyle}><X className="w-4 h-4" aria-hidden="true" /></button>
        </div>
        <label className="flex flex-wrap items-center gap-2 text-xs text-[#A99DBF]">This song is in
          <select value={ask.minor == null ? `${ask.root}` : `${ask.root}:${ask.minor ? 'm' : 'M'}`} aria-label="Key of the imported song"
            onChange={e => { const [r, m] = e.target.value.split(':'); setKeyAsk(q => q.map(x => (x.id === ask.id ? { ...x, root: Number(r), minor: m == null ? null : m === 'm', edited: true } : x))); }}
            className="h-8 px-2 rounded text-xs font-bold text-white" style={{ background: C.well, border: `1px solid ${C.line}` }}>
            {ask.minor == null && <option value={`${ask.root}`}>{KEY_NAMES[ask.root]} (mode unknown)</option>}
            {KEY_NAMES.flatMap((k, i) => [false, true].map(minor => <option key={`${k}${minor}`} value={`${i}:${minor ? 'm' : 'M'}`}>{keyLabel({ root: i, minor })}</option>))}
          </select>
          <span className="text-[11px] text-[#8F82A8]">{source}</span>
        </label>
        <div className="flex flex-col gap-2">
          <button onClick={() => answerKey(true)} className="min-h-11 px-3 py-2 rounded-md text-left text-white" style={{ background: C.accent }}>
            <span className="block text-sm font-bold">Set the project to {keyLabel(song, false)}</span>
            <span className="block text-[11px] opacity-90">The song keeps its own pitch. Everything with a key follows it.</span>
          </button>
          <button onClick={() => answerKey(false)} className="min-h-11 px-3 py-2 rounded-md text-left" style={toolStyle}>
            <span className="block text-sm font-bold">{pkey ? `Keep ${keyLabel(pkey, false)}` : 'Leave the project without a key'}</span>
            <span className="block text-[11px] text-[#A99DBF]">{pkey ? (sh ? `The song plays ${by} semitone${by > 1 ? 's' : ''} ${sh > 0 ? 'up' : 'down'} to fit.` : 'The song already fits it.') : 'Every track plays at its own pitch.'}</span>
          </button>
        </div>
      </div>
    );
  })();
  const tempoBox = (
    <div className={`pl-2.5 pr-1 ${compact ? 'h-11' : 'h-10'} shrink-0 rounded-md flex items-center gap-1 font-mono`} style={lcdStyle}>
      <label className="flex flex-col justify-center">
        <span className="text-[9px] leading-none opacity-70">tempo</span>
        <input type="number" inputMode="numeric" min={60} max={200} step={1} value={bpmText ?? bpm} aria-label="Tempo in BPM" title="Tempo. Drag (or swipe) up or down to change it, or type a number."
          onChange={e => { setBpmText(e.target.value); const n = Number(e.target.value); if (n >= 60 && n <= 200) setBpm(Math.round(n)); }}
          onBlur={() => setBpmText(null)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
          onPointerDown={e => { tempoDrag.current = { y: e.clientY, bpm, moved: false }; try { e.currentTarget.setPointerCapture(e.pointerId); } catch { } }}
          onPointerMove={e => {
            const d = tempoDrag.current; if (!d) return;
            const dy = d.y - e.clientY;
            if (!d.moved) { if (Math.abs(dy) < 6) return; d.moved = true; e.currentTarget.blur(); setBpmText(null); }
            const n = clamp(Math.round(d.bpm + dy / (e.shiftKey ? 12 : 4)), 60, 200);
            setBpm(n); setHint(`Tempo: ${n} BPM`);
          }}
          onPointerUp={() => { tempoDrag.current = null; }} onPointerCancel={() => { tempoDrag.current = null; }}
          className="w-11 bg-transparent text-lg leading-none font-bold tabular-nums mt-0.5 cursor-ns-resize touch-none" style={{ color: C.lcd }} />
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
        onChange={e => pickKey(e.target.value)}
        className="bg-transparent text-sm font-bold leading-none mt-0.5" style={{ color: C.lcd }}>
        <option value="">none</option>
        {projectKey != null && projectMinor == null && <option value={`${projectKey}`}>{KEY_NAMES[projectKey]}</option>}
        {KEY_NAMES.flatMap((k, i) => [false, true].map(minor => <option key={`${k}${minor}`} value={`${i}:${minor ? 'm' : 'M'}`}>{k}{minor ? 'm' : ''} {camelot(i, minor)}</option>))}
      </select>
    </label>
  );
  const songLength = (
    <label className="flex items-center gap-1.5 text-xs text-[#A99DBF]" title="Song length: how many bars the timeline holds">Song
      <select value={bars} onChange={e => setBars(Number(e.target.value))} className="h-9 px-1 rounded text-xs text-white" style={{ background: C.well, border: `1px solid ${C.line}` }} aria-label="Song length">
        {BAR_OPTIONS.map(b => <option key={b} value={b}>{b} bars</option>)}
      </select>
    </label>
  );
  const zoomBtn = `${compact ? 'w-10 h-10' : 'w-6 h-6'} shrink-0 rounded flex items-center justify-center text-[#A99DBF] hover:text-white hover:bg-[#251C37] disabled:opacity-40`;
  const zoom = (
    <div className="flex items-center gap-1 text-[#A99DBF]" role="group" aria-label="Zoom">
      <button onClick={() => zoomTo(ppb / 1.4)} disabled={ppb <= PPB_MIN} aria-label="Zoom out" title="Zoom out (the - key, or the mouse wheel over the song)" className={zoomBtn}><ZoomOut className="w-3.5 h-3.5" aria-hidden="true" /></button>
      <input type="range" min={PPB_MIN} max={PPB_MAX} value={Math.round(ppb)} onChange={e => zoomTo(Number(e.target.value))} aria-label="Timeline zoom" title="Zoom the timeline" className={`${compact ? 'w-28' : 'w-20'} accent-[#9D00FF]`} />
      <button onClick={() => zoomTo(ppb * 1.4)} disabled={ppb >= PPB_MAX} aria-label="Zoom in" title="Zoom in (the = key, or the mouse wheel over the song)" className={zoomBtn}><ZoomIn className="w-3.5 h-3.5" aria-hidden="true" /></button>
      <button onClick={fitSong} aria-label="Fit the whole song on screen" title="Fit the whole song on screen" className={`${compact ? 'h-10 px-3 text-xs' : 'h-6 px-1.5 text-[11px]'} shrink-0 rounded font-bold text-[#A99DBF] hover:text-white hover:bg-[#251C37]`}>Fit</button>
    </div>
  );
  const snapSelect = (
    <label className={`flex items-center gap-1.5 whitespace-nowrap text-[#A99DBF] ${compact ? 'text-xs' : 'text-[11px]'}`} title="The grid that audio and instrument clips move, stretch, cut and split on. Drum and chop clips stay on whole bars.">
      Snap
      <select value={snap} onChange={e => { const v = Number(e.target.value); setSnap(v); setHint(v === 1 ? 'Clips snap to whole bars.' : `Audio and instrument clips now snap to ${SNAPS.find(([x]) => x === v)?.[1].toLowerCase()} steps: cut, move and split them inside a bar.`); }} aria-label="Snap grid"
        className={`${compact ? 'h-10 px-2 text-xs' : 'h-6 px-1 text-[11px]'} rounded text-white`} style={{ background: C.panel, border: `1px solid ${C.line}` }}>
        {SNAPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
  // The radio tab on the right edge: the station, one press away, while the Studio has the page
  const onAir = radio && stationPlaying;
  const radioTab = (
    <button onClick={toggleRadio} aria-pressed={radio} data-radio-tab="" aria-label={radio ? 'Put the radio away' : 'Listen to Jersey Club Radio while you work'}
      title={radio ? 'Put the radio player away (it stops playing)' : 'Listen to Jersey Club Radio while you work: the player comes up at the bottom'}
      className={`fixed right-0 top-1/2 -translate-y-1/2 z-40 flex flex-col items-center justify-center rounded-l-xl text-white hover:brightness-110 active:translate-x-px focus-visible:outline focus-visible:outline-2 focus-visible:outline-white ${compact ? 'w-9 h-[124px] gap-2' : 'w-11 h-[164px] gap-2.5'}`}
      style={{ background: onAir ? '#0E1A17' : '#1B1428', borderWidth: '1px 0 1px 1px', borderStyle: 'solid', borderColor: onAir ? C.lcd : C.hot, boxShadow: onAir ? '0 0 20px rgba(62,230,176,0.35)' : '0 0 20px rgba(255,0,128,0.4)' }}>
      {onAir
        ? <span aria-hidden="true" className="flex items-end gap-[3px] h-3.5">{[0, 1, 2].map(i => <span key={i} className="jcs-bar w-[3px] h-3.5 rounded-sm" style={{ background: C.lcd, animationDelay: `${i * 0.15}s` }} />)}</span>
        : <span aria-hidden="true" className="w-2 h-2 rounded-full" style={{ background: C.hot, boxShadow: '0 0 8px #FF0080' }} />}
      <span className={`font-bold ${compact ? 'text-[10px]' : 'text-[11px]'}`} style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}>{onAir ? 'On air' : radio ? 'Radio' : 'Listen live'}</span>
      <Headphones className={compact ? 'w-3.5 h-3.5' : 'w-4 h-4'} aria-hidden="true" style={{ color: onAir ? C.lcd : C.hot }} />
    </button>
  );
  const trackView = (
    <TrackView bars={bars} ppb={ppb} tool={tool} bpm={bpm} beat={beat} tracks={tracks} kicks={kicks} patBars={patternBars(pattern)} barOptions={BAR_OPTIONS} setBars={setBars}
      selectedId={selectedId} onSelect={selectTrack} setEvents={setEvents} updateBeat={updateBeat} updateTrack={updateTrack} removeTrack={removeTrack}
      cursor={cursor} setCursor={goTo} snap={snap} onZoom={(by, x) => zoomTo(live.current.ppb * by, x)} heights={rowHts} setHeight={setRowHeight}
      marks={marks.filter(m => m.at < bars)} setMarks={putMarks} onAddMark={addMarker} onGroup={groupClips} onUngroup={ungroupClips} loopOn={loopOn}
      autoShown={autoShown} onShowAuto={showAuto} onToggleAuto={toggleAuto} setAuto={setAutoPts} region={region} setRegion={r => { setRegion(r); setLoopOn(true); }}
      onDropFiles={addFiles} onDropLoop={(id, bar) => { const l = LOOPS.find(x => x.id === id); if (l) addLoop(l, bar); }} onAddAudio={f => addFiles(f)}
      playheadRef={playheadRef} scrollRef={scrollRef} register={register} onHint={setHint}
      selection={selLive} onSelection={setSel} moveSelection={moveSelection} deleteSelection={deleteClip} multi={multi} recording={recording}
      onAddTrack={() => addBlankTrack()} onAddInst={(kind, fromId) => addInstTrack(kind, fromId ? tracks.find(t => t.id === fromId) : undefined)} onRecordNew={recordNew} onRecord={id => record(id)}
      onDuplicateTrack={duplicateTrack} onRenameTrack={renameTrack} onChopTrack={id => { const t = tracks.find(x => x.id === id); if (t) chopTrack(t); }} onDuplicateClip={duplicateClip}
      chops={chopKit ? { track: chops, steps: chopSteps, name: chopKit.name } : null} updateChops={updateChops} compact={compact} />
  );
  const panelBody = (tab: DockTab) => {
    if (tab === 'beat') return (
      <BeatEditor pattern={pattern} setPattern={fn => setPattern(fn)} checkpoint={checkpoint} setHint={setHint} compact={compact}
        selected={selectedLane} setSelected={setSelectedLane} step={playing ? step : -1} samples={samples}
        laneVol={laneVol} setLaneVol={x => { touch('lanes:vol'); setLaneVol(x); }} lanePan={lanePan} setLanePan={x => { touch('lanes:pan'); setLanePan(x); }} laneMute={laneMute} setLaneMute={x => { touch('lanes:mute'); setLaneMute(x); }} laneSolo={laneSolo} setLaneSolo={x => { touch('lanes:solo'); setLaneSolo(x); }}
        onAudition={audition} onLoadSound={loadLaneSound} onResetSound={resetLaneSound} onLoadPreset={loadPreset} onImportMidi={importMidi}
        onEq={openLaneEq} laneEqOn={Object.fromEntries(LANES.map(l => [l, eqActive(laneEq[l])]))}
        onResize={n => {
          if (n === patternBars(pattern)) return;
          const grew = n > patternBars(pattern);
          checkpoint(); setPattern(p => resizePattern(p, n));
          setHint(`The pattern is ${n} bar${n > 1 ? 's' : ''} long now${grew ? ': the new bars are a copy, so change them for variety' : ''}. The song is still ${bars} bars.`);
        }}
        controls={<>
          <div className="flex items-center gap-1.5">
            <Knob size={compact ? 30 : 24} value={swing} min={50} max={75} reset={50} onChange={v => setSwing(Math.round(v))} label="Swing" format={v => `${Math.round(v)}%`} onHint={setHint} />
            <span className="text-[10px] text-[#A99DBF] leading-tight">Swing<span className="block text-white font-mono">{swing}%</span></span>
          </div>
          <div className="flex items-center gap-1.5">
            <Knob size={compact ? 30 : 24} value={humanize} min={0} max={1} reset={0} onChange={setHumanize} label="Humanize" color={C.lcd} format={v => `${Math.round(v * 100)}%`} onHint={setHint} />
            <span className="text-[10px] text-[#A99DBF] leading-tight">Humanize<span className="block text-white font-mono">{Math.round(humanize * 100)}%</span></span>
          </div>
          <Toggle on={roll} onClick={() => setRoll(r => !r)} label="Kick roll at the end of the pattern" color={C.hot}>Roll</Toggle>
        </>} />
    );
    if (tab === 'chops') {
      const src = chopKit ? tracks.find(t => t.id === chopKit.srcId) : undefined;
      return (
        <ChopPanel kit={src ? chopKit : null} buffer={src?.buffer ?? null} srcBpm={src?.bpm ?? bpm} compact={compact} focusId={selectedId === 'chops' ? chopKit?.srcId ?? null : selTrack && !selTrack.inst ? selTrack.id : null}
          sources={tracks.filter(t => !t.inst).map(t => ({ id: t.id, name: t.name, bpm: t.bpm, buffer: t.buffer }))}
          steps={chopSteps} setSteps={setChopSteps} checkpoint={checkpoint} step={playing && chopKit ? chopStep : -1}
          selected={chopSel} setSelected={setChopSel} padRec={padRec} setPadRec={setPadRec} snap={padSnap} setSnap={setPadSnap} playing={playing}
          registerPad={(i, el) => { padEls.current[i] = el; }} onPad={hitPad}
          onChop={(id, mode, count, win) => { const t = tracks.find(x => x.id === id); if (t) makeChops(t.id, t.buffer, t.bpm, t.name, mode, count, win); }}
          setKit={fn => setChopKit(k => (k ? fn(k) : k))} onDropFiles={chopFiles} onHint={setHint} />
      );
    }
    if (tab === 'sounds') return (
      <SoundBrowser loops={LOOPS} patterns={MIDI_PATTERNS} previewId={previewId} bpm={bpm} playing={playing} busy={!!busy} compact={compact}
        onPreview={togglePreview} onAdd={l => addLoop(l)} onAddKit={addKit} onLoadPattern={loadMidiPattern} onImportMidi={importMidi} />
    );
    if (tab === 'mixer') return (
      <Mixer strips={strips} master={master} setMaster={x => { touch('master:vol'); setMaster(x); }} masterEq={masterEq} setMasterEq={x => { touch('master:eq'); setMasterEq(x); }}
        register={register} onHint={setHint} compact={compact} tab={fxTab} setTab={setFxTab} showMaster={fxMaster} setShowMaster={setFxMaster}
        selectedId={selectedId} onSelect={id => { setFxMaster(false); setSelectedId(id); }} spectrum={readSpectrum} listen={eqListen} setListen={setEqListenState}
        drums={LANES.map(l => ({ lane: l, name: LANE_LABEL[l], color: LANE_COLOR[l], eq: eqOf(laneEq[l]), set: (eq: Eq) => setLaneEqOf(l, eq) }))} drum={fxDrum} setDrum={setFxDrum}
        sources={[{ id: 'kick', name: 'Kick drum' }, { id: 'beat', name: 'Beat (all drums)' }, ...(chopKit ? [{ id: 'chops', name: 'Chops' }] : []), ...tracks.map(t => ({ id: t.id, name: t.name }))]} />
    );
    if (selTrack?.inst) {
      const id = selTrack.id;
      return (
        <PianoRoll key={id} track={selTrack} update={p => updateInst(id, p)} mark={kind => (kind === 'step' ? checkpoint() : touch(`${id}:inst`))} compact={compact}
          projectKey={projectKey} projectMinor={projectMinor} playing={playing} getPos={heardPos} onHint={setHint}
          sources={tracks.filter(t => !t.inst && !t.blank).map(t => ({ id: t.id, name: t.name, root: t.root }))}
          play={(n, vel, dur) => playNote(id, n, vel, dur)} rename={nm => updateTrack(id, { name: nm })} />
      );
    }
    const clipEv = clip && selTrack && clip.id === selTrack.id ? selTrack.events.find(e => e.start === clip.start) ?? null : null;
    return (
      <ClipPanel track={selTrack} bpm={bpm} projectKey={projectKey} projectMinor={projectMinor} update={p => selTrack && updateTrack(selTrack.id, p)} compact={compact}
        clip={clipEv} clipCount={audioSel.length} updateClip={updateClips}
        onRemove={() => selTrack && removeTrack(selTrack.id)} onExportAcid={() => selTrack && exportAcid(selTrack)} onChop={() => selTrack && chopTrack(selTrack)} />
    );
  };
  const views: ['song' | DockTab, string, typeof Drum][] = [['song', 'Song', ListMusic], ['beat', 'Beat', Drum], ['chops', 'Chops', Scissors], ['sounds', 'Sounds', Library], ['mixer', 'Mixer', SlidersVertical], ['clip', 'Clip', AudioWaveform]];

  const compactFrame = (
    <div className={`relative rounded-xl overflow-hidden flex flex-col text-[#ECE6F7] min-h-[500px] ${radio ? 'h-[calc(100dvh-204px)] md:h-[calc(100dvh-2rem-78px)]' : 'h-[calc(100dvh-56px)] md:h-[calc(100dvh-2rem)]'}`} style={{ background: C.frame, border: `1px solid ${C.line}` }}>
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

      {keyCard}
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
          <div className="flex flex-wrap items-center gap-3">{songLength}{snapSelect}</div>
          {zoom}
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
            {toolButton('select', 'Move', 'V', MousePointer2)}{toolButton('draw', 'Draw', 'D', Pencil)}{toolButton('erase', 'Erase', 'E', Eraser)}{toolButton('hand', 'Hand', 'H', Hand, 'Hand: drag the view around')}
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
              {id === 'clip' && selTrack?.inst ? 'Keys' : label}
            </button>
          );
        })}
      </nav>
    </div>
  );

  const fullFrame = (
    <div className="overflow-x-auto rounded-xl" style={{ border: `1px solid ${C.line}`, boxShadow: '0 20px 60px rgba(0,0,0,0.5)' }}>
      <div className="relative flex flex-col text-[#ECE6F7]" style={{ height: `max(640px, calc(100dvh - 2.5rem${radio ? ' - 78px' : ''}))`, background: C.frame }}>
        {keyCard}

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
            {toolButton('draw', 'Draw', 'D', Pencil)}{toolButton('select', 'Select and move', 'V', MousePointer2)}{toolButton('erase', 'Erase', 'E', Eraser)}{toolButton('hand', 'Hand', 'H', Hand, 'Hand: drag the view around. The middle mouse button does the same with any tool')}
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
                <span className="truncate">{id === 'clip' && selTrack?.inst ? 'Piano roll' : label}{id === 'clip' && selTrack ? `: ${selTrack.name}` : ''}</span>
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
          {snapSelect}
          {zoom}
        </div>
      </div>
    </div>
  );

  return (
    <div ref={wrapRef} data-studio-root="" className="w-full max-w-[1600px] mx-auto pb-10 flex flex-col gap-5">
      {/* The radio's player bar is put away while the Studio is open, and the room it kept is given back */}
      <style>{STUDIO_PAGE_CSS}</style>
      {radioTab}
      <input ref={openInput} type="file" accept={`${PROJECT_EXT},application/zip,application/octet-stream`} className="sr-only" tabIndex={-1} aria-hidden="true" data-project-open=""
        onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) loadProjectFile(f, null); }} />
      {compact ? compactFrame : fullFrame}

      <section className="px-4 md:px-1 grid gap-5 md:grid-cols-3 text-sm text-[#C9BFDB] leading-relaxed">
        <div>
          <h2 className="text-base font-black text-white mb-1">Chop it, flip it, paint it</h2>
          <p className="mb-2">Drop an acapella on the Chops tab: it’s sliced where each word starts, laid onto 16 pads with a Jersey stutter pattern, and ready to play from your keyboard.</p>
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
        <div className="px-4 md:px-1">
          <h2 id="studio-onair" className="text-xl font-black text-white" style={{ textWrap: 'balance' }}>Finished a beat? Get it on the station.</h2>
          <p className="text-sm text-[#C9BFDB] leading-relaxed mt-2">Export the WAV, put it on SoundCloud, and send us the link. We listen to every track for rotation, and anything that plays credits you as the producer.</p>
        </div>
        <SubmitTrackCard />
      </section>
    </div>
  );
}
