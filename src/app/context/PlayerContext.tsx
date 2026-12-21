import React, { createContext, useContext, useState, useRef, useEffect, useCallback, useMemo } from 'react';
// @refresh reset
import { useLocation } from 'react-router';
import { projectId, publicAnonKey } from '../../../utils/supabase/info';
import { toast } from 'sonner';
import { decodeHtmlEntities } from '../utils/decodeHtmlEntities';
import { getMaxResThumbnail } from '../utils/getMaxResThumbnail';

import { sanitizeTrack } from '../utils/sanitizeTrack';
import {
  LEAD_IN, OVERLAP, TOTAL as CROSSFADE_TOTAL, UI_SWITCH_AT as UI_SWITCH_POINT, MIN_TRACK_FOR_XFADE,
  BASS_SHELF_HZ, NEUTRAL_HP_HZ, MID_FREQ_HZ, ECHO_DELAY_S, ECHO_FEEDBACK,
  outGainAt, inGainAt, outHighpassAt, inHighpassAt, outMidDbAt, outEchoSendAt, lowshelfDbAt, sampleCurve,
  isQuietTail, shouldStartEarly,
} from '../lib/eqMix';
import { addRecent, recentIds, parseRecent, pickNextIndex, RECENT_MAX, type RecentPlays } from '../lib/recentPlays';

const RECENT_KEY = 'jcr-recent-plays';
const MAX_FAIL_STREAK = 5;        // tracks failing back to back before the player stops skipping
const RETRY_AFTER_MS = 60_000;    // then it waits this long and tries again
const loadRecent = (): RecentPlays => { try { return parseRecent(localStorage.getItem(RECENT_KEY)); } catch { return []; } };
const saveRecent = (list: RecentPlays) => { try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch { } };

/** A tenth of a second of silence, used to unlock an idle <audio> element on mobile Safari */
let silentUrl = '';
function silentWavUrl() {
  if (silentUrl) return silentUrl;
  const n = 800; // 0.1 s, 8 kHz, 8-bit mono
  const buf = new ArrayBuffer(44 + n);
  const v = new DataView(buf);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
  str(36, 'data'); v.setUint32(40, n, true);
  new Uint8Array(buf, 44).fill(128);
  return (silentUrl = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' })));
}
const isSilentClip = (audio: HTMLAudioElement) => !!silentUrl && audio.src === silentUrl;

declare global {
  interface Window {
    YT: any;
    onYouTubeIframeAPIReady: () => void;
    SC: any;
  }
}

export interface Track {
  id: { videoId: string };
  snippet: {
    title: string;
    channelTitle: string;
    description: string;
    publishedAt: string;
    thumbnails: {
      default: { url: string };
      medium: { url: string };
      high: { url: string };
    };
  };
  source?: 'youtube' | 'soundcloud';
  soundcloudUrl?: string;
}

interface PlayerContextType {
  tracks: Track[];
  newReleases: Track[];
  currentTrack: Track | null;
  currentIndex: number;
  isPlaying: boolean;
  isShuffle: boolean;
  isRepeat: boolean;
  volume: number;
  isLoading: boolean;
  isRefreshing: boolean;
  isFetchingMore: boolean;
  playerReady: boolean;
  isRadioMode: boolean;
  listenerCount: number;
  totalVisitors: number;
  playTrack: (track: Track, trackList?: Track[]) => void;
  togglePlay: () => void;
  nextTrack: () => void;
  prevTrack: () => void;
  toggleShuffle: () => void;
  toggleRepeat: () => void;
  setVolume: (v: number) => void;
  seekTo: (t: number) => void;
  refreshTracks: () => Promise<void>;
  searchTracks: (q: string) => Promise<Track[]>;
  backToLive: () => void;
}

// ── Separate lightweight context for progress/duration only ─────────────────
// Isolated so that 400ms progress ticks don't re-render the entire page tree.
interface PlayerProgressContextType {
  progress: number;
  duration: number;
}

// Default stub so components survive brief provider absence during HMR / React Refresh
const NOOP = () => { };
const NOOP_ASYNC = async () => { };
const NOOP_SEARCH = async (): Promise<Track[]> => [];
const DEFAULT_PLAYER: PlayerContextType = {
  tracks: [], newReleases: [], currentTrack: null, currentIndex: 0,
  isPlaying: false, isShuffle: false, isRepeat: false, volume: 80,
  isLoading: true, isRefreshing: false, isFetchingMore: false, playerReady: false,
  isRadioMode: false,
  listenerCount: 1,
  totalVisitors: 0,
  playTrack: NOOP as any, togglePlay: NOOP, nextTrack: NOOP, prevTrack: NOOP,
  toggleShuffle: NOOP, toggleRepeat: NOOP, setVolume: NOOP, seekTo: NOOP,
  refreshTracks: NOOP_ASYNC, searchTracks: NOOP_SEARCH,
  backToLive: NOOP,
};

const PlayerContext = createContext<PlayerContextType>(DEFAULT_PLAYER);
const PlayerProgressContext = createContext<PlayerProgressContextType>({ progress: 0, duration: 0 });

export function usePlayer() {
  return useContext(PlayerContext);
}

/** Subscribe ONLY to progress/duration — use in Player bar to avoid full-page re-renders */
export function usePlayerProgress() {
  return useContext(PlayerProgressContext);
}

const BASE = `https://${projectId}.supabase.co/functions/v1/make-server-715f71b9`;
const HEADERS = { Authorization: `Bearer ${publicAnonKey}` };

/** The newest tracks by release date, used when the server has no new releases to show */
const NEW_RELEASES_MAX = 30;
function newestTracks(list: Track[]): Track[] {
  const time = (t: Track) => Date.parse(t.snippet?.publishedAt || '') || 0;
  return list.filter(t => time(t) > 0).sort((a, b) => time(b) - time(a)).slice(0, NEW_RELEASES_MAX);
}

// ─── DJ Crossfade ────────────────────────────────────────────────────────────
// Two-phase crossfade (solo fade-out, then overlap blend). Timing and curves live in
// ../lib/eqMix. Native decks get the EQ Mix (Rise + bass swap) scheduled on the audio
// clock; widget/YouTube decks are stepped by a timer every CROSSFADE_TICK ms.
const CROSSFADE_TICK = 30;        // ms between timer steps

const FETCH_MORE_THRESHOLD = 8;

// ─── Utility: location + guest ID + play reporting (unchanged) ───────────────
let cachedLocation: { city: string; country: string; lat: number | null; lon: number | null } | null = null;
async function getLocation() {
  if (cachedLocation) return cachedLocation;
  try {
    const res = await fetch('https://ipapi.co/json/', { signal: AbortSignal.timeout(4000) });
    const data = await res.json();
    cachedLocation = {
      city: data.city || 'Unknown',
      country: data.country_name || data.country || 'Unknown',
      lat: data.latitude ?? null,
      lon: data.longitude ?? null,
    };
  } catch {
    cachedLocation = { city: 'Unknown', country: 'Unknown', lat: null, lon: null };
  }
  return cachedLocation;
}

function getGuestIdSync(): string {
  try {
    const stored = localStorage.getItem('jc_guest_profile_v1');
    if (stored) return JSON.parse(stored).id || 'Unknown';
  } catch { }
  try {
    const fp = localStorage.getItem('jc_fp_v2');
    if (fp) return fp;
  } catch { }
  return 'Unknown';
}

async function reportPlay(track: Track) {
  try {
    const loc = await getLocation();
    const guestId = getGuestIdSync();
    const thumb = track.source === 'soundcloud'
      ? (track.snippet.thumbnails.medium?.url || track.snippet.thumbnails.default?.url || '')
      : getMaxResThumbnail(track.id.videoId);
    await fetch(`${BASE}/plays/track`, {
      method: 'POST',
      headers: { ...HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        videoId: track.id.videoId,
        title: track.snippet.title,
        channelTitle: track.snippet.channelTitle,
        thumbnail: thumb,
        guestId,
        city: loc.city,
        country: loc.country,
        lat: loc.lat,
        lon: loc.lon,
      }),
    });
  } catch (e) {
    console.log('[Player] reportPlay error (non-critical):', e);
  }
}

// ─── Types for dual-deck architecture ────────────────────────────────────────
type DeckId = 'A' | 'B';
type Engine = 'youtube' | 'soundcloud';

export function PlayerProvider({ children }: { children: React.ReactNode }) {
  // ─── Public state ────────────────────────────────────────────────────────
  const [tracks, setTracks] = useState<Track[]>([]);
  const [newReleases, setNewReleases] = useState<Track[]>([]);
  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isShuffle, setIsShuffle] = useState(false);
  const [isRepeat, setIsRepeat] = useState(false);
  const [volume, setVolumeState] = useState(80);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isFetchingMore, setIsFetchingMore] = useState(false);
  const [playerReady, setPlayerReady] = useState(false);
  const [isRadioMode, setIsRadioMode] = useState(false);
  const [listenerCount, setListenerCount] = useState(1);
  const [totalVisitors, setTotalVisitors] = useState(0);

  const location = useLocation();

  // ─── Radio sync refs ────────────────────────────────────────────────────
  const radioModeRef = useRef(false);
  const lastDurationReportRef = useRef<string>(''); // videoId of last reported duration
  const personalModeStartRef = useRef<number>(0);   // timestamp when user entered personal mode
  const reminderShownRef = useRef(false);        // only show toast once per personal session

  // ─── Dual-deck refs ──────────────────────────────────────────────────────
  // YouTube players
  const ytPlayerA = useRef<any>(null);
  const ytPlayerB = useRef<any>(null);
  const ytReadyA = useRef(false);
  const ytReadyB = useRef(false);

  // SoundCloud widgets (kept as fallback when native audio stream URL fails)
  const scWidgetA = useRef<any>(null);
  const scWidgetB = useRef<any>(null);
  const scIframeA = useRef<HTMLIFrameElement | null>(null);
  const scIframeB = useRef<HTMLIFrameElement | null>(null);
  const scReadyA = useRef(false);
  const scReadyB = useRef(false);

  // Web Audio API — normalization chain
  const audioCtxRef = useRef<AudioContext | null>(null);
  const compressorRef = useRef<DynamicsCompressorNode | null>(null);
  const makeupGainRef = useRef<GainNode | null>(null);
  // Native <audio> elements — primary SC playback path (enables Web Audio API access)
  const scAudioA = useRef<HTMLAudioElement | null>(null);
  const scAudioB = useRef<HTMLAudioElement | null>(null);
  const scSourceA = useRef<MediaElementAudioSourceNode | null>(null);
  const scSourceB = useRef<MediaElementAudioSourceNode | null>(null);
  const deckGainA = useRef<GainNode | null>(null);
  const deckGainB = useRef<GainNode | null>(null);
  // Per-deck mode: 'native' uses Web Audio API; 'widget' falls back to SC Widget
  const deckModeA = useRef<'native' | 'widget'>('native');
  const deckModeB = useRef<'native' | 'widget'>('native');
  // SC loads are async (stream URL fetch / widget load). Track per-deck load state so a
  // play request made mid-load is honoured once the load lands, and stale loads are dropped.
  const deckLoadSeqRef = useRef<Record<DeckId, number>>({ A: 0, B: 0 });
  const deckReadyRef = useRef<Record<DeckId, boolean>>({ A: false, B: false });
  const deckWantsPlayRef = useRef<Record<DeckId, boolean>>({ A: false, B: false });
  // Tracks SoundCloud won't stream outside soundcloud.com (label-restricted); skipped in rotation
  const unplayableRef = useRef<Set<string>>(new Set());
  const onUnplayableRef = useRef<(deck: DeckId, track: Track) => void>(() => { });
  // Mobile Safari only lets an <audio> element play once a tap has started it ("unlocked").
  // A deck counts as unlocked after it has played anything. Idle decks are unlocked on the
  // visitor's taps; if a deck is still blocked when a mix reaches it, the song moves to the
  // deck that can play (see onPlayBlockedRef) instead of leaving the station silent.
  const deckUnlockedRef = useRef<Record<DeckId, boolean>>({ A: false, B: false });
  const onPlayBlockedRef = useRef<(deck: DeckId) => void>(() => { });
  // Circuit breaker: tracks that failed in a row with nothing playing in between. If many
  // fail back to back the problem is the source (e.g. SoundCloud changed something), not
  // the tracks, so stop skipping (which flickered through every title) and retry later.
  const failStreakRef = useRef(0);
  const onTrackPlayingRef = useRef<() => void>(() => { });
  const requestEmbedsRef = useRef<() => void>(() => { });
  const reportPlayerIssueRef = useRef<(kind: string) => void>(() => { });
  const mixBlockedRef = useRef(false);
  // The track a mix started from, to restore the UI if the mix is called off late
  const mixFromRef = useRef<{ track: Track; index: number } | null>(null);
  // Songs this listener recently finished (persisted), so the next pick never repeats one.
  // Capped at half the playlist so a short list never runs out of choices.
  const recentRef = useRef<RecentPlays>(loadRecent());
  // Latest station clock (radio mode polls it), so live listeners who drift rejoin the station's song
  const stationRef = useRef<{ videoId: string; startedAt: number; durationSec: number } | null>(null);
  const avoidIds = (playlistLength: number) => recentIds(recentRef.current, Math.min(RECENT_MAX, Math.floor(playlistLength / 2)));
  /**
   * If this live listener is on a different song than the station, the station's song and the
   * point to start it at (it begins playing LEAD_IN seconds from now). Null when in step, when
   * the station is behind this listener (its song was just heard), or when its song is nearly over.
   */
  const stationJoinTarget = (playlist: Track[]): { index: number; offset: number } | null => {
    const s = stationRef.current;
    if (!s?.videoId || s.videoId === currentTrackRef.current?.id.videoId) return null;
    if (avoidIds(playlist.length).has(s.videoId) || unplayableRef.current.has(s.videoId)) return null;
    const index = playlist.findIndex(t => t.id.videoId === s.videoId);
    if (index < 0) return null;
    const offset = Math.max(0, (Date.now() - s.startedAt) / 1000 + LEAD_IN);
    // Unknown length: only join early in the song, so the start point can't be past its end
    const maxOffset = s.durationSec > 0 ? s.durationSec - CROSSFADE_TOTAL - 20 : 60;
    if (offset > maxOffset) return null;
    return { index, offset };
  };
  // EQ Mix per-deck FX (native decks): highpass (Rise) → lowshelf (bass swap) → analyser (level)
  const deckFxRef = useRef<Partial<Record<DeckId, { hp: BiquadFilterNode; ls: BiquadFilterNode; mid: BiquadFilterNode; echo: GainNode; an: AnalyserNode }>>>({});
  // Which decks' gain/FX are currently driven by audio-clock automation (not the timer)
  const mixScheduledRef = useRef<Record<DeckId, boolean>>({ A: false, B: false });
  // Level history of the live deck, for detecting a quiet ending (fade-out / silent tail)
  const levelRef = useRef<{ forId: string; sum: number; count: number; recent: number[] }>({ forId: '', sum: 0, count: 0, recent: [] });
  // Dev-only hook for the browser test (tests/e2e/eq-mix.mjs); stripped from production builds
  if (import.meta.env.DEV) (window as any).__jcMix = {
    fx: deckFxRef.current, scheduled: mixScheduledRef.current,
    gain: (k: DeckId) => (k === 'A' ? deckGainA : deckGainB).current?.gain.value,
  };

  // Which deck is currently the "live" deck the listener hears at full volume
  const activeDeckRef = useRef<DeckId>('A');
  // What engine each deck is currently using
  const deckEngineA = useRef<Engine>('youtube');
  const deckEngineB = useRef<Engine>('youtube');

  // ─── Crossfade state ─────────────────────────────────────────────────────
  const isCrossfadingRef = useRef(false);
  const crossfadeTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const crossfadeStartRef = useRef(0);       // Date.now() when crossfade began
  const incomingDeckRef = useRef<DeckId>('B');
  const incomingStartedRef = useRef(false);    // has incoming deck begun playing?
  const uiSwitchedRef = useRef(false);    // has "now playing" UI flipped to incoming?
  const pendingTrackRef = useRef<{ track: Track; index: number } | null>(null);

  // ─── Shared refs (same as before) ────────────────────────────────────────
  const playlistRef = useRef<Track[]>([]);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const currentIndexRef = useRef(0);
  const currentTrackRef = useRef<Track | null>(null);
  const isShuffleRef = useRef(false);
  const isRepeatRef = useRef(false);
  const isPlayingRef = useRef(false);
  const isFetchingMoreRef = useRef(false);
  const masterVolumeRef = useRef(80);
  const progressTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const durationRef = useRef(0);

  // Keep refs in sync
  useEffect(() => { isShuffleRef.current = isShuffle; }, [isShuffle]);
  useEffect(() => { isRepeatRef.current = isRepeat; }, [isRepeat]);
  useEffect(() => { isPlayingRef.current = isPlaying; }, [isPlaying]);
  useEffect(() => { currentTrackRef.current = currentTrack; }, [currentTrack]);
  // When the song changes, the one before it counts as just played
  const prevTrackIdRef = useRef<string | null>(null);
  useEffect(() => {
    const id = currentTrack?.id.videoId ?? null;
    const prev = prevTrackIdRef.current;
    if (prev && prev !== id) { recentRef.current = addRecent(recentRef.current, prev); saveRecent(recentRef.current); }
    prevTrackIdRef.current = id;
  }, [currentTrack?.id.videoId]);
  useEffect(() => { durationRef.current = duration; }, [duration]);

  // ── Progress ref — lets prevTrack read current position without being in
  //    its useCallback dependency array (avoids 400ms context churn)
  const progressRef = useRef(0);
  useEffect(() => { progressRef.current = progress; }, [progress]);

  // ─── Deck helpers ────────────────────────────────────────────────────────
  const getYtPlayer = (deck: DeckId) => deck === 'A' ? ytPlayerA.current : ytPlayerB.current;
  const getScWidget = (deck: DeckId) => deck === 'A' ? scWidgetA.current : scWidgetB.current;
  const getDeckEngine = (deck: DeckId) => deck === 'A' ? deckEngineA : deckEngineB;
  const otherDeck = (deck: DeckId): DeckId => deck === 'A' ? 'B' : 'A';

  /** Safely get an SC widget only if its iframe is still connected and ready */
  const getSafeSc = (deck: DeckId): any | null => {
    const widget = getScWidget(deck);
    if (!widget) return null;
    const iframe = deck === 'A' ? scIframeA.current : scIframeB.current;
    // The SC API uses postMessage internally — if contentWindow is null, it crashes
    if (!iframe || !iframe.contentWindow) return null;
    return widget;
  };

  /**
   * Point a deck's <audio> at a stream. Plain MP3 URLs go straight in. HLS (chunked) streams
   * play natively where supported (Safari, iOS) and through hls.js elsewhere; both keep the
   * same <audio> element, so the Web Audio chain (EQ Mix, normalization) is unchanged.
   */
  const hlsRef = useRef<Partial<Record<DeckId, { destroy: () => void }>>>({});
  // A seek requested before the deck's stream was attached (see seekDeck)
  const pendingSeekRef = useRef<Partial<Record<DeckId, number>>>({});
  const attachStream = async (deck: DeckId, audio: HTMLAudioElement, url: string, isHls: boolean, onFail: () => void) => {
    hlsRef.current[deck]?.destroy();
    delete hlsRef.current[deck];
    if (!isHls) { audio.src = url; return; }
    // hls.js first: Chrome's built-in HLS plays, but its audio comes out silent through Web
    // Audio. Built-in HLS only where hls.js can't run (older iPhones without MediaSource).
    const { default: Hls } = await import('hls.js');
    if (!Hls.isSupported()) {
      if (audio.canPlayType('application/vnd.apple.mpegurl')) { audio.src = url; return; }
      throw new Error('HLS not supported in this browser');
    }
    const hls = new Hls({ enableWorker: true, maxBufferLength: 30 });
    hls.on(Hls.Events.ERROR, (_e, d) => {
      if (!d.fatal) return;
      console.warn(`[SC Native] HLS error on Deck ${deck}: ${d.details}`);
      if (d.type === Hls.ErrorTypes.MEDIA_ERROR) { hls.recoverMediaError(); return; }
      hls.destroy();
      if (hlsRef.current[deck] === hls) delete hlsRef.current[deck];
      onFail();
    });
    hls.loadSource(url);
    hls.attachMedia(audio);
    hlsRef.current[deck] = hls;
  };

  /** A native deck's play() was rejected. NotAllowedError = the browser blocked it (no tap yet) */
  const onNativePlayError = (deck: DeckId, e: unknown) => {
    if ((e as DOMException)?.name === 'NotAllowedError') onPlayBlockedRef.current(deck);
    else console.warn('[SC Native] play error:', e);
  };

  /** Cancel any EQ Mix automation on a deck and return its filters to neutral */
  const resetDeckFx = useCallback((deck: DeckId) => {
    mixScheduledRef.current[deck] = false;
    const fx = deckFxRef.current[deck];
    if (!fx) return;
    fx.hp.frequency.cancelScheduledValues(0);
    fx.hp.frequency.value = NEUTRAL_HP_HZ;
    fx.ls.gain.cancelScheduledValues(0);
    fx.ls.gain.value = 0;
    fx.mid.gain.cancelScheduledValues(0);
    fx.mid.gain.value = 0;
    // Stop feeding the echo; whatever is already in the delay line decays naturally
    fx.echo.gain.cancelScheduledValues(0);
    fx.echo.gain.value = 0;
  }, []);

  /** Set volume on a specific deck (routes to the correct engine + audio mode) */
  const setDeckVolume = useCallback((deck: DeckId, vol: number) => {
    const engine = getDeckEngine(deck).current;
    const clampedVol = Math.max(0, Math.min(100, vol));
    if (engine === 'youtube') {
      try { getYtPlayer(deck)?.setVolume(Math.round(clampedVol)); } catch { }
    } else {
      const mode = deck === 'A' ? deckModeA.current : deckModeB.current;
      if (mode === 'native') {
        const gain = deck === 'A' ? deckGainA.current : deckGainB.current;
        // An explicit volume overrides any scheduled EQ Mix gain curve
        if (gain) { gain.gain.cancelScheduledValues(0); gain.gain.value = clampedVol / 100; }
      } else {
        try { getSafeSc(deck)?.setVolume(Math.round(clampedVol)); } catch { }
      }
    }
  }, []);

  /** Pause a specific deck entirely */
  const pauseDeck = useCallback((deck: DeckId) => {
    deckWantsPlayRef.current[deck] = false;
    const engine = getDeckEngine(deck).current;
    if (engine === 'youtube') {
      try { getYtPlayer(deck)?.pauseVideo(); } catch { }
    } else {
      const mode = deck === 'A' ? deckModeA.current : deckModeB.current;
      if (mode === 'native') {
        try { (deck === 'A' ? scAudioA : scAudioB).current?.pause(); } catch { }
      } else {
        try { getSafeSc(deck)?.pause(); } catch { }
      }
    }
  }, []);

  /** Hard-stop a deck — unlike pause, this fully unloads/stops audio to prevent leaks */
  const stopDeck = useCallback((deck: DeckId) => {
    deckWantsPlayRef.current[deck] = false;
    // YouTube: stopVideo is more aggressive than pauseVideo — prevents auto-resume
    try { getYtPlayer(deck)?.stopVideo(); } catch { }
    try { getYtPlayer(deck)?.setVolume(0); } catch { }
    // SoundCloud: stop via whichever mode the deck is using
    const mode = deck === 'A' ? deckModeA.current : deckModeB.current;
    if (mode === 'native') {
      const audio = deck === 'A' ? scAudioA.current : scAudioB.current;
      const gain = deck === 'A' ? deckGainA.current : deckGainB.current;
      try { audio?.pause(); if (audio) audio.currentTime = 0; } catch { }
      if (gain) { gain.gain.cancelScheduledValues(0); gain.gain.value = 0; }
      resetDeckFx(deck);
    } else {
      try { getSafeSc(deck)?.pause(); } catch { }
      try { getSafeSc(deck)?.setVolume(0); } catch { }
    }
  }, [resetDeckFx]);

  /** Is this deck playing through native <audio> + Web Audio (so EQ Mix can drive it)? */
  const isNativeDeck = (deck: DeckId) =>
    getDeckEngine(deck).current === 'soundcloud' &&
    (deck === 'A' ? deckModeA.current : deckModeB.current) === 'native' &&
    !!(deck === 'A' ? deckGainA.current : deckGainB.current) && !!deckFxRef.current[deck];

  /**
   * Schedule the EQ Mix (gain curves, Rise, bass swap) on the audio clock from `from`
   * seconds into the transition to the end. Only native decks are scheduled; returns
   * which decks were, so the timer keeps stepping the others (widget fallback).
   */
  const scheduleEqMix = useCallback((outDeck: DeckId, inDeck: DeckId, from: number) => {
    const ctx = audioCtxRef.current;
    if (!ctx) return;
    const now = ctx.currentTime;
    const dur = Math.max(0.05, CROSSFADE_TOTAL - from);
    const points = Math.max(2, Math.round(dur * 30));
    const master = masterVolumeRef.current / 100;
    const apply = (param: AudioParam, curve: Float32Array) => {
      param.cancelScheduledValues(0);
      param.setValueCurveAtTime(curve, now, dur);
    };
    for (const [deck, role] of [[outDeck, 'out'], [inDeck, 'in']] as const) {
      if (!isNativeDeck(deck)) { mixScheduledRef.current[deck] = false; continue; }
      const gain = (deck === 'A' ? deckGainA.current : deckGainB.current)!;
      const fx = deckFxRef.current[deck]!;
      apply(gain.gain, sampleCurve(role === 'out' ? outGainAt : inGainAt, from, points, master));
      apply(fx.ls.gain, sampleCurve(t => lowshelfDbAt(role, t), from, points));
      apply(fx.hp.frequency, sampleCurve(role === 'out' ? outHighpassAt : inHighpassAt, from, points));
      if (role === 'out') {
        apply(fx.mid.gain, sampleCurve(outMidDbAt, from, points));
        apply(fx.echo.gain, sampleCurve(outEchoSendAt, from, points));
      }
      mixScheduledRef.current[deck] = true;
    }
  }, []);

  /** Start a deck via whichever engine + SC mode it is using. If its SC load is still
   *  in flight, playback starts as soon as the load lands (see loadOnDeck). */
  const playDeck = useCallback((deck: DeckId) => {
    if (getDeckEngine(deck).current === 'youtube') {
      try { getYtPlayer(deck)?.playVideo(); } catch { }
      return;
    }
    deckWantsPlayRef.current[deck] = true;
    if (!deckReadyRef.current[deck]) return;
    const mode = deck === 'A' ? deckModeA.current : deckModeB.current;
    if (mode === 'native') {
      if (audioCtxRef.current?.state === 'suspended') audioCtxRef.current.resume();
      (deck === 'A' ? scAudioA : scAudioB).current?.play().catch(e => onNativePlayError(deck, e));
    } else {
      try { getSafeSc(deck)?.play(); } catch { }
    }
  }, []);

  /** Seek a deck to `sec` via whichever engine + SC mode it is using */
  const seekDeck = useCallback((deck: DeckId, sec: number) => {
    if (getDeckEngine(deck).current === 'youtube') {
      try { getYtPlayer(deck)?.seekTo(sec, true); } catch { }
      return;
    }
    const mode = deck === 'A' ? deckModeA.current : deckModeB.current;
    if (mode === 'native') {
      const audio = deck === 'A' ? scAudioA.current : scAudioB.current;
      if (!audio) return;
      if (deckReadyRef.current[deck] && audio.readyState >= 1) audio.currentTime = sec;
      // Stream not attached yet: loadOnDeck applies it once the real stream's metadata loads
      // (a 'loadedmetadata' listener here could fire for the silent unlock clip instead)
      else if (!deckReadyRef.current[deck]) pendingSeekRef.current[deck] = sec;
      else audio.addEventListener('loadedmetadata', () => { audio.currentTime = sec; }, { once: true });
    } else {
      try { getSafeSc(deck)?.seekTo(sec * 1000); } catch { }
    }
  }, []);

  /** Silence whichever deck is NOT the active one — call after any transition */
  const silenceInactiveDeck = useCallback(() => {
    const inactive = otherDeck(activeDeckRef.current);
    stopDeck(inactive);
  }, [stopDeck]);

  /** Get current playback position (seconds) from a deck */
  const getDeckProgress = useCallback((deck: DeckId): number => {
    const engine = getDeckEngine(deck).current;
    if (engine === 'youtube') {
      try { return getYtPlayer(deck)?.getCurrentTime?.() || 0; } catch { return 0; }
    }
    // SC progress is polled async — we'll handle it in the unified timer
    return 0;
  }, []);

  /** Get duration from a deck */
  const getDeckDuration = useCallback((deck: DeckId): number => {
    const engine = getDeckEngine(deck).current;
    if (engine === 'youtube') {
      try { return getYtPlayer(deck)?.getDuration?.() || 0; } catch { return 0; }
    }
    return 0;
  }, []);

  /** Load a track onto a specific deck (does NOT auto-swap the active deck) */
  const loadOnDeck = useCallback((deck: DeckId, track: Track, autoPlay: boolean, vol: number) => {
    const isSC = track.source === 'soundcloud';
    const engineRef = getDeckEngine(deck);
    engineRef.current = isSC ? 'soundcloud' : 'youtube';

    if (isSC && track.soundcloudUrl) {
      try { getYtPlayer(deck)?.pauseVideo(); } catch { }

      const deckMode = deck === 'A' ? deckModeA : deckModeB;
      const audio = deck === 'A' ? scAudioA.current : scAudioB.current;
      const gain = deck === 'A' ? deckGainA.current : deckGainB.current;

      const seq = ++deckLoadSeqRef.current[deck];
      delete pendingSeekRef.current[deck]; // a seek for the previous track no longer applies
      const isStale = () => seq !== deckLoadSeqRef.current[deck];
      deckReadyRef.current[deck] = false;
      deckWantsPlayRef.current[deck] = autoPlay;

      // The track really can't be played anywhere: skip it (the circuit breaker in
      // onUnplayable stops this turning into a skip loop if everything fails)
      const giveUp = (why: string) => {
        if (isStale()) return;
        unplayableRef.current.add(track.id.videoId);
        console.warn(`[SC Native] "${track.snippet.title}" won't play (${why}) — skipping`);
        onUnplayableRef.current(deck, track);
      };

      const loadWidget = (attempt = 0) => {
        if (isStale()) return;
        deckMode.current = 'widget';
        const widget = getScWidget(deck);
        if (!widget) {
          // The embedded players load on first interaction: ask for them and wait
          requestEmbedsRef.current();
          if (attempt < 40) setTimeout(() => loadWidget(attempt + 1), 500);
          else giveUp('embedded player unavailable');
          return;
        }
        widget.load(track.soundcloudUrl, {
          auto_play: autoPlay,
          show_artwork: false,
          callback: () => {
            if (isStale()) return;
            deckReadyRef.current[deck] = true;
            try { widget.setVolume(Math.round(vol)); } catch { }
            // Play was requested while loading (e.g. crossfade Phase 2 started early)
            if (!autoPlay && deckWantsPlayRef.current[deck]) { try { widget.play(); } catch { } }
          },
        });
        // Watchdog: once this deck is meant to be playing, it must actually move. A track
        // the widget can't play (label/DRM restricted) just sits at 0:00.
        const watch = (checks = 0) => setTimeout(() => {
          if (isStale() || deckMode.current !== 'widget') return;
          if (!deckWantsPlayRef.current[deck]) { if (checks < 120) watch(checks + 1); return; }
          try {
            widget.getPosition((pos: number) => {
              if (isStale()) return;
              if (pos > 0) { onTrackPlayingRef.current(); return; }
              if (checks >= 4) giveUp('embedded player stuck at 0:00');
              else watch(checks + 1);
            });
          } catch { giveUp('embedded player error'); }
        }, 2500);
        watch();
      };

      // ── Primary: native <audio> + Web Audio API normalization ──────────
      if (audio && gain && audioCtxRef.current) {
        deckMode.current = 'native';
        gain.gain.value = 0;
        const numericId = track.id.videoId.replace('sc_', '');

        fetch(`${BASE}/sc-stream?id=${numericId}`, { headers: HEADERS })
          .then(r => r.json())
          .then(async data => {
            if (isStale()) return;
            if (!data.url) throw new Error(data.error || 'No stream URL');
            await attachStream(deck, audio, data.url, !!data.hls, () => {
              if (isStale()) return;
              console.warn(`[SC Native] HLS stream failed for "${track.snippet.title}"; using the embedded player`);
              audio.pause();
              loadWidget();
            });
            if (isStale()) return;
            const seekTo = pendingSeekRef.current[deck];
            delete pendingSeekRef.current[deck];
            // The stream was just attached, so its metadata is still to come
            if (seekTo != null) audio.addEventListener('loadedmetadata', () => { if (!isStale()) audio.currentTime = seekTo; }, { once: true });
            deckReadyRef.current[deck] = true;
            audio.addEventListener('playing', () => { if (!isStale()) onTrackPlayingRef.current(); }, { once: true });
            if (deckWantsPlayRef.current[deck]) {
              // Resume AudioContext — required after any user-gesture gap
              if (audioCtxRef.current?.state === 'suspended') audioCtxRef.current.resume();
              audio.play().catch(e => onNativePlayError(deck, e));
              if (autoPlay) gain.gain.value = vol / 100;
            }
          })
          .catch(err => {
            if (isStale()) return;
            // ── Fallback: the official SoundCloud embedded player (no EQ Mix / normalization) ──
            // No direct stream doesn't mean the track can't play: SoundCloud may only offer
            // other stream formats. The embed plays those; its watchdog skips the track only
            // if the embed can't play it either (label/DRM-restricted tracks).
            const msg = String(err?.message ?? '');
            // Only encrypted (DRM) streams on offer: the embed can't play those either
            const offered = msg.match(/offered: ([^)]*)/)?.[1];
            if (offered && offered.split(', ').every(k => /encrypted/.test(k))) { giveUp('only DRM-protected streams'); return; }
            console.warn(`[SC Native] no direct stream for "${track.snippet.title}" (${msg}); using the embedded player`);
            reportPlayerIssueRef.current('no-direct-stream');
            loadWidget();
          });
      } else {
        // AudioContext not yet ready — go straight to SC Widget
        loadWidget();
      }
    } else {
      // Ensure SC on this deck is paused
      try { getSafeSc(deck)?.pause(); } catch { }
      const yt = getYtPlayer(deck);
      if (yt) {
        try { yt.setVolume(Math.round(vol)); } catch { }
        if (autoPlay) {
          yt.loadVideoById(track.id.videoId);
        } else {
          yt.cueVideoById(track.id.videoId);
        }
      }
    }
  }, []);

  // ─── Fetch more tracks in the background ───────────────────────────────
  const fetchMoreTracks = useCallback(async () => {
    if (isFetchingMoreRef.current) return;
    isFetchingMoreRef.current = true;
    setIsFetchingMore(true);
    console.log('[Player] Fetching more tracks...');
    try {
      const existingIds = Array.from(seenIdsRef.current);
      const res = await fetch(`${BASE}/tracks/more`, {
        method: 'POST',
        headers: { ...HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ existingIds }),
      });
      const data = await res.json();
      if (data.tracks?.length) {
        // Only accept SoundCloud tracks to maintain the curated SC playlist order
        const incoming = (data.tracks.map(sanitizeTrack).filter((t: Track | null) => t && t.source === 'soundcloud') as Track[]);
        const fresh = incoming.filter(t => !seenIdsRef.current.has(t.id.videoId));
        if (fresh.length > 0) {
          fresh.forEach((t: Track) => seenIdsRef.current.add(t.id.videoId));
          setTracks(prev => {
            const updated = [...prev, ...fresh];
            playlistRef.current = updated;
            return updated;
          });
          console.log(`[Player] Added ${fresh.length} new SC tracks.`);
        }
      }
    } catch (e) {
      console.log('[Player] fetchMoreTracks error:', e);
    } finally {
      isFetchingMoreRef.current = false;
      setIsFetchingMore(false);
    }
  }, []);

  // ─── Calculate next track index ────────────────────────────────────────
  const calcNextIndex = useCallback((): number => {
    const playlist = playlistRef.current;
    if (!playlist.length) return 0;
    const playable = (i: number) => !unplayableRef.current.has(playlist[i]?.id.videoId);
    if (isRepeatRef.current && playable(currentIndexRef.current)) return currentIndexRef.current;
    // Next in order (or random on shuffle), never the current song or one that just played,
    // and skipping ones known to be unplayable (SoundCloud-only)
    return pickNextIndex(playlist.map(t => t.id.videoId), currentIndexRef.current, {
      playable, shuffle: isShuffleRef.current, avoid: avoidIds(playlist.length),
    });
  }, []);

  // ═══════════════════════════════════════════════════════════════════════════
  //  CROSSFADE ENGINE
  // ═══════════════════════════════════════════════════════════════════════════

  /** Cancel any in-progress crossfade and restore the active deck to full volume */
  const cancelCrossfade = useCallback(() => {
    if (crossfadeTimerRef.current) {
      clearInterval(crossfadeTimerRef.current);
      crossfadeTimerRef.current = null;
    }
    if (isCrossfadingRef.current) {
      const incoming = incomingDeckRef.current;
      // Hard-stop the incoming deck (stopVideo, not just pause)
      stopDeck(incoming);
      // Restore active deck to master volume with neutral EQ
      resetDeckFx(activeDeckRef.current);
      setDeckVolume(activeDeckRef.current, masterVolumeRef.current);
      isCrossfadingRef.current = false;
      console.log('[DJ] Crossfade cancelled — Deck', incoming, 'hard-stopped');
    }
  }, [stopDeck, setDeckVolume, resetDeckFx]);

  /** Finish crossfade — swap active deck, clean up outgoing */
  const finishCrossfade = useCallback(() => {
    if (crossfadeTimerRef.current) {
      clearInterval(crossfadeTimerRef.current);
      crossfadeTimerRef.current = null;
    }

    const outgoing = activeDeckRef.current;
    const incoming = incomingDeckRef.current;

    // Hard-stop outgoing deck (stopVideo, not just pause — prevents audio leaks)
    stopDeck(outgoing);

    // Ensure incoming is at full master volume with neutral EQ (bass fully back in)
    resetDeckFx(incoming);
    setDeckVolume(incoming, masterVolumeRef.current);

    // Swap the active deck
    activeDeckRef.current = incoming;
    isCrossfadingRef.current = false;

    console.log(`[DJ] Crossfade complete → Deck ${incoming} is now live (Deck ${outgoing} stopped)`);

    // ── Report to server if in radio mode (global station clock) ──────────
    if (radioModeRef.current && currentTrackRef.current) {
      const vid = currentTrackRef.current.id.videoId;
      // When the song really started (it has been playing since the middle of the mix, and
      // may have been joined part-way through), so everyone else lines up with this listener
      const audio = incoming === 'A' ? scAudioA.current : scAudioB.current;
      const pos = isNativeDeck(incoming) && audio ? audio.currentTime : 0;
      const startedAt = Date.now() - Math.round(pos * 1000);
      const dur = audio && isFinite(audio.duration) ? audio.duration : 0;
      stationRef.current = { videoId: vid, startedAt, durationSec: dur };
      fetch(`${BASE}/radio/advance`, {
        method: 'POST',
        headers: { ...HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoId: vid, startedAt, durationSec: dur }),
      }).catch(() => { });
    }

    // Check if we need more tracks
    const tracksRemaining = playlistRef.current.length - currentIndexRef.current;
    if (tracksRemaining <= FETCH_MORE_THRESHOLD && !isFetchingMoreRef.current) {
      fetchMoreTracks();
    }
  }, [stopDeck, setDeckVolume, resetDeckFx, fetchMoreTracks]);

  /** Start a DJ crossfade into the next track */
  const startCrossfade = useCallback(() => {
    const playlist = playlistRef.current;
    if (!playlist.length || isCrossfadingRef.current) return;

    let nextIdx = calcNextIndex();
    // Live listeners who drifted from the station mix into the station's song, at the point
    // the station is at, so everyone hears the same song (no jump mid-song: it happens here)
    let startAt = 0;
    const join = radioModeRef.current ? stationJoinTarget(playlist) : null;
    if (join) {
      nextIdx = join.index;
      startAt = join.offset;
      console.log(`[Radio] Rejoining the station: "${playlist[nextIdx].snippet.title}" at ${startAt.toFixed(0)}s`);
    }
    const nextTrack = playlist[nextIdx];
    if (!nextTrack) return;

    const active = activeDeckRef.current;
    const incoming = otherDeck(active);
    incomingDeckRef.current = incoming;

    // Reset phase trackers
    incomingStartedRef.current = false;
    uiSwitchedRef.current = false;
    pendingTrackRef.current = { track: nextTrack, index: nextIdx };
    mixFromRef.current = currentTrackRef.current ? { track: currentTrackRef.current, index: currentIndexRef.current } : null;

    console.log(`[DJ] Starting ${CROSSFADE_TOTAL}s two-phase crossfade: Deck ${active} → Deck ${incoming} | "${nextTrack.snippet.title}"`);
    console.log(`[DJ]   Phase 1: ${LEAD_IN}s solo fade-out → Phase 2: ${OVERLAP}s overlap blend → UI switch at ${UI_SWITCH_POINT}s`);

    isCrossfadingRef.current = true;
    // Don't update currentTrack yet — keep showing the outgoing track during Phase 1

    // Pre-load (CUE) the incoming track without playing — it'll start in Phase 2
    loadOnDeck(incoming, nextTrack, false, 0);
    if (startAt > 0) seekDeck(incoming, startAt);

    // EQ Mix: native decks get gain + Rise + bass swap on the audio clock
    scheduleEqMix(active, incoming, 0);
    if (mixScheduledRef.current[active]) {
      console.log(`[DJ] EQ Mix scheduled (Rise + bass swap)${mixScheduledRef.current[incoming] ? '' : ' — incoming volume stepped by timer'}`);
    }
    // A deck is timer-driven unless EQ Mix scheduled it and it is still native
    // (the incoming deck can fall back to the widget after its stream fails)
    const timerDriven = (deck: DeckId) => !(mixScheduledRef.current[deck] && isNativeDeck(deck));

    // Start the two-phase crossfade
    crossfadeStartRef.current = Date.now();
    crossfadeTimerRef.current = setInterval(() => {
      const elapsed = (Date.now() - crossfadeStartRef.current) / 1000;

      // Start the incoming deck the first time we enter Phase 2
      if (elapsed >= LEAD_IN && !incomingStartedRef.current) {
        incomingStartedRef.current = true;
        playDeck(incoming);
        if (timerDriven(incoming)) setDeckVolume(incoming, 0);
        reportPlay(nextTrack);
        console.log(`[DJ] Phase 2: Incoming Deck ${incoming} started playing`);
      }

      if (timerDriven(active)) setDeckVolume(active, masterVolumeRef.current * outGainAt(elapsed));
      if (timerDriven(incoming)) setDeckVolume(incoming, masterVolumeRef.current * inGainAt(elapsed));

      // ── Switch the "now playing" UI late into the blend ──────────────────
      if (!uiSwitchedRef.current && elapsed >= UI_SWITCH_POINT && pendingTrackRef.current) {
        uiSwitchedRef.current = true;
        const { track: pt, index: pi } = pendingTrackRef.current;
        currentIndexRef.current = pi;
        setCurrentTrack(pt);
        setCurrentIndex(pi);
        setProgress(0);
        console.log(`[DJ] UI switched to incoming track at ${elapsed.toFixed(1)}s`);
      }

      // ── Complete ────────────────────────────────────────────────────────────
      if (elapsed >= CROSSFADE_TOTAL) {
        // Ensure UI switched even if we skipped the check above
        if (!uiSwitchedRef.current && pendingTrackRef.current) {
          const { track: pt, index: pi } = pendingTrackRef.current;
          currentIndexRef.current = pi;
          setCurrentTrack(pt);
          setCurrentIndex(pi);
          setProgress(0);
        }
        pendingTrackRef.current = null;
        finishCrossfade();
      }
    }, CROSSFADE_TICK);
  }, [calcNextIndex, loadOnDeck, seekDeck, playDeck, setDeckVolume, scheduleEqMix, finishCrossfade]);

  // ─── Hard advance (no crossfade — fallback for short tracks / errors) ──
  const hardAdvance = useCallback(() => {
    const playlist = playlistRef.current;
    if (!playlist.length) return;

    cancelCrossfade();

    const nextIdx = calcNextIndex();
    const next = playlist[nextIdx];
    if (!next) return;

    currentIndexRef.current = nextIdx;
    setCurrentTrack(next);
    setCurrentIndex(nextIdx);
    setProgress(0);

    const active = activeDeckRef.current;
    // Hard-stop the other deck to prevent any audio overlap / echo
    stopDeck(otherDeck(active));
    loadOnDeck(active, next, true, masterVolumeRef.current);
    reportPlay(next);

    // ── Report to server if in radio mode ────────────────────────────────
    if (radioModeRef.current) {
      fetch(`${BASE}/radio/advance`, {
        method: 'POST',
        headers: { ...HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoId: next.id.videoId, startedAt: Date.now(), durationSec: 0 }),
      }).catch(() => { });
    }

    const tracksRemaining = playlist.length - nextIdx;
    if (tracksRemaining <= FETCH_MORE_THRESHOLD && !isFetchingMoreRef.current) {
      fetchMoreTracks();
    }
  }, [calcNextIndex, cancelCrossfade, loadOnDeck, stopDeck, fetchMoreTracks]);

  // Stable ref so YT/SC event handlers never go stale
  const hardAdvanceRef = useRef(hardAdvance);
  useEffect(() => { hardAdvanceRef.current = hardAdvance; }, [hardAdvance]);

  // A track turned out to be unplayable (SoundCloud-only): move past it
  useEffect(() => {
    onUnplayableRef.current = (deck: DeckId, track: Track) => {
      failStreakRef.current++;
      if (failStreakRef.current >= MAX_FAIL_STREAK) {
        // Many tracks in a row: the source is down, not the tracks. Stop and retry later.
        if (failStreakRef.current === MAX_FAIL_STREAK) {
          console.error(`[Player] ${MAX_FAIL_STREAK} tracks in a row failed to play; pausing skips and retrying in ${RETRY_AFTER_MS / 1000}s`);
          reportPlayerIssueRef.current('mass-failure');
          toast('Having trouble reaching the music source. Reconnecting…', { id: 'jc-reconnecting', duration: RETRY_AFTER_MS });
          cancelCrossfade();
          setTimeout(() => {
            failStreakRef.current = 0;
            unplayableRef.current.clear();
            const t = currentTrackRef.current;
            if (t) {
              console.log('[Player] Retrying playback after a run of failures');
              loadOnDeck(activeDeckRef.current, t, true, masterVolumeRef.current);
            }
          }, RETRY_AFTER_MS);
        }
        return;
      }
      if (isCrossfadingRef.current && incomingDeckRef.current === deck) {
        // Next track in a mix is unplayable: abort the mix; the progress timer
        // immediately starts a new one into the following playable track
        cancelCrossfade();
      } else if (activeDeckRef.current === deck) {
        if (!radioModeRef.current) toast(`"${track.snippet.title}" can only be played on SoundCloud — skipping`);
        // hardAdvance also reports the new track to the station, so everyone moves on
        hardAdvanceRef.current();
      }
    };

    // The browser refused to start a deck (mobile Safari: that <audio> element was never
    // tapped). Keep the music going on the deck that can play.
    onPlayBlockedRef.current = (deck: DeckId) => {
      const other = otherDeck(deck);
      if (isCrossfadingRef.current && incomingDeckRef.current === deck) {
        // Call the mix off: the current song plays out and the next one starts on this
        // same (unlocked) deck when it ends. If the UI already switched, switch it back.
        console.warn(`[DJ] Deck ${deck} is blocked by the browser; finishing the current song instead of mixing`);
        mixBlockedRef.current = true;
        const from = mixFromRef.current;
        cancelCrossfade();
        if (uiSwitchedRef.current && from) {
          currentIndexRef.current = from.index;
          setCurrentTrack(from.track);
          setCurrentIndex(from.index);
        }
      } else if (activeDeckRef.current === deck && deckUnlockedRef.current[other] && currentTrackRef.current) {
        // The live deck is blocked (its load landed after the mix ended): play the song on the other deck
        console.warn(`[DJ] Deck ${deck} is blocked by the browser; moving "${currentTrackRef.current.snippet.title}" to Deck ${other}`);
        mixBlockedRef.current = true;
        stopDeck(deck);
        activeDeckRef.current = other;
        loadOnDeck(other, currentTrackRef.current, true, masterVolumeRef.current);
      } else {
        console.warn(`[SC Native] Deck ${deck} is blocked by the browser until the visitor taps play`);
      }
    };
  }, [cancelCrossfade, stopDeck, loadOnDeck]);
  const startCrossfadeRef = useRef(startCrossfade);
  useEffect(() => { startCrossfadeRef.current = startCrossfade; }, [startCrossfade]);

  // ═══════════════════════════════════════════════════════════════════════════
  //  YOUTUBE DUAL-PLAYER SETUP
  // ═══════════════════════════════════════════════════════════════════════════

  // The embedded YouTube and SC widget players each hold background connections open,
  // so with them loaded the page never goes network-idle. Neither is needed before the
  // visitor interacts (native audio plays SoundCloud tracks), so load them on first input.
  const [embedsWanted, setEmbedsWanted] = useState(false);
  requestEmbedsRef.current = () => setEmbedsWanted(true);
  onTrackPlayingRef.current = () => { failStreakRef.current = 0; };
  // Tell the server about playback problems (feeds the health alert); each kind at most
  // once per 10 minutes per visitor
  const issueSentRef = useRef<Record<string, number>>({});
  reportPlayerIssueRef.current = (kind: string) => {
    const now = Date.now();
    if (now - (issueSentRef.current[kind] ?? 0) < 10 * 60_000) return;
    issueSentRef.current[kind] = now;
    fetch(`${BASE}/player/issue`, {
      method: 'POST',
      headers: { ...HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, track: currentTrackRef.current?.id.videoId ?? null }),
      keepalive: true,
    }).catch(() => { });
  };
  useEffect(() => {
    const events = ['pointerdown', 'keydown', 'touchstart'] as const;
    const want = () => setEmbedsWanted(true);
    for (const ev of events) window.addEventListener(ev, want, { once: true, passive: true });
    return () => { for (const ev of events) window.removeEventListener(ev, want); };
  }, []);

  useEffect(() => {
    if (!embedsWanted) return;
    let destroyed = false;

    // Create two hidden containers
    const containerA = document.createElement('div');
    containerA.id = 'jc-yt-player-a';
    containerA.style.cssText = 'position:fixed;width:1px;height:1px;bottom:-200px;left:-200px;opacity:0.01;pointer-events:none;z-index:9999;';
    document.body.appendChild(containerA);

    const containerB = document.createElement('div');
    containerB.id = 'jc-yt-player-b';
    containerB.style.cssText = 'position:fixed;width:1px;height:1px;bottom:-200px;left:-200px;opacity:0.01;pointer-events:none;z-index:9999;';
    document.body.appendChild(containerB);

    const makeStateHandler = (deck: DeckId) => (e: any) => {
      if (destroyed) return;
      const isActiveDeck = activeDeckRef.current === deck;
      const isIncomingDuringXfade = isCrossfadingRef.current && incomingDeckRef.current === deck;

      if (e.data === window.YT.PlayerState.PLAYING) {
        // Only update "isPlaying" from the active deck (or incoming during crossfade)
        if (isActiveDeck || isIncomingDuringXfade) {
          setIsPlaying(true);
          isPlayingRef.current = true;
        }
      } else if (e.data === window.YT.PlayerState.PAUSED) {
        // Only the active deck outside of crossfade should report pause
        if (isActiveDeck && !isCrossfadingRef.current) {
          setIsPlaying(false);
          isPlayingRef.current = false;
        }
      } else if (e.data === window.YT.PlayerState.ENDED) {
        if (isCrossfadingRef.current) {
          // During crossfade the outgoing deck may naturally end — just ignore it
          return;
        }
        if (isActiveDeck) {
          // Track ended without crossfade triggering (very short track?) — hard advance
          setIsPlaying(false);
          isPlayingRef.current = false;
          hardAdvanceRef.current();
        }
      }
    };

    const makeErrorHandler = (deck: DeckId) => (e: any) => {
      if (destroyed) return;
      console.log(`[Player] YouTube Deck ${deck} error, skipping:`, e?.data);
      if (isCrossfadingRef.current && incomingDeckRef.current === deck) {
        // Incoming deck errored during crossfade — stop both timer and errored deck, then advance
        if (crossfadeTimerRef.current) { clearInterval(crossfadeTimerRef.current); crossfadeTimerRef.current = null; }
        isCrossfadingRef.current = false;
        // Hard-stop the errored deck so it doesn't leak audio
        try { getYtPlayer(deck)?.stopVideo(); } catch { }
        try { getYtPlayer(deck)?.setVolume(0); } catch { }
        // Restore active deck volume
        try { setDeckVolume(activeDeckRef.current, masterVolumeRef.current); } catch { }
        hardAdvanceRef.current();
      } else if (activeDeckRef.current === deck && !isCrossfadingRef.current) {
        hardAdvanceRef.current();
      }
    };

    const createPlayers = () => {
      if (destroyed) return;
      try {
        ytPlayerA.current = new window.YT.Player('jc-yt-player-a', {
          playerVars: { autoplay: 0, controls: 0, disablekb: 1, fs: 0, rel: 0 },
          events: {
            onReady: () => {
              if (destroyed) return;
              ytReadyA.current = true;
              setPlayerReady(true);
              try { ytPlayerA.current.setVolume(80); } catch { }
              console.log('[Player] YouTube Deck A ready');
            },
            onStateChange: makeStateHandler('A'),
            onError: makeErrorHandler('A'),
          },
        });

        ytPlayerB.current = new window.YT.Player('jc-yt-player-b', {
          playerVars: { autoplay: 0, controls: 0, disablekb: 1, fs: 0, rel: 0 },
          events: {
            onReady: () => {
              if (destroyed) return;
              ytReadyB.current = true;
              try { ytPlayerB.current.setVolume(0); } catch { }
              console.log('[Player] YouTube Deck B ready');
            },
            onStateChange: makeStateHandler('B'),
            onError: makeErrorHandler('B'),
          },
        });
      } catch (e) {
        console.error('[Player] Failed to create YouTube players:', e);
        setPlayerReady(true); // don't lock the UI
      }
    };

    if (window.YT?.Player) {
      createPlayers();
    } else {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.onerror = () => { console.error('[Player] YT API script failed'); setPlayerReady(true); };
      document.body.appendChild(script);
      window.onYouTubeIframeAPIReady = createPlayers;
    }

    return () => {
      destroyed = true;
      try { containerA.remove(); } catch { }
      try { containerB.remove(); } catch { }
      try { ytPlayerA.current?.destroy(); } catch { }
      try { ytPlayerB.current?.destroy(); } catch { }
    };
  }, [embedsWanted]); // created once (on first interaction), uses refs for callbacks

  // ═══════════════════════════════════════════════════════════════════════════
  //  SOUNDCLOUD AUDIO SETUP: Web Audio API (primary) + SC Widget (fallback)
  // ═══════════════════════════════════════════════════════════════════════════
  useEffect(() => {
    let destroyed = false;

    // ── Web Audio API: DynamicsCompressor chain for volume normalization ──
    // Audio graph: MediaElementSource → DeckGain → Compressor → destination
    // The compressor levels out track-to-track volume differences automatically.
    // 'playback': larger output buffers. Nothing here needs low latency, and the default
    // ('interactive') can underrun on busy phones, which is heard as stutters and wobble
    const audioCtx = new AudioContext({ latencyHint: 'playback' });
    const compressor = audioCtx.createDynamicsCompressor();
    compressor.threshold.value = -24;   // compress peaks above -24 dBFS
    compressor.knee.value = 8;     // smooth musical onset
    compressor.ratio.value = 4;     // 4:1 — transparent but effective
    compressor.attack.value = 0.005; // 5 ms — catches loud transients
    compressor.release.value = 0.25;  // 250 ms — no pumping between beats
    // Makeup gain: boosts the compressed signal so tracks play louder overall
    // while still being normalized to each other. ~+5 dB (1.8× linear).
    const makeupGain = audioCtx.createGain();
    makeupGain.gain.value = 1.8;
    compressor.connect(makeupGain);
    makeupGain.connect(audioCtx.destination);
    audioCtxRef.current = audioCtx;
    compressorRef.current = compressor;
    makeupGainRef.current = makeupGain;

    const makeAudioDeck = (deck: DeckId) => {
      const audio = new Audio();
      audio.crossOrigin = 'anonymous';
      audio.preload = 'none';
      const source = audioCtx.createMediaElementSource(audio);
      const gain = audioCtx.createGain();
      gain.gain.value = 0;
      // EQ Mix FX, neutral unless a transition is running:
      // source → highpass → lowshelf (bass swap) → mid peak (scoop) → analyser (level) → gain → compressor
      //                                                            gain → echo send → delay ⟲ feedback → compressor
      const hp = audioCtx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = NEUTRAL_HP_HZ;
      const ls = audioCtx.createBiquadFilter();
      ls.type = 'lowshelf';
      ls.frequency.value = BASS_SHELF_HZ;
      ls.gain.value = 0;
      const mid = audioCtx.createBiquadFilter();
      mid.type = 'peaking';
      mid.frequency.value = MID_FREQ_HZ;
      mid.Q.value = 1;
      mid.gain.value = 0;
      const an = audioCtx.createAnalyser();
      an.fftSize = 2048;
      const echoSend = audioCtx.createGain();
      echoSend.gain.value = 0;
      const delay = audioCtx.createDelay(1);
      delay.delayTime.value = ECHO_DELAY_S;
      const feedback = audioCtx.createGain();
      feedback.gain.value = ECHO_FEEDBACK;
      source.connect(hp);
      hp.connect(ls);
      ls.connect(mid);
      mid.connect(an);
      an.connect(gain);
      gain.connect(compressor);
      gain.connect(echoSend);
      echoSend.connect(delay);
      delay.connect(feedback);
      feedback.connect(delay);
      delay.connect(compressor);
      deckFxRef.current[deck] = { hp, ls, mid, echo: echoSend, an };

      // The silent unlock clip isn't a song: its play/pause/end must not drive the player
      // (its end used to look like the song ending and skip to the next one)
      audio.addEventListener('play', () => {
        if (destroyed || isSilentClip(audio)) return;
        const isActive = activeDeckRef.current === deck;
        const isIncoming = isCrossfadingRef.current && incomingDeckRef.current === deck;
        if (isActive || isIncoming) { setIsPlaying(true); isPlayingRef.current = true; }
      });
      audio.addEventListener('playing', () => {
        if (!deckUnlockedRef.current[deck]) console.log(`[SC Native] Deck ${deck} unlocked`);
        deckUnlockedRef.current[deck] = true;
      });
      audio.addEventListener('pause', () => {
        if (destroyed || isSilentClip(audio)) return;
        if (activeDeckRef.current === deck && !isCrossfadingRef.current) {
          setIsPlaying(false); isPlayingRef.current = false;
        }
      });
      audio.addEventListener('ended', () => {
        if (destroyed || isSilentClip(audio)) return;
        if (isCrossfadingRef.current) return;
        if (activeDeckRef.current === deck) {
          setIsPlaying(false); isPlayingRef.current = false;
          hardAdvanceRef.current();
        }
      });

      if (deck === 'A') {
        scAudioA.current = audio; scSourceA.current = source; deckGainA.current = gain;
      } else {
        scAudioB.current = audio; scSourceB.current = source; deckGainB.current = gain;
      }
    };

    makeAudioDeck('A');
    makeAudioDeck('B');
    console.log('[Player] Web Audio API normalizer ready');
    // Native audio is the primary engine, so the player is usable now; the embedded
    // YouTube / SC widget players load later, on first interaction (embedsWanted)
    setPlayerReady(true);

    return () => {
      destroyed = true;
      audioCtx.close().catch(() => { });
    };
  }, []);

  // ── Unlock idle decks on taps: mobile Safari needs a gesture per <audio> element, and
  //    a mix starts the other deck with no tap, so it must be unlocked ahead of time ──
  useEffect(() => {
    const events = ['touchend', 'click', 'keydown'] as const;
    const unlock = () => {
      for (const deck of ['A', 'B'] as const) {
        const audio = deck === 'A' ? scAudioA.current : scAudioB.current;
        if (!audio || deckUnlockedRef.current[deck] || !audio.paused) continue;
        // play() inside the tap is what unlocks the element. The live deck is included: its
        // stream may still be loading (HLS takes a moment), and a play() that lands after the
        // tap would be refused. A deck with no stream yet gets a silent clip; a deck that is
        // meant to play just starts (or starts once its stream arrives).
        if (!audio.src) audio.src = silentWavUrl();
        audio.play().then(() => {
          deckUnlockedRef.current[deck] = true;
          if (!deckWantsPlayRef.current[deck]) audio.pause();
        }).catch(() => { });
      }
      if (deckUnlockedRef.current.A && deckUnlockedRef.current.B) events.forEach(e => window.removeEventListener(e, unlock, true));
    };
    events.forEach(e => window.addEventListener(e, unlock, true));
    return () => events.forEach(e => window.removeEventListener(e, unlock, true));
  }, []);

  // ── SC Widget fallback (stream URL resolution failed) — loaded on first interaction ──
  useEffect(() => {
    if (!embedsWanted) return;
    let destroyed = false;
    const iframeA = document.createElement('iframe');
    iframeA.id = 'jc-sc-widget-a';
    iframeA.src = 'https://w.soundcloud.com/player/?url=https://soundcloud.com/placeholder&auto_play=false';
    iframeA.style.cssText = 'position:fixed;width:1px;height:1px;bottom:-200px;left:-200px;opacity:0.01;pointer-events:none;z-index:9999;';
    // encrypted-media: label-monetized tracks are served only as DRM-encrypted streams
    iframeA.allow = 'autoplay; encrypted-media';
    document.body.appendChild(iframeA);
    scIframeA.current = iframeA;

    const iframeB = document.createElement('iframe');
    iframeB.id = 'jc-sc-widget-b';
    iframeB.src = 'https://w.soundcloud.com/player/?url=https://soundcloud.com/placeholder&auto_play=false';
    iframeB.style.cssText = 'position:fixed;width:1px;height:1px;bottom:-200px;left:-200px;opacity:0.01;pointer-events:none;z-index:9999;';
    iframeB.allow = 'autoplay; encrypted-media';
    document.body.appendChild(iframeB);
    scIframeB.current = iframeB;

    const script = document.createElement('script');
    script.src = 'https://w.soundcloud.com/player/api.js';
    script.onload = () => {
      if (destroyed || !window.SC?.Widget) return;

      const initWidget = (iframe: HTMLIFrameElement, deck: DeckId) => {
        const widget = window.SC.Widget(iframe);
        const widgetRef = deck === 'A' ? scWidgetA : scWidgetB;
        const readyRef = deck === 'A' ? scReadyA : scReadyB;
        widgetRef.current = widget;
        readyRef.current = true;

        // Widget fallback events — only fire when deckMode is 'widget'
        widget.bind(window.SC.Widget.Events.PLAY, () => {
          if (destroyed) return;
          const mode = deck === 'A' ? deckModeA.current : deckModeB.current;
          if (mode !== 'widget') return;
          const isActive = activeDeckRef.current === deck;
          const isIncoming = isCrossfadingRef.current && incomingDeckRef.current === deck;
          if (isActive || isIncoming) { setIsPlaying(true); isPlayingRef.current = true; }
        });
        widget.bind(window.SC.Widget.Events.PAUSE, () => {
          if (destroyed) return;
          const mode = deck === 'A' ? deckModeA.current : deckModeB.current;
          if (mode !== 'widget') return;
          if (activeDeckRef.current === deck && !isCrossfadingRef.current) {
            setIsPlaying(false); isPlayingRef.current = false;
          }
        });
        widget.bind(window.SC.Widget.Events.FINISH, () => {
          if (destroyed) return;
          const mode = deck === 'A' ? deckModeA.current : deckModeB.current;
          if (mode !== 'widget') return;
          if (isCrossfadingRef.current) return;
          if (activeDeckRef.current === deck) {
            setIsPlaying(false); isPlayingRef.current = false;
            hardAdvanceRef.current();
          }
        });
        widget.bind(window.SC.Widget.Events.READY, () => {
          console.log(`[Player] SC Widget Deck ${deck} ready (fallback)`);
        });
      };

      try {
        initWidget(iframeA, 'A');
        initWidget(iframeB, 'B');
        console.log('[Player] SC Widget fallback loaded');
      } catch (e) {
        console.error('[Player] SC Widget init error:', e);
      }
    };
    script.onerror = () => console.error('[Player] SC Widget API script failed (non-critical)');
    document.body.appendChild(script);

    return () => {
      destroyed = true;
      try { iframeA.remove(); } catch { }
      try { iframeB.remove(); } catch { }
      try { script.remove(); } catch { }
    };
  }, [embedsWanted]);

  // ═══════════════════════════════════════════════════════════════════════════
  //  UNIFIED PROGRESS TIMER + CROSSFADE TRIGGER
  // ═══════════════════════════════════════════════════════════════════════════
  useEffect(() => {
    // This timer always runs while playing — it handles:
    //   1. Progress & duration updates for the UI
    //   2. Detecting when to trigger a crossfade
    if (!isPlaying) {
      if (progressTimerRef.current) clearInterval(progressTimerRef.current);
      progressTimerRef.current = null;
      return;
    }

    progressTimerRef.current = setInterval(() => {
      const active = activeDeckRef.current;
      const engine = getDeckEngine(active).current;

      // During crossfade Phase 1, keep reporting outgoing deck progress.
      // During Phase 2 (after incoming started), report incoming deck progress.
      const showIncoming = isCrossfadingRef.current && incomingStartedRef.current && uiSwitchedRef.current;
      const reportDeck = showIncoming ? incomingDeckRef.current : active;
      const reportEngine = getDeckEngine(reportDeck).current;

      if (reportEngine === 'youtube') {
        const yt = getYtPlayer(reportDeck);
        if (yt?.getCurrentTime) {
          const pos = yt.getCurrentTime();
          const dur = yt.getDuration?.() || 0;
          setProgress(pos);
          if (dur > 0) { setDuration(dur); durationRef.current = dur; }
        }
      } else {
        // SoundCloud — native audio (sync) or Widget fallback (async)
        const reportMode = reportDeck === 'A' ? deckModeA.current : deckModeB.current;
        if (reportMode === 'native') {
          const audio = reportDeck === 'A' ? scAudioA.current : scAudioB.current;
          if (audio && !audio.paused && audio.readyState >= 2) {
            const pos = audio.currentTime;
            const dur = audio.duration || 0;
            setProgress(pos);
            if (dur > 0) { setDuration(dur); durationRef.current = dur; }
          }
        } else {
          // Widget fallback — async getPosition
          const sc = getSafeSc(reportDeck);
          if (sc) {
            try {
              sc.getPosition((pos: number) => setProgress(pos / 1000));
              sc.getDuration((dur: number) => {
                if (dur > 0) { setDuration(dur / 1000); durationRef.current = dur / 1000; }
              });
            } catch { }
          }
        }
      }

      // ── Safety: detect & kill leaked audio on inactive deck ────────────
      if (!isCrossfadingRef.current) {
        const inactive = otherDeck(active);
        const inactiveEngine = getDeckEngine(inactive).current;
        if (inactiveEngine === 'youtube') {
          const inactiveYt = getYtPlayer(inactive);
          if (inactiveYt?.getPlayerState) {
            const state = inactiveYt.getPlayerState();
            // YT.PlayerState.PLAYING === 1
            if (state === 1) {
              console.warn(`[DJ] SAFETY: Inactive Deck ${inactive} was still playing! Force-stopping.`);
              try { inactiveYt.stopVideo(); } catch { }
              try { inactiveYt.setVolume(0); } catch { }
            }
          }
        } else if (inactiveEngine === 'soundcloud') {
          const inactiveMode = inactive === 'A' ? deckModeA.current : deckModeB.current;
          if (inactiveMode === 'native') {
            const inactiveAudio = inactive === 'A' ? scAudioA.current : scAudioB.current;
            const inactiveGain = inactive === 'A' ? deckGainA.current : deckGainB.current;
            if (inactiveAudio && !inactiveAudio.paused) {
              console.warn(`[DJ] SAFETY: Inactive SC Deck ${inactive} still playing! Force-stopping.`);
              try { inactiveAudio.pause(); } catch { }
              if (inactiveGain) inactiveGain.gain.value = 0;
            }
          }
        }
      }

      // ── Crossfade trigger check (only when NOT already crossfading) ──────
      // After a blocked deck, songs change on the live deck (via 'ended') until a tap unlocks the other one
      const mixAllowed = !mixBlockedRef.current || deckUnlockedRef.current[otherDeck(active)];
      if (!isCrossfadingRef.current && mixAllowed) {
        let activeProg = 0;
        let activeDur = 0;

        if (engine === 'youtube') {
          const yt = getYtPlayer(active);
          if (yt?.getCurrentTime) {
            activeProg = yt.getCurrentTime();
            activeDur = yt.getDuration?.() || 0;
          }
        } else {
          // SoundCloud crossfade trigger
          const activeMode = active === 'A' ? deckModeA.current : deckModeB.current;
          if (activeMode === 'native') {
            // Native audio — synchronous, no early return needed
            const audio = active === 'A' ? scAudioA.current : scAudioB.current;
            if (audio) {
              activeProg = audio.currentTime;
              activeDur = audio.duration || durationRef.current;

              // ── Quiet ending: start the mix early on a fade-out / silent tail ──
              const an = deckFxRef.current[active]?.an;
              const trackId = currentTrackRef.current?.id.videoId ?? '';
              if (an && !audio.paused && activeDur > 0) {
                const lvl = levelRef.current.forId === trackId
                  ? levelRef.current
                  : (levelRef.current = { forId: trackId, sum: 0, count: 0, recent: [] });
                const buf = new Float32Array(an.fftSize);
                an.getFloatTimeDomainData(buf);
                let s = 0;
                for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
                const rms = Math.sqrt(s / buf.length);
                const remaining = activeDur - activeProg;
                // "Typical" level comes from the body of the song, not the ending being judged
                if (remaining > 30) { lvl.sum += rms; lvl.count++; }
                lvl.recent.push(rms);
                if (lvl.recent.length > 10) lvl.recent.shift();
                const typical = lvl.count ? lvl.sum / lvl.count : 0;
                if (shouldStartEarly(activeProg, activeDur, isQuietTail(lvl.recent, typical))) {
                  console.log(`[DJ] Quiet ending detected at ${activeProg.toFixed(1)}s / ${activeDur.toFixed(1)}s — mixing early`);
                  startCrossfadeRef.current();
                  return;
                }
              }
            }
          } else {
            // Widget — async callback
            const sc = getSafeSc(active);
            if (sc) {
              try {
                sc.getPosition((pos: number) => {
                  const posSec = pos / 1000;
                  const dur = durationRef.current;
                  if (dur > MIN_TRACK_FOR_XFADE && dur > 0 && (dur - posSec) <= CROSSFADE_TOTAL && (dur - posSec) > 0.5) {
                    if (!isCrossfadingRef.current) {
                      console.log(`[DJ] SC Widget crossfade trigger: ${posSec.toFixed(1)}s / ${dur.toFixed(1)}s`);
                      startCrossfadeRef.current();
                    }
                  }
                });
              } catch { }
              return; // Widget check is async — exit early (trigger fires in callback)
            }
          }
        }

        // Synchronous crossfade trigger (YouTube or native SC audio)
        if (activeDur > MIN_TRACK_FOR_XFADE && activeDur > 0) {
          const remaining = activeDur - activeProg;
          if (remaining <= CROSSFADE_TOTAL && remaining > 0.5) {
            console.log(`[DJ] Crossfade trigger: ${activeProg.toFixed(1)}s / ${activeDur.toFixed(1)}s`);
            startCrossfadeRef.current();
          }
        }
      }
    }, 400);

    return () => {
      if (progressTimerRef.current) clearInterval(progressTimerRef.current);
    };
  }, [isPlaying]);

  // ─── Fetch cached tracks ───────────────────────────────────────────────
  const fetchCachedTracks = useCallback(async () => {
    try {
      const res = await fetch(`${BASE}/tracks`, { headers: HEADERS });
      const data = await res.json();
      console.log(`[Player] fetchCachedTracks: server returned ${data.tracks?.length ?? 0} tracks (totalCached: ${data.totalCached ?? '?'})`);
      if (data.tracks?.length) {
        // Enforce strictly SoundCloud tracks so it perfectly matches the SC playlist order
        const trackList = (data.tracks.map(sanitizeTrack).filter((t: Track | null) => t && t.source === 'soundcloud') as Track[]);
        console.log(`[Player] After sanitize/filter: ${trackList.length} tracks (SC only)`);
        trackList.forEach((t: Track) => seenIdsRef.current.add(t.id.videoId));
        setTracks(trackList);
        playlistRef.current = trackList;
      }
      // New releases: the server's SoundCloud picks. When it has none (it can send YouTube
      // search results only), fall back to the station's own newest SoundCloud tracks.
      const releases = ((data.newReleases || []).map(sanitizeTrack).filter((t: Track | null) => t && t.source === 'soundcloud') as Track[]);
      const fallback = releases.length ? releases : newestTracks((data.tracks || []).map(sanitizeTrack).filter((t: Track | null) => t && t.source === 'soundcloud') as Track[]);
      if (fallback.length) setNewReleases(fallback);
      return data;
    } catch (e) {
      console.log('[Player] fetchCachedTracks error:', e);
      return null;
    }
  }, []);

  const refreshTracks = useCallback(async () => {
    setIsRefreshing(true);
    seenIdsRef.current = new Set();
    try {
      await fetch(`${BASE}/tracks/refresh`, { method: 'POST', headers: HEADERS });
      await fetchCachedTracks();
    } catch (e) {
      console.log('[Player] refreshTracks error:', e);
    } finally {
      setIsRefreshing(false);
    }
  }, [fetchCachedTracks]);

  // On mount: load cached tracks — auto-refresh if under 50 to fill toward 100
  useEffect(() => {
    const init = async () => {
      setIsLoading(true);
      try {
        const data = await fetchCachedTracks();
        const cachedCount = data?.tracks?.length ?? 0;
        console.log(`[Player] Init: cached ${cachedCount} tracks (totalCached on server: ${data?.totalCached ?? '?'})`);

        if (cachedCount < 50) {
          // Too few tracks — trigger a full server refresh to repopulate
          console.log(`[Player] Only ${cachedCount} tracks cached — triggering refresh to reach 100`);
          try {
            const refreshRes = await fetch(`${BASE}/tracks/refresh`, { method: 'POST', headers: HEADERS, signal: AbortSignal.timeout(25000) });
            const refreshData = await refreshRes.json();
            console.log('[Player] Refresh result:', refreshData);
          } catch (e) {
            console.log('[Player] Background refresh error:', e);
          }
          // Re-fetch the now-populated cache
          await fetchCachedTracks();
        }
      } catch (e) {
        console.log('[Player] init error:', e);
      } finally {
        // ALWAYS clear loading — never leave the UI stuck
        setIsLoading(false);
      }
    };
    init();
  }, []);

  // ═══════════════════════════════════════════════════════════════════════════
  //  PUBLIC API
  // ═══════════════════════════════════════════════════════════════════════════

  /** Play a specific track (user tapped a track in the UI) */
  const playTrack = useCallback((track: Track, trackList?: Track[]) => {
    cancelCrossfade();

    // ── User manually selected a track → exit radio mode (local only) ──
    // This does NOT touch the server — the global station keeps playing
    setIsRadioMode(false);
    radioModeRef.current = false;

    if (trackList) {
      playlistRef.current = trackList;
      trackList.forEach(t => seenIdsRef.current.add(t.id.videoId));
      const idx = trackList.findIndex(t => t.id.videoId === track.id.videoId);
      const newIdx = idx >= 0 ? idx : 0;
      currentIndexRef.current = newIdx;
      setCurrentIndex(newIdx);
    }

    setCurrentTrack(track);
    setProgress(0);

    const active = activeDeckRef.current;
    // Hard-stop the other deck to prevent any audio overlap / echo
    stopDeck(otherDeck(active));

    loadOnDeck(active, track, true, masterVolumeRef.current);
    reportPlay(track);
  }, [cancelCrossfade, loadOnDeck, stopDeck]);

  /** Toggle play / pause */
  // Set once the startup station sync has begun (it picks and starts the live song)
  const autoStartedRef = useRef(false);

  const togglePlay = useCallback(() => {
    const active = activeDeckRef.current;
    const engine = getDeckEngine(active).current;
    const track = currentTrackRef.current;

    if (isPlayingRef.current) {
      // Pause — if crossfading, cancel it too
      cancelCrossfade();
      pauseDeck(active);
      // Don't rely on the deck's pause event: if the deck had already gone silent
      // (e.g. a failed load) no event fires and the button would never flip back.
      setIsPlaying(false);
      isPlayingRef.current = false;
    } else {
      // Ensure the inactive deck is fully stopped before resuming
      // (prevents echo if it was left playing from a previous transition)
      stopDeck(otherDeck(active));
      if (track) {
        // Resume — also unsuspend AudioContext (browser autoplay policy)
        if (audioCtxRef.current?.state === 'suspended') audioCtxRef.current.resume();
        if (engine === 'youtube') {
          try { getYtPlayer(active)?.playVideo(); } catch { }
        } else {
          const mode = active === 'A' ? deckModeA.current : deckModeB.current;
          if (mode === 'native') {
            const audio = active === 'A' ? scAudioA.current : scAudioB.current;
            const gain = active === 'A' ? deckGainA.current : deckGainB.current;
            if (audio) {
              audio.play().catch(e => console.warn('[SC Native] resume error:', e));
              if (gain) gain.gain.value = masterVolumeRef.current / 100;
            }
          } else {
            try { getSafeSc(active)?.play(); } catch { }
          }
        }
      } else if (autoStartedRef.current) {
        // The station sync is still picking the live song: it starts playback itself (this
        // tap has already unlocked audio). Playing track 0 here would leave Live as "My pick".
        console.log('[Radio] Play tapped while syncing to the station; the live song will start');
      } else if (tracks[0]) {
        playTrack(tracks[0], tracks);
      }
    }
  }, [tracks, playTrack, cancelCrossfade, pauseDeck, stopDeck]);

  /** Skip to next track (manual — quick crossfade) */
  const nextTrack = useCallback(() => {
    // Manual skip exits radio mode — user is taking control
    setIsRadioMode(false);
    radioModeRef.current = false;
    cancelCrossfade();
    hardAdvance();
  }, [cancelCrossfade, hardAdvance]);

  /** Go to previous track */
  const prevTrack = useCallback(() => {
    // Manual prev exits radio mode
    setIsRadioMode(false);
    radioModeRef.current = false;
    cancelCrossfade();

    const playlist = playlistRef.current;
    if (!playlist.length) return;

    // If more than 3 seconds in, restart the current track
    // Use progressRef so this callback is stable and doesn't rebuild every 400ms
    if (progressRef.current > 3) {
      seekDeck(activeDeckRef.current, 0);
      setProgress(0);
      return;
    }

    const prevIdx = (currentIndexRef.current - 1 + playlist.length) % playlist.length;
    currentIndexRef.current = prevIdx;
    const prev = playlist[prevIdx];
    if (prev) {
      setCurrentTrack(prev);
      setCurrentIndex(prevIdx);
      setProgress(0);

      const active = activeDeckRef.current;
      // Hard-stop the other deck to prevent any audio overlap / echo
      stopDeck(otherDeck(active));
      loadOnDeck(active, prev, true, masterVolumeRef.current);
    }
  }, [cancelCrossfade, loadOnDeck, seekDeck, stopDeck]); // no `progress` dep — uses progressRef

  const toggleShuffle = useCallback(() => setIsShuffle(s => !s), []);
  const toggleRepeat = useCallback(() => setIsRepeat(r => !r), []);

  /** Set master volume — adjusts active deck (and both during crossfade) */
  const setVolume = useCallback((v: number) => {
    masterVolumeRef.current = v;
    setVolumeState(v);

    if (isCrossfadingRef.current) {
      const elapsed = (Date.now() - crossfadeStartRef.current) / 1000;
      const out = activeDeckRef.current;
      const inc = incomingDeckRef.current;
      // Scheduled (native) decks: re-schedule the rest of the EQ Mix at the new volume
      if (mixScheduledRef.current[out] || mixScheduledRef.current[inc]) scheduleEqMix(out, inc, elapsed);
      // Timer-driven decks pick up the new volume on the next tick; set it now too
      if (!mixScheduledRef.current[out]) setDeckVolume(out, v * outGainAt(elapsed));
      if (!mixScheduledRef.current[inc]) setDeckVolume(inc, v * inGainAt(elapsed));
    } else {
      setDeckVolume(activeDeckRef.current, v);
      // Also force-mute the inactive deck — prevents echo from leaked audio
      setDeckVolume(otherDeck(activeDeckRef.current), 0);
    }
  }, [setDeckVolume, scheduleEqMix]);

  /** Seek within current track */
  const seekTo = useCallback((t: number) => {
    // If crossfading, cancel it — user is interacting with the current track
    cancelCrossfade();

    const active = activeDeckRef.current;
    const engine = getDeckEngine(active).current;
    if (engine === 'soundcloud') {
      try { getSafeSc(active)?.seekTo(t * 1000); } catch { }
    } else {
      try { getYtPlayer(active)?.seekTo(t, true); } catch { }
    }
    setProgress(t);
  }, [cancelCrossfade]);

  const searchTracks = useCallback(async (q: string): Promise<Track[]> => {
    try {
      const res = await fetch(`${BASE}/search?q=${encodeURIComponent(q)}`, { headers: HEADERS });
      const data = await res.json();
      return (Array.isArray(data) ? data : (data.tracks || [])).map(sanitizeTrack).filter(Boolean) as Track[];
    } catch (e) {
      console.log('[Player] searchTracks error:', e);
      return [];
    }
  }, []);

  // ── Auto-start Radio: syncs with server-side radio clock ──────────────────
  // On first load, fetches what the station is currently playing and seeks to
  // the correct position. If no station state exists, starts from track 0 and
  // initializes the station clock. Enters radio mode automatically.

  /** Internal: start a track at a given position WITHOUT exiting radio mode */
  const startTrackInRadioMode = useCallback((track: Track, idx: number, seekSec: number) => {
    // DO NOT play if on the admin panel
    if (location.pathname.startsWith('/admin')) return;

    cancelCrossfade();

    playlistRef.current.forEach(t => seenIdsRef.current.add(t.id.videoId));
    currentIndexRef.current = idx;
    setCurrentIndex(idx);
    setCurrentTrack(track);
    setProgress(0);

    const active = activeDeckRef.current;
    // Hard-stop the other deck to prevent any audio overlap / echo
    stopDeck(otherDeck(active));
    loadOnDeck(active, track, true, masterVolumeRef.current);
    reportPlay(track);

    // Enter radio mode (don't use playTrack — it exits radio mode)
    setIsRadioMode(true);
    radioModeRef.current = true;

    // Start at the station's position. Native decks apply it as soon as the stream's metadata
    // loads, before any audio plays (no audible jump); embeds need time to buffer first.
    if (seekSec > 2) {
      if (isNativeDeck(active)) {
        seekDeck(active, seekSec);
        setProgress(seekSec);
      } else {
        const t0 = Date.now();
        setTimeout(() => {
          // Only if we're still on this track (it may have been skipped as unplayable)
          if (currentTrackRef.current?.id.videoId !== track.id.videoId) return;
          const at = seekSec + (Date.now() - t0) / 1000;
          seekDeck(activeDeckRef.current, at);
          setProgress(at);
        }, 2000);
      }
    }
  }, [cancelCrossfade, loadOnDeck, seekDeck, stopDeck, location.pathname]);

  // Pause playback automatically when entering admin
  useEffect(() => {
    if (location.pathname.startsWith('/admin') && isPlaying) {
      togglePlay();
    }
  }, [location.pathname, isPlaying, togglePlay]);

  useEffect(() => {
    if (location.pathname.startsWith('/admin')) return;
    if (autoStartedRef.current || !playerReady || !tracks.length) return;
    autoStartedRef.current = true;

    // Sync with server radio clock
    (async () => {
      try {
        const res = await fetch(`${BASE}/radio/now-playing`, { headers: HEADERS });
        const { state } = await res.json();

        if (state?.videoId) {
          const idx = tracks.findIndex(t => t.id.videoId === state.videoId);
          if (idx >= 0) {
            const elapsed = (Date.now() - state.startedAt) / 1000;
            const dur = state.durationSec || 0;
            const nextIdx = pickNextIndex(tracks.map(t => t.id.videoId), idx, {
              avoid: avoidIds(tracks.length), playable: i => !unplayableRef.current.has(tracks[i].id.videoId),
            });

            // If track is still playing (or we don't know its duration)
            if (dur <= 0 || elapsed < dur) {
              console.log(`[Radio] Syncing to station: "${tracks[idx].snippet.title}" at ${elapsed.toFixed(1)}s`);
              startTrackInRadioMode(tracks[idx], idx, elapsed);
              return;
            }

            // Track is over — play the next track
            console.log(`[Radio] Station track ended, advancing to: "${tracks[nextIdx].snippet.title}"`);
            startTrackInRadioMode(tracks[nextIdx], nextIdx, 0);

            // Update server with new track
            fetch(`${BASE}/radio/advance`, {
              method: 'POST',
              headers: { ...HEADERS, 'Content-Type': 'application/json' },
              body: JSON.stringify({ videoId: tracks[nextIdx].id.videoId, startedAt: Date.now(), durationSec: 0 }),
            }).catch(() => { });
            return;
          }
        }

        // No station state or track not found — initialize the radio
        console.log('[Radio] No station state found, initializing radio with:', tracks[0]?.snippet.title);
        startTrackInRadioMode(tracks[0], 0, 0);

        fetch(`${BASE}/radio/advance`, {
          method: 'POST',
          headers: { ...HEADERS, 'Content-Type': 'application/json' },
          body: JSON.stringify({ videoId: tracks[0].id.videoId, startedAt: Date.now(), durationSec: 0 }),
        }).catch(() => { });
      } catch (e) {
        console.log('[Radio] Server sync failed, starting from track 0:', e);
        startTrackInRadioMode(tracks[0], 0, 0);
      }
    })();
  }, [playerReady, tracks, startTrackInRadioMode]);

  // ── Live listeners: keep the station clock fresh (used at the next song change) ──
  useEffect(() => {
    if (!isRadioMode) return;
    const poll = () => fetch(`${BASE}/radio/now-playing`, { headers: HEADERS })
      .then(r => r.json())
      .then(({ state }) => { if (state?.videoId && state.startedAt) stationRef.current = state; })
      .catch(() => { });
    poll();
    const id = setInterval(poll, 30_000);
    return () => clearInterval(id);
  }, [isRadioMode]);

  // ── Duration reporting: once per track, tell the server how long it is ────
  useEffect(() => {
    if (!radioModeRef.current || !currentTrack || duration <= 0) return;
    const vid = currentTrack.id.videoId;
    if (lastDurationReportRef.current === vid) return;
    lastDurationReportRef.current = vid;

    fetch(`${BASE}/radio/report-duration`, {
      method: 'POST',
      headers: { ...HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify({ videoId: vid, durationSec: duration }),
    }).catch(() => { });
  }, [currentTrack, duration]);

  // ── Heartbeat: tell the server we're listening (every 30s) ────────────────
  // Includes Page Visibility API so mobile users with screen-off re-register
  // when they come back, preventing listener count drops on mobile.
  useEffect(() => {
    if (!isPlaying) return;
    const guestId = getGuestIdSync();
    const sendHeartbeat = () => {
      fetch(`${BASE}/radio/heartbeat`, {
        method: 'POST',
        headers: { ...HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ guestId }),
      }).catch(() => { });
    };
    sendHeartbeat(); // immediate
    const hbInterval = setInterval(sendHeartbeat, 60_000);

    // Re-send heartbeat when tab/app becomes visible again (mobile screen-on)
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') sendHeartbeat();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      clearInterval(hbInterval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [isPlaying]);

  // ── Listener count poll (every 45s) ───────────────────────────────────────
  useEffect(() => {
    const poll = () => {
      fetch(`${BASE}/radio/listeners`, { headers: HEADERS })
        .then(r => r.json())
        .then(d => { if (d?.count) setListenerCount(d.count); if (d?.totalVisitors != null) setTotalVisitors(d.totalVisitors); })
        .catch(() => { });
    };
    poll();
    const interval = setInterval(poll, 60_000);
    return () => clearInterval(interval);
  }, []);

  // ── "Back to LIVE" reminder toast after 5 min in personal mode ────────────
  // Uses sessionStorage so the "shown" flag survives page reloads within the
  // same tab session, preventing toast spam on refresh during personal mode.
  useEffect(() => {
    const SS_KEY = 'jc_live_toast_shown';
    if (isRadioMode) {
      // Reset when re-entering radio mode
      personalModeStartRef.current = 0;
      reminderShownRef.current = false;
      try { sessionStorage.removeItem(SS_KEY); } catch { }
      return;
    }
    // Check sessionStorage on entry — if already shown this session, don't re-arm
    try {
      if (sessionStorage.getItem(SS_KEY) === '1') {
        reminderShownRef.current = true;
      }
    } catch { }
    // Entered personal mode
    if (!personalModeStartRef.current) {
      personalModeStartRef.current = Date.now();
    }
    const timer = setTimeout(() => {
      if (!radioModeRef.current && !reminderShownRef.current && isPlaying) {
        reminderShownRef.current = true;
        try { sessionStorage.setItem(SS_KEY, '1'); } catch { }
        toast('🎵 The station is still live!', {
          description: 'Tap "Back to LIVE" in the player to rejoin the radio.',
          duration: 8000,
          action: {
            label: 'Back to LIVE',
            onClick: () => { backToLiveRef.current(); },
          },
        });
      }
    }, 5 * 60 * 1000); // 5 minutes
    return () => clearTimeout(timer);
  }, [isRadioMode, isPlaying]);

  // ── Back to Live: fetch server state and re-sync ──────────────────────────
  const backToLive = useCallback(async () => {
    const playlist = playlistRef.current;
    if (!playlist.length) return;

    try {
      const res = await fetch(`${BASE}/radio/now-playing`, { headers: HEADERS });
      const { state } = await res.json();

      if (state?.videoId) {
        const idx = playlist.findIndex(t => t.id.videoId === state.videoId);
        if (idx >= 0) {
          const elapsed = (Date.now() - state.startedAt) / 1000;
          const dur = state.durationSec || 0;
          const nextIdx = pickNextIndex(playlist.map(t => t.id.videoId), idx, {
            avoid: avoidIds(playlist.length), playable: i => !unplayableRef.current.has(playlist[i].id.videoId),
          });

          if (dur <= 0 || elapsed < dur) {
            console.log(`[Radio] Back to LIVE: "${playlist[idx].snippet.title}" at ${elapsed.toFixed(1)}s`);
            startTrackInRadioMode(playlist[idx], idx, elapsed);
            return;
          }

          // Track ended — play next
          startTrackInRadioMode(playlist[nextIdx], nextIdx, 0);
          fetch(`${BASE}/radio/advance`, {
            method: 'POST',
            headers: { ...HEADERS, 'Content-Type': 'application/json' },
            body: JSON.stringify({ videoId: playlist[nextIdx].id.videoId, startedAt: Date.now(), durationSec: 0 }),
          }).catch(() => { });
          return;
        }
      }

      // Fallback: no server state, just start from 0 in radio mode
      console.log('[Radio] Back to LIVE: no server state, starting from track 0');
      startTrackInRadioMode(playlist[0], 0, 0);
    } catch (e) {
      console.log('[Radio] Back to LIVE failed, starting from track 0:', e);
      startTrackInRadioMode(playlist[0], 0, 0);
    }
  }, [startTrackInRadioMode]);

  // Stable ref for backToLive so the toast action can call it
  const backToLiveRef = useRef(backToLive);
  useEffect(() => { backToLiveRef.current = backToLive; }, [backToLive]);

  // ═══════════════════════════════════════════════════════════════════════════
  //  MEDIA SESSION API — lock screen controls (iOS & Android)
  // ═══════════════════════════════════════════════════════════════════════════

  // ── Resume AudioContext on iOS (user gesture required) ────────────────────
  // audioCtxRef is declared above (normalization chain) and doubles as the iOS session context.
  const resumeAudioContext = useCallback(() => {
    const ctx = audioCtxRef.current;
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => { });
    }
  }, []);

  // Ref-based wrapper so togglePlay always calls latest + resumes AudioContext
  const originalTogglePlayRef = useRef(togglePlay);
  useEffect(() => { originalTogglePlayRef.current = togglePlay; }, [togglePlay]);

  const togglePlayWithAudioCtx = useCallback(() => {
    resumeAudioContext();
    originalTogglePlayRef.current();
  }, [resumeAudioContext]);

  // ── Set media metadata whenever the current track changes ─────────────────
  useEffect(() => {
    if (!('mediaSession' in navigator) || !currentTrack) return;
    const thumb = currentTrack.source === 'soundcloud'
      ? (currentTrack.snippet.thumbnails.high?.url ||
        currentTrack.snippet.thumbnails.medium?.url ||
        currentTrack.snippet.thumbnails.default?.url || '')
      : getMaxResThumbnail(currentTrack.id.videoId);
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: currentTrack.snippet.title,
        artist: currentTrack.snippet.channelTitle,
        album: 'Jersey Club Radio',
        artwork: thumb ? [
          { src: thumb, sizes: '96x96', type: 'image/jpeg' },
          { src: thumb, sizes: '128x128', type: 'image/jpeg' },
          { src: thumb, sizes: '256x256', type: 'image/jpeg' },
          { src: thumb, sizes: '512x512', type: 'image/jpeg' },
        ] : [],
      });
    } catch (e) {
      console.log('[MediaSession] metadata error:', e);
    }
  }, [currentTrack]);

  // ── Register action handlers (play/pause/next/prev) ───────────────────────
  const nextTrackRef = useRef(nextTrack);
  useEffect(() => { nextTrackRef.current = nextTrack; }, [nextTrack]);
  const prevTrackRef = useRef(prevTrack);
  useEffect(() => { prevTrackRef.current = prevTrack; }, [prevTrack]);

  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;

    const handlers: Array<[MediaSessionAction, MediaSessionActionHandler]> = [
      ['play', () => { resumeAudioContext(); originalTogglePlayRef.current(); }],
      ['pause', () => { originalTogglePlayRef.current(); }],
      ['nexttrack', () => { nextTrackRef.current(); }],
      ['previoustrack', () => { prevTrackRef.current(); }],
    ];

    for (const [action, handler] of handlers) {
      try { ms.setActionHandler(action, handler); } catch { }
    }

    return () => {
      for (const [action] of handlers) {
        try { ms.setActionHandler(action, null); } catch { }
      }
    };
  }, [resumeAudioContext]);

  // ── Sync playbackState with actual player state ───────────────────────────
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
    } catch { }
  }, [isPlaying]);

  // ── Position state update on 1-second interval while playing ──────────────
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;

    if (!isPlaying) {
      // Update position one final time on pause so scrubber stays accurate
      try {
        if (durationRef.current > 0) {
          navigator.mediaSession.setPositionState({
            duration: durationRef.current,
            playbackRate: 1,
            position: Math.min(progressRef.current, durationRef.current),
          });
        }
      } catch { }
      return;
    }

    const posInterval = setInterval(() => {
      try {
        const dur = durationRef.current;
        const pos = progressRef.current;
        if (dur > 0 && pos >= 0 && pos <= dur) {
          navigator.mediaSession.setPositionState({
            duration: dur,
            playbackRate: 1,
            position: pos,
          });
        }
      } catch { }
    }, 1000);

    return () => clearInterval(posInterval);
  }, [isPlaying]);

  return (
    <PlayerContext.Provider value={useMemo(() => ({
      tracks, newReleases, currentTrack, currentIndex,
      isPlaying, isShuffle, isRepeat, volume,
      isLoading, isRefreshing, isFetchingMore, playerReady,
      isRadioMode, listenerCount, totalVisitors,
      playTrack, togglePlay: togglePlayWithAudioCtx, nextTrack, prevTrack,
      toggleShuffle, toggleRepeat, setVolume, seekTo,
      refreshTracks, searchTracks,
      backToLive,
    }), [
      tracks, newReleases, currentTrack, currentIndex,
      isPlaying, isShuffle, isRepeat, volume,
      isLoading, isRefreshing, isFetchingMore, playerReady,
      isRadioMode, listenerCount, totalVisitors,
      playTrack, togglePlayWithAudioCtx, nextTrack, prevTrack,
      toggleShuffle, toggleRepeat, setVolume, seekTo,
      refreshTracks, searchTracks,
      backToLive,
    ])}>
      <PlayerProgressContext.Provider value={useMemo(() => ({ progress, duration }), [progress, duration])}>
        {children}
      </PlayerProgressContext.Provider>
    </PlayerContext.Provider>
  );
}