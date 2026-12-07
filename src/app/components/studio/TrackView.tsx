// The Studio's track view: track headers down the left, a bar timeline on the right, clips
// ("events") painted onto tracks. Draw paints a track's loop across bars and stretches clips,
// Select moves, trims and box-selects them, Erase cuts them, Hand drags the view. Above the bar
// numbers sit the loop region and the markers. Audio and instrument clips follow the Snap grid, so
// they can be cut and placed inside a bar; drum and chop clips stay on whole bars.
import { useEffect, useRef, useState } from 'react';
import { Plus, MoreVertical, Link2, Spline, Trash2, X } from 'lucide-react';
import { AUTO_PARAMS, autoParam, autoText, autoAt, setPt, movePt, removePts, hasAuto, type Auto, type AutoParam, type AutoPt } from '../../lib/auto';
import { paint, erase, split, phase, fadesOf, fadeGain, snapTo, floorTo, posLabel, lenLabel, markLabel, LANE_COLOR, type Ev, type Hit, type Mark } from '../../lib/studio';
import { C, Fader, Knob, Meter, Toggle, Waveform, Menu, clamp, toolBtn, toolStyle, type AudioTrack, type BeatTrack, type MenuItem } from './ui';
import { LOOP_MIME } from './Panels';
import { PAD_COLORS, type ChopStep } from '../../lib/chops';
import { BAR_TICKS, INSTS, type InstKind } from '../../lib/inst';

export const HEAD = 236; // px: the track header column
export const COMPACT_HEAD = 124; // on phones and narrow tablets
export const ROW = 66; // px: a track's height until it is dragged taller or shorter
export const ROW_MAX = 320;
export const PPB_MIN = 10, PPB_MAX = 640; // px per bar: the whole song on screen, down to single 16ths
const TILE = 1024; // px: a waveform is drawn in pieces this wide, so no canvas gets too big to draw
const MARK = '#D9CCF5'; // markers: pale, so they read apart from the loop (amber) and the start position (green)
export type Tool = 'draw' | 'select' | 'erase' | 'hand';
export type ClipRef = { id: string; start: number };
type Ghost = { id: string; idx: number; start: number; len: number; off?: number; kind: 'paint' | 'erase' | 'move' | 'resize' | 'trim' | 'extend' };

export function TrackView(p: {
  bars: number; ppb: number; tool: Tool; bpm: number; beat: BeatTrack; tracks: AudioTrack[]; kicks: Hit[];
  /** How many bars the drum pattern runs before it repeats */
  patBars: number;
  selectedId: string | null; onSelect: (id: string) => void; setEvents: (id: string, evs: Ev[]) => void;
  updateBeat: (patch: Partial<BeatTrack>) => void; updateTrack: (id: string, patch: Partial<AudioTrack>) => void; removeTrack: (id: string) => void;
  cursor: number; setCursor: (bar: number) => void; loopOn: boolean; region: Ev; setRegion: (r: Ev) => void;
  onDropFiles: (files: File[], bar: number) => void; onDropLoop: (id: string, bar: number) => void; onAddAudio: (files: File[]) => void;
  playheadRef: React.RefObject<HTMLDivElement | null>; scrollRef: React.RefObject<HTMLDivElement | null>;
  register: (id: string, el: HTMLElement | null) => void; onHint: (t: string) => void;
  /** The selected clips, each by track and start bar. The last one is the one being edited. */
  selection: ClipRef[]; onSelection: (c: ClipRef[]) => void;
  /** Move clips by this many bars (the selected ones, unless others are named), and delete the selected ones */
  moveSelection: (delta: number, refs?: ClipRef[]) => void; deleteSelection: () => void;
  /** The grid audio and instrument clips snap to, in bars. Drum and chop clips stay on whole bars. */
  snap: number;
  /** Zoom by a factor, keeping the point under clientX where it is on screen */
  onZoom: (factor: number, clientX?: number) => void;
  /** Track heights in px by track id. setHeight(null, h) sizes every track; a null height sets it back. */
  heights: Record<string, number>; setHeight: (id: string | null, h: number | null) => void;
  /** Markers on the ruler */
  marks: Mark[]; setMarks: (m: Mark[]) => void; onAddMark: (at: number) => void;
  /** Tie clips together so they select and move as one, and let them go again */
  onGroup: (refs: ClipRef[]) => void; onUngroup: (refs: ClipRef[]) => void;
  /** Automation lanes: which parameter's lane is open under each track, and the points on each line */
  autoShown: Record<string, AutoParam>; onShowAuto: (id: string, param: AutoParam | null) => void; onToggleAuto: (id: string) => void;
  setAuto: (id: string, param: AutoParam, pts: AutoPt[]) => void;
  /** Touch screens: taps add clips to the selection instead of replacing it */
  multi?: boolean;
  /** Bar where a recording is running, drawn as a growing red clip (on the track it is going onto, or a new row) */
  recording?: { id: string; start: number } | null;
  /** The add-track menu: an empty track, and a take recorded onto a new one. onRecord records into an empty track. */
  onAddTrack: () => void; onRecordNew: () => void; onRecord: (id: string) => void;
  /** A new instrument track. With fromId it plays that audio track's sound on the keys. */
  onAddInst: (kind?: InstKind, fromId?: string) => void;
  /** The right-click menu */
  onDuplicateTrack: (id: string) => void; onRenameTrack: (id: string) => void; onChopTrack: (id: string) => void; onDuplicateClip: (c: ClipRef) => void;
  /** The chop track, once a sample has been chopped */
  chops?: { track: BeatTrack; steps: ChopStep[]; name: string } | null; updateChops: (patch: Partial<BeatTrack>) => void;
  /** Song length, set from the top of the track list */
  barOptions: number[]; setBars: (b: number) => void;
  /** Narrow screens: a slim track header (mixing moves to the Mixer tab) */
  compact?: boolean;
}) {
  const H = p.compact ? COMPACT_HEAD : HEAD;
  const lastPointer = useRef<string>('mouse');
  const { bars, ppb, tool } = p;
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const [groupDelta, setGroupDelta] = useState<number | null>(null);
  const [fadeDraft, setFadeDraft] = useState<{ id: string; start: number; fi: number; fo: number } | null>(null);
  const [box, setBox] = useState<{ x0: number; x1: number; r0: number; r1: number } | null>(null);
  const [regionDraft, setRegionDraft] = useState<Ev | null>(null);
  const [dropBar, setDropBar] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; label: string; items: MenuItem[] } | null>(null);
  const [markDraft, setMarkDraft] = useState<{ id: string; at: number } | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const [panning, setPanning] = useState(false);
  const [autoDraft, setAutoDraft] = useState<{ id: string; param: AutoParam; pts: AutoPt[] } | null>(null);
  /** The part of the timeline on screen, in waveform tiles: only those are drawn */
  const [view, setView] = useState({ a: -1, b: 4 });
  const MK = p.compact ? 22 : 16, RULER = 36 + MK; // the ruler: loop strip, marker lane, bar numbers
  const minRow = p.compact ? 58 : 34;
  const fileInput = useRef<HTMLInputElement>(null);
  const timeline = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null);
  const width = bars * ppb, barSec = 240 / p.bpm;
  const barAtX = (clientX: number) => { const r = timeline.current!.getBoundingClientRect(); return clamp(Math.floor((clientX - r.left) / ppb), 0, bars - 1); };
  const posAtX = (clientX: number) => (clientX - timeline.current!.getBoundingClientRect().left) / ppb;
  const rows: { id: string; evs: Ev[] }[] = [{ id: 'beat', evs: p.beat.events }, ...(p.chops ? [{ id: 'chops', evs: p.chops.track.events }] : []), ...p.tracks.map(t => ({ id: t.id, evs: t.events }))];
  const rowH = (id: string) => clamp(p.heights[id] ?? ROW, minRow, ROW_MAX);
  /** Where each row starts, from the top of the first; the last entry is where the rows end */
  const tops = rows.reduce<number[]>((a, r) => [...a, a[a.length - 1] + rowH(r.id)], [0]);
  const rowAtY = (clientY: number) => {
    const y = clientY - content.current!.getBoundingClientRect().top - RULER;
    let i = 0; while (i < rows.length - 1 && y >= tops[i + 1]) i++;
    return i;
  };
  const isSel = (id: string, start: number) => p.selection.some(s => s.id === id && s.start === start);
  /** The grid a track's clips sit on */
  const q = (id: string) => (id === 'beat' || id === 'chops' ? 1 : p.snap);
  const has = (list: ClipRef[], c: ClipRef) => list.some(s => s.id === c.id && s.start === c.start);
  /** A clip and every clip grouped with it, on any track */
  const withGroup = (id: string, ev: Ev): ClipRef[] => (ev.grp ? rows.flatMap(r => r.evs.filter(v => v.grp === ev.grp).map(v => ({ id: r.id, start: v.start }))) : [{ id, start: ev.start }]);
  /** "bars 3 to 4" for a clip on bar lines, otherwise where it starts and ends inside the bars */
  const spanText = (ev: { start: number; len: number }) => (Number.isInteger(ev.start) && Number.isInteger(ev.len)
    ? `bars ${ev.start + 1} to ${ev.start + ev.len}` : `${posLabel(ev.start)} to ${posLabel(ev.start + ev.len)}, ${lenLabel(ev.len)} long`);
  /** Patterns and looping audio can start anywhere in their cycle; a one-off recording can't start before its beginning */
  const free = (id: string) => id === 'beat' || id === 'chops' || !!p.tracks.find(t => t.id === id)?.loop;

  /** Follow the pointer until it is released, then commit */
  const track = (move: (e: PointerEvent) => void, up: (e: PointerEvent) => void) => {
    const mv = (e: PointerEvent) => move(e);
    const done = (e: PointerEvent) => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', done); window.removeEventListener('pointercancel', done); up(e); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', done); window.addEventListener('pointercancel', done);
  };

  // The mouse wheel over the song zooms on the pointer (a pinch on a trackpad too). Shift + wheel
  // scrolls along the song, Alt + wheel (or Ctrl + Shift) scrolls the tracks; over the track headers
  // the wheel scrolls up and down as usual. Only the tiles of waveform on screen are drawn.
  const zoomNow = useRef(p.onZoom); zoomNow.current = p.onZoom;
  const headW = useRef(H); headW.current = H;
  useEffect(() => {
    const sc = p.scrollRef.current; if (!sc) return;
    const wheel = (e: WheelEvent) => {
      if (e.altKey || (e.ctrlKey && e.shiftKey)) { e.preventDefault(); sc.scrollTop += e.deltaY; return; }
      if (e.shiftKey) { e.preventDefault(); sc.scrollLeft += e.deltaY || e.deltaX; return; }
      if (!e.deltaY) return; // a sideways swipe scrolls along the song on its own
      if (!(e.ctrlKey || e.metaKey) && e.clientX < sc.getBoundingClientRect().left + headW.current) return;
      e.preventDefault();
      zoomNow.current(Math.exp(-clamp(e.deltaY, -120, 120) * 0.0025), e.clientX);
    };
    const seen = () => {
      const a = Math.floor(sc.scrollLeft / TILE) - 1, b = Math.ceil((sc.scrollLeft + sc.clientWidth) / TILE) + 1;
      setView(v => (v.a === a && v.b === b ? v : { a, b }));
    };
    seen();
    sc.addEventListener('wheel', wheel, { passive: false }); sc.addEventListener('scroll', seen, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(seen); ro?.observe(sc);
    return () => { sc.removeEventListener('wheel', wheel); sc.removeEventListener('scroll', seen); ro?.disconnect(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /** Drag the view around: the middle mouse button anywhere, or the Hand tool on the tracks */
  const panDown = (e: React.PointerEvent) => {
    const hand = tool === 'hand' && e.button === 0 && e.pointerType === 'mouse' && !!(e.target as HTMLElement).closest('[data-lane]');
    const sc = p.scrollRef.current;
    if (!sc || !(e.button === 1 || hand)) return;
    e.preventDefault(); e.stopPropagation();
    const x0 = e.clientX, y0 = e.clientY, l0 = sc.scrollLeft, t0 = sc.scrollTop;
    setPanning(true);
    track(m => { sc.scrollLeft = l0 - (m.clientX - x0); sc.scrollTop = t0 - (m.clientY - y0); }, () => setPanning(false));
  };
  /** Drag the bottom edge of a track's header to make the track taller or shorter */
  const sizeDown = (id: string, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const y0 = e.clientY, h0 = rowH(id);
    track(m => {
      const h = clamp(Math.round(h0 + m.clientY - y0), minRow, ROW_MAX);
      p.setHeight(m.shiftKey ? null : id, h); p.onHint(`${m.shiftKey ? 'Every track' : trackName(id)}: ${h} px tall. Double-click the edge to set it back.`);
    }, () => {});
  };
  /** A marker: a click moves the start there, a drag moves the marker along the grid */
  const markDown = (m: Mark, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const x0 = e.clientX; let at = m.at, moved = false;
    track(mv => {
      if (!moved && Math.abs(mv.clientX - x0) < 4) return;
      moved = true; at = clamp(snapTo(posAtX(mv.clientX), p.snap), 0, bars - p.snap); setMarkDraft({ id: m.id, at });
      p.onHint(`Marker ${markLabel(p.marks, m)}: ${posLabel(at)}`);
    }, () => {
      setMarkDraft(null);
      if (!moved) { p.setCursor(m.at); p.onHint(`The start is at marker ${markLabel(p.marks, m)}, ${posLabel(m.at)}. Drag a marker to move it, double-click it to name it.`); return; }
      if (at === m.at) return;
      if (p.marks.some(x => x.id !== m.id && x.at === at)) { p.onHint('A marker is already there.'); return; }
      p.setMarks(p.marks.map(x => (x.id === m.id ? { ...x, at } : x)).sort((a, b) => a.at - b.at));
    });
  };
  const dropMark = (m: Mark) => { p.setMarks(p.marks.filter(x => x.id !== m.id)); p.onHint(`Marker ${markLabel(p.marks, m)} removed. Undo brings it back.`); };
  const markMenu = (m: Mark, x: number, y: number) => setMenu({ x, y, label: `Marker ${markLabel(p.marks, m)}`, items: [
    { label: `Start from here (${posLabel(m.at)})`, onPick: () => p.setCursor(m.at) },
    { label: 'Name it', keys: 'F2', onPick: () => setNaming(m.id) },
    { label: 'Remove marker', keys: 'Del', danger: true, onPick: () => dropMark(m) },
    'sep', { label: 'Remove every marker', danger: true, disabled: p.marks.length < 2, onPick: () => p.setMarks([]) },
  ] });

  // ── Menus: what a track and a clip offer on a right-click (or from the track's own menu button) ──
  const trackItems = (id: string): MenuItem[] => {
    const t = p.tracks.find(x => x.id === id), row = rows.find(x => x.id === id), s = id === 'beat' ? p.beat : id === 'chops' ? p.chops?.track : t;
    if (!s || !row) return [];
    const set = (x: { mute?: boolean; solo?: boolean }) => (id === 'beat' ? p.updateBeat(x) : id === 'chops' ? p.updateChops(x) : p.updateTrack(id, x));
    return [
      ...(t?.blank ? [{ label: 'Record into this track', keys: 'R', onPick: () => p.onRecord(id) }] : []),
      ...(t ? [{ label: 'Duplicate track', onPick: () => p.onDuplicateTrack(id) }, { label: 'Rename', onPick: () => p.onRenameTrack(id) }] : []),
      { label: s.mute ? 'Unmute' : 'Mute', onPick: () => set({ mute: !s.mute }) },
      { label: s.solo ? 'Solo off' : 'Solo', onPick: () => set({ solo: !s.solo }) },
      { label: 'Select all its clips', disabled: !row.evs.length, onPick: () => p.onSelection(row.evs.map(e => ({ id, start: e.start }))) },
      { label: p.autoShown[id] ? 'Hide the envelope' : 'Envelope (volume, pan, filter or a send over the song)', keys: 'A', onPick: () => p.onToggleAuto(id) },
      ...(p.compact && p.autoShown[id] ? AUTO_PARAMS.map(x => ({ label: `${x.id === p.autoShown[id] ? '• ' : ''}${x.name} line${autoOf(id)?.[x.id]?.length ? ' (drawn)' : ''}`, onPick: () => p.onShowAuto(id, x.id) })) : []),
      ...(t && !t.blank && !t.inst ? [{ label: 'Chop to pads', onPick: () => p.onChopTrack(id) }, { label: 'Play it on the keys', onPick: () => p.onAddInst('sampler', id) }] : []),
      ...(t ? ['sep' as const, { label: 'Remove track', danger: true, onPick: () => p.removeTrack(id) }] : []),
    ];
  };
  const trackName = (id: string) => p.tracks.find(t => t.id === id)?.name ?? (id === 'beat' ? 'Beat' : 'Chops');
  const trackMenu = (id: string, x: number, y: number) => setMenu({ x, y, label: `${trackName(id)} track`, items: trackItems(id) });
  const clipMenu = (id: string, evs: Ev[], i: number, x: number, y: number) => {
    const ev = evs[i], many = isSel(id, ev.start) && p.selection.length > 1, team = withGroup(id, ev);
    // the nearest grid line to the pointer that is inside the clip
    const step = q(id), end = ev.start + ev.len, first = floorTo(ev.start, step) + step, last = Math.ceil(end / step - 1e-9) * step - step;
    const can = first < end - 1e-9, at = clamp(snapTo(posAtX(x), step), first, Math.max(first, last));
    if (!isSel(id, ev.start)) p.onSelection(team);
    setMenu({ x, y, label: `${trackName(id)} clip`, items: [
      { label: can ? `Split at ${posLabel(at)}` : step === 1 && (id === 'beat' || id === 'chops') ? 'Split (the clip is one bar)' : 'Split (pick a finer Snap to cut inside this clip)', disabled: !can, onPick: () => { p.setEvents(id, split(evs, at)); p.onSelection([{ id, start: at }]); } },
      { label: 'Duplicate clip', keys: 'Ctrl+D', onPick: () => p.onDuplicateClip({ id, start: ev.start }) },
      ...(many ? [{ label: `Group these ${p.selection.length} clips`, keys: 'Ctrl+G', onPick: () => p.onGroup(p.selection) }] : []),
      ...(ev.grp ? [{ label: 'Ungroup', keys: 'Ctrl+Shift+G', onPick: () => p.onUngroup(team) }] : []),
      { label: many ? `Delete ${p.selection.length} clips` : 'Delete clip', keys: 'Del', danger: true, onPick: many ? p.deleteSelection : () => { p.setEvents(id, evs.filter((_, k) => k !== i)); p.onSelection(p.selection.filter(s => !(s.id === id && s.start === ev.start))); } },
      'sep', ...trackItems(id),
    ] });
  };
  const addMenu = (e: React.MouseEvent) => {
    const b = e.currentTarget.getBoundingClientRect();
    setMenu({ x: b.left, y: b.bottom + 4, label: 'Add a track', items: [
      { label: 'Import audio or MIDI files…', onPick: () => fileInput.current?.click() },
      { label: 'Instrument track (piano roll)', onPick: () => p.onAddInst() },
      { label: 'Empty audio track', onPick: p.onAddTrack },
      { label: 'Record vocals on a new track', onPick: p.onRecordNew },
    ] });
  };

  const laneDown = (id: string, evs: Ev[], e: React.PointerEvent) => {
    lastPointer.current = e.pointerType;
    p.onSelect(id);
    if (e.button !== 0 || tool === 'hand') return;
    if (onLine(id, e)) { autoDown(id, p.autoShown[id]!, e); return; }
    if (p.tracks.find(t => t.id === id)?.blank) { p.onHint('This track is empty. Press R (or the mic button) to record into it from the start marker.'); return; }
    if (tool === 'select') {
      if (e.pointerType !== 'mouse') return; // a finger scrolls the song
      // Drag a box over clips to select them; a plain click on empty space clears the selection
      e.preventDefault();
      const x0 = posAtX(e.clientX), r0 = rowAtY(e.clientY), px0 = e.clientX, py0 = e.clientY, add = e.shiftKey || e.ctrlKey || e.metaKey;
      let b: typeof box = null;
      track(m => {
        if (!b && Math.abs(m.clientX - px0) + Math.abs(m.clientY - py0) < 4) return;
        b = { x0, x1: clamp(posAtX(m.clientX), 0, bars), r0, r1: rowAtY(m.clientY) }; setBox(b);
      }, () => {
        setBox(null);
        if (!b) { if (!add) p.onSelection([]); return; }
        const xa = Math.min(b.x0, b.x1), xb = Math.max(b.x0, b.x1), ra = Math.min(b.r0, b.r1), rb = Math.max(b.r0, b.r1);
        // a clip in the box brings the clips grouped with it
        const hit = rows.slice(ra, rb + 1).flatMap(r => r.evs.filter(ev => ev.start < xb && ev.start + ev.len > xa).flatMap(ev => withGroup(r.id, ev))).filter((c, k, all) => all.findIndex(o => o.id === c.id && o.start === c.start) === k);
        const next = add ? [...p.selection.filter(s => !hit.some(h => h.id === s.id && h.start === s.start)), ...hit] : hit;
        p.onSelection(next);
        if (next.length) p.onHint(`${next.length} clip${next.length > 1 ? 's' : ''} selected. Delete removes them, dragging one moves them all.`);
      });
      return;
    }
    e.preventDefault();
    // Draw and Erase work in cells of the track's grid: whole bars, or the Snap step on audio and instrument tracks
    const step = q(id), cell = (x: number) => clamp(floorTo(posAtX(x), step), 0, bars - step);
    const a = cell(e.clientX), kind = tool === 'draw' ? 'paint' : 'erase';
    let g: Ghost = { id, idx: -1, start: a, len: step, kind };
    setGhost(g);
    track(ev => {
      const b = cell(ev.clientX); g = { ...g, start: Math.min(a, b), len: Math.abs(b - a) + step }; setGhost(g);
      if (step < 1) p.onHint(`${kind === 'paint' ? 'Painting' : 'Cutting out'} ${posLabel(g.start)} to ${posLabel(g.start + g.len)} (${lenLabel(g.len)})`);
    }, () => { p.setEvents(id, kind === 'paint' ? paint(evs, { start: g.start, len: g.len }) : erase(evs, g.start, g.len)); setGhost(null); });
  };

  const evDown = (id: string, evs: Ev[], idx: number, e: React.PointerEvent) => {
    lastPointer.current = e.pointerType;
    if (tool === 'hand') return; // the Hand never edits: the press falls through and drags the view
    e.stopPropagation(); p.onSelect(id);
    if (e.button !== 0) return;
    if (onLine(id, e)) { autoDown(id, p.autoShown[id]!, e); return; }
    // a grouped clip stands for its whole group
    const ev = evs[idx], touch = e.pointerType !== 'mouse', mine = isSel(id, ev.start), team = withGroup(id, ev);
    if (tool === 'erase') { e.preventDefault(); p.setEvents(id, evs.filter((_, i) => i !== idx)); p.onSelection(p.selection.filter(s => !(s.id === id && s.start === ev.start))); return; }
    // Shift or Ctrl click (or the Multi switch on touch screens) adds and removes clips from the selection
    if (e.shiftKey || e.ctrlKey || e.metaKey || p.multi) {
      e.preventDefault();
      const next = [...p.selection.filter(s => !has(team, s)), ...(mine ? [] : team)];
      p.onSelection(next); p.onHint(`${next.length} clip${next.length === 1 ? '' : 's'} selected.`);
      return;
    }
    // On a touch screen the first tap only selects, so a swipe over a clip still scrolls the song
    if (touch && !mine) { p.onSelection(team); return; }
    e.preventDefault();
    const x = posAtX(e.clientX), grab = x - ev.start, chosen = mine ? p.selection : team;
    if (!mine) p.onSelection(team);
    if (chosen.length > 1) {
      // Several clips selected, or a group: dragging one moves them all. They keep to whole bars as
      // soon as a drum or chop clip is among them.
      const all = chosen.flatMap(s => rows.find(r => r.id === s.id)?.evs.filter(v => v.start === s.start) ?? []);
      const step = Math.max(...chosen.map(s => q(s.id)));
      const lo = Math.ceil(-Math.min(...all.map(v => v.start)) / step) * step, hi = Math.floor((bars - Math.max(...all.map(v => v.start + v.len))) / step) * step;
      let d = 0;
      track(m => {
        d = clamp(snapTo(posAtX(m.clientX) - grab - ev.start, step), lo, Math.max(lo, hi)); setGroupDelta(d);
        p.onHint(d === 0 ? `${all.length} clips selected` : `Moving ${all.length} clips ${lenLabel(Math.abs(d))} ${d > 0 ? 'later' : 'earlier'}`);
      }, () => { setGroupDelta(null); if (d) p.moveSelection(d, chosen); });
      return;
    }
    // Near an edge the clip is resized from that edge. In the middle, Draw stretches it out to where
    // you drag (it never moves), and Select moves it.
    const edge = Math.min(touch ? 22 : 12, (ev.len * ppb) / 3), off0 = ev.off ?? 0, end0 = ev.start + ev.len;
    const kind: Ghost['kind'] = (end0 - x) * ppb < edge ? 'resize' : grab * ppb < edge ? 'trim' : tool === 'draw' ? 'extend' : 'move';
    const step = q(id), minStart = free(id) ? 0 : Math.max(0, ev.start - off0); // a one-off can't start before its audio begins
    let g: Ghost = { id, idx, start: ev.start, len: ev.len, off: off0, kind };
    setGhost(g);
    track(m => {
      const px = posAtX(m.clientX);
      if (kind === 'resize') { const to = snapTo(px, step); g = { ...g, len: Math.min(to > ev.start + 1e-9 ? to : floorTo(ev.start, step) + step, bars) - ev.start }; }
      else if (kind === 'move') g = { ...g, start: clamp(snapTo(px - grab, step), 0, Math.max(0, bars - ev.len)) };
      else {
        const b = clamp(floorTo(px, step), 0, bars - step);
        const last = Math.ceil(end0 / step - 1e-9) * step - step; // the last grid line before the clip's end
        const start = kind === 'trim' ? clamp(snapTo(px, step), minStart, Math.max(minStart, last)) : Math.max(minStart, Math.min(ev.start, b));
        const end = kind === 'trim' ? end0 : Math.max(end0, b + step);
        g = { ...g, start, len: end - start, off: off0 + (start - ev.start) };
      }
      setGhost(g);
      p.onHint(kind === 'move' ? `Clip starts at ${posLabel(g.start)}` : `Clip: ${spanText(g)}${Number.isInteger(g.start) && Number.isInteger(g.len) ? ` (${lenLabel(g.len)})` : ''}`);
    }, () => {
      if (g.start !== ev.start || g.len !== ev.len) { p.setEvents(id, paint(evs.filter((_, i) => i !== idx), { ...ev, start: g.start, len: g.len, off: g.off })); p.onSelection([{ id, start: g.start }]); }
      setGhost(null);
    });
  };

  /** Drag a fade handle: the fade grows from that end of the clip, in 16ths of a bar */
  const fadeDown = (id: string, evs: Ev[], idx: number, side: 'in' | 'out', e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const ev = evs[idx], cur = fadesOf(ev);
    let d = { id, start: ev.start, ...cur };
    setFadeDraft(d);
    track(m => {
      const at = posAtX(m.clientX), snap = (v: number) => Math.round(v * 16) / 16;
      d = side === 'in' ? { ...d, fi: clamp(snap(at - ev.start), 0, ev.len - d.fo) } : { ...d, fo: clamp(snap(ev.start + ev.len - at), 0, ev.len - d.fi) };
      setFadeDraft(d); const v = side === 'in' ? d.fi : d.fo;
      p.onHint(`Fade ${side}: ${v === 0 ? 'none' : v >= 1 ? `${v} bar${v === 1 ? '' : 's'}` : `${v * 4} beat${v * 4 === 1 ? '' : 's'}`}. Pick its shape in the Clip tab.`);
    }, () => {
      setFadeDraft(null);
      if (d.fi !== cur.fi || d.fo !== cur.fo) p.setEvents(id, evs.map((v, i) => (i === idx ? { ...v, fi: d.fi || undefined, fo: d.fo || undefined } : v)));
    });
  };

  // The loop region: drag either end to stretch or shorten it. Outside it, drag out a new one.
  const regionDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const cur = p.region, end = cur.start + cur.len, x = posAtX(e.clientX), reach = (e.pointerType === 'mouse' ? 8 : 20) / ppb;
    const inside = x >= cur.start - reach && x <= end + reach;
    const mode = !inside ? 'new' : x >= cur.start + cur.len / 2 ? 'end' : 'start';
    const a = barAtX(e.clientX);
    let r: Ev = mode === 'new' ? { start: a, len: 1 } : cur, moved = mode === 'new';
    if (mode === 'new') setRegionDraft(r);
    track(m => {
      const px = posAtX(m.clientX);
      if (mode === 'new') { const b = barAtX(m.clientX); r = { start: Math.min(a, b), len: Math.abs(b - a) + 1 }; }
      else if (mode === 'end') r = { start: cur.start, len: clamp(Math.round(px), cur.start + 1, bars) - cur.start };
      else { const s = clamp(Math.round(px), 0, end - 1); r = { start: s, len: end - s }; }
      if (r.start !== cur.start || r.len !== cur.len) moved = true;
      setRegionDraft(r);
    }, () => {
      setRegionDraft(null);
      if (!moved) { p.onHint('Drag either end of the loop bar to make it longer or shorter. Drag outside it to draw a new loop.'); return; }
      p.setRegion(r); p.onHint(`Loop region: bars ${r.start + 1} to ${r.start + r.len}`);
    });
  };

  /** A clip's fade drawn over its waveform: the shaded part is what the fade takes away */
  const fadeShade = (ev: Ev, side: 'in' | 'out', len: number) => {
    const n = 24, shape = side === 'in' ? ev.fic : ev.foc;
    const pts = Array.from({ length: n + 1 }, (_, i) => `${(i / n) * 100},${(1 - fadeGain(shape, i / n, side === 'out')) * 100}`);
    return (
      <svg key={side} aria-hidden="true" data-fade-shade={side} viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute top-0 h-full" style={side === 'in' ? { left: 0, width: len * ppb } : { right: 0, width: len * ppb }}>
        <polygon points={side === 'in' ? `0,0 ${pts.join(' ')}` : `${pts.join(' ')} 100,0`} fill="rgba(7,5,12,0.62)" />
        <polyline points={pts.join(' ')} fill="none" stroke="#fff" strokeOpacity={0.85} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      </svg>
    );
  };

  /** The clips on one track, with the in-progress drag drawn over them */
  const clips = (id: string, evs: Ev[], color: string, label: string, body: (ev: Ev) => React.ReactNode, audio = false) => {
    const g = ghost?.id === id ? ghost : null;
    const shown = evs.map((ev, i) => ({ ev, i })).filter(x => !(g && g.kind !== 'paint' && g.kind !== 'erase' && g.idx === x.i));
    if (g && g.kind !== 'erase') shown.push({ ev: { ...(g.idx >= 0 ? evs[g.idx] : {}), start: g.start, len: g.len, off: g.idx >= 0 ? g.off : 0 }, i: -1 });
    return <>
      {shown.map(({ ev, i }) => {
        const on = i >= 0 && isSel(id, ev.start), solo = on && p.selection.length === 1;
        const shift = on && groupDelta != null ? groupDelta : 0;
        const fd = fadeDraft && fadeDraft.id === id && fadeDraft.start === ev.start ? fadeDraft : null;
        const { fi, fo } = fd ?? fadesOf(ev);
        return (
          <div key={i < 0 ? 'ghost' : `${ev.start}-${i}`}
            onPointerDown={e => (i >= 0 ? evDown(id, evs, i, e) : undefined)}
            onContextMenu={e => {
              e.preventDefault(); e.stopPropagation(); if (i < 0 || lastPointer.current !== 'mouse') return;
              clipMenu(id, evs, i, e.clientX, e.clientY);
            }}
            data-clip={id} data-selected={on ? '' : undefined} data-group={ev.grp || undefined}
            className={`absolute top-1 bottom-1 rounded-[4px] overflow-hidden ${tool === 'erase' ? 'cursor-not-allowed' : tool === 'draw' ? 'cursor-crosshair' : 'cursor-grab'} ${i >= 0 && tool !== 'hand' && (tool === 'erase' || on) ? 'touch-none' : ''}`}
            style={{ left: (ev.start + shift) * ppb, width: Math.max(2, ev.len * ppb - 1), background: `linear-gradient(180deg, ${color}38, ${color}12 70%)`, border: `1px solid ${color}`, opacity: i < 0 || shift ? 0.75 : 1, boxShadow: on ? '0 0 0 2px #fff, 0 0 12px rgba(255,255,255,0.35)' : undefined, zIndex: on ? 1 : undefined }}
            title={`${label}: ${spanText(ev)}. ${ev.grp ? 'Grouped: it selects and moves with its group. ' : ''}${tool === 'hand' ? 'Drag to move the view' : `${tool === 'draw' ? 'Drag from it to stretch it over more bars' : 'Drag to move'}, drag either edge to resize`}. Shift-click selects several. S splits at the start marker, Ctrl+D duplicates, Delete removes. Right-click for more.`}>
            <div className="h-4 px-1.5 text-[10px] font-bold truncate leading-4" style={{ background: color, color: '#07050C' }}>
              {ev.grp ? <Link2 className="inline w-3 h-3 mr-1 -mt-0.5" aria-hidden="true" /> : null}{label}{ev.semis ? ` (${ev.semis > 0 ? '+' : ''}${ev.semis})` : ''}
            </div>
            <div className="absolute inset-x-0 top-4 bottom-0 pointer-events-none">
              {body(ev)}
              {audio && fi > 0 && fadeShade(ev, 'in', fi)}
              {audio && fo > 0 && fadeShade(ev, 'out', fo)}
            </div>
            <span aria-hidden="true" className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize" style={{ background: `linear-gradient(270deg, transparent, ${color}66)` }} />
            <span aria-hidden="true" className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize" style={{ background: `linear-gradient(90deg, transparent, ${color}66)` }} />
            {audio && solo && tool !== 'erase' && (['in', 'out'] as const).map(side => (
              <span key={side} role="slider" tabIndex={-1} aria-label={`Fade ${side} length`} aria-valuemin={0} aria-valuemax={ev.len} aria-valuenow={side === 'in' ? fi : fo}
                onPointerDown={e => fadeDown(id, evs, i, side, e)} title={`Drag to fade ${side}`} data-fade={side}
                className="absolute top-4 w-3.5 h-3.5 -ml-[7px] rounded-sm cursor-ew-resize touch-none"
                style={{ left: clamp(side === 'in' ? fi * ppb : (ev.len - fo) * ppb, 20, Math.max(20, ev.len * ppb - 21)), background: '#fff', border: `2px solid ${color}`, boxShadow: '0 1px 3px rgba(0,0,0,0.6)' }} />
            ))}
          </div>
        );
      })}
      {g?.kind === 'erase' && <div aria-hidden="true" className="absolute top-1 bottom-1 rounded-[4px] pointer-events-none" style={{ left: g.start * ppb, width: g.len * ppb, background: 'rgba(255,51,85,0.25)', border: '1px dashed #FF3355' }} />}
    </>;
  };

  const beatBody = (ev: Ev) => Array.from({ length: Math.min(ev.len, 128) }, (_, j) => {
    const bar = phase(ev.start + j, ev, p.patBars);
    return p.kicks.filter(h => h.at >= bar * 16 && h.at < bar * 16 + 16).map((h, i) => (
      <span key={`${j}-${i}`} className="absolute bottom-1 w-[2px] rounded-[1px]" style={{ left: (j + (h.at - bar * 16) / 16) * ppb + 2, height: `${(h.vel / 127) * 80}%`, background: LANE_COLOR.kick }} />
    ));
  });

  const chopBody = (ev: Ev) => Array.from({ length: Math.min(ev.len, 128) }, (_, j) => {
    const half = phase(ev.start + j, ev, 2), steps = p.chops?.steps ?? [];
    return steps.slice(half * 16, half * 16 + 16).map((x, i) => x && (
      <span key={`${j}-${i}`} className="absolute top-1.5 bottom-1.5 rounded-[1px]" style={{ left: (j + i / 16) * ppb + 1, width: Math.max(2, ppb / 16 - 1.5), background: PAD_COLORS[x.pad], opacity: x.rat > 1 ? 1 : 0.8 }} />
    ));
  });

  const audioBody = (t: AudioTrack) => (ev: Ev) => {
    const ratio = t.lock && t.bpm > 0 ? p.bpm / t.bpm : 1;
    const loopBars = Math.max(0.01, t.buffer.duration / ratio / barSec), copy = loopBars * ppb, clipW = ev.len * ppb;
    // Where in the audio this clip starts: the first copy is drawn shifted left by that much
    const off = ev.off ?? 0, lead = t.loop ? ((off % loopBars) + loopBars) % loopBars : off;
    const reps = t.loop ? Math.min(256, Math.ceil((ev.len + lead) / loopBars)) : 1;
    const tiles = Math.max(1, Math.ceil(copy / TILE)), tw = copy / tiles, color = t.mute ? '#4B3F60' : t.color;
    // only what is inside the clip and near the screen is drawn, so a long song zoomed right in stays light
    const x0 = ev.start * ppb, seenA = view.a * TILE - x0, seenB = view.b * TILE - x0, h = rowH(t.id);
    return Array.from({ length: reps }, (_, k) => {
      const left = (k * loopBars - lead) * ppb;
      if (left + copy < Math.max(0, seenA) || left > Math.min(clipW, seenB)) return null;
      return (
        <div key={k} className="absolute top-0 bottom-0" style={{ left, width: copy }}>
          {k > 0 && <span aria-hidden="true" className="absolute left-0 top-0 w-0 h-0" style={{ borderLeft: '4px solid transparent', borderRight: '4px solid transparent', borderTop: `5px solid ${t.color}`, marginLeft: -4 }} />}
          {Array.from({ length: tiles }, (_, i) => (left + (i + 1) * tw < Math.max(0, seenA) || left + i * tw > Math.min(clipW, seenB) ? null : (
            <div key={i} className="absolute top-0 bottom-0" style={{ left: i * tw, width: tw }}><Waveform peaks={t.peaks} color={color} from={i / tiles} to={(i + 1) / tiles} w={Math.round(tw)} h={h} buffer={t.buffer} /></div>
          )))}
        </div>
      );
    });
  };

  // ── Envelopes: a parameter drawn as a line over the track itself. The line is grabbed where it
  // runs (or at its points); everything else on the track still works around it ──
  const PAD = 5; // px: the line keeps off the row's edges
  const autoOf = (id: string): Auto | undefined => (id === 'beat' ? p.beat.auto : id === 'chops' ? p.chops?.track.auto : p.tracks.find(t => t.id === id)?.auto);
  const envPts = (id: string, param: AutoParam) => (autoDraft?.id === id && autoDraft.param === param ? autoDraft.pts : autoOf(id)?.[param] ?? []);
  const yOfV = (v: number, h: number) => PAD + (1 - v) * (h - 2 * PAD);
  /** True when a press lands on the shown envelope (its line or a point), so the line is what gets edited, not a clip */
  const onLine = (id: string, e: React.PointerEvent) => {
    const param = p.autoShown[id];
    if (!param || tool === 'hand' || e.button !== 0) return false;
    if ((e.target as HTMLElement).closest('[data-auto-pt]')) return true;
    if (tool === 'draw') return true; // while the envelope is shown, Draw paints the line anywhere on the track
    const lane = (e.target as HTMLElement).closest('[data-lane]')?.getBoundingClientRect();
    if (!lane) return false;
    const pts = envPts(id, param), v = pts.length ? autoAt(pts, posAtX(e.clientX)) : autoParam(param).neutral;
    return Math.abs(e.clientY - lane.top - yOfV(v, rowH(id))) <= (e.pointerType === 'mouse' ? 8 : 16);
  };
  const autoDown = (id: string, param: AutoParam, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation(); p.onSelect(id);
    const name = trackName(id), lane = (e.target as HTMLElement).closest('[data-lane]')!.getBoundingClientRect(), h = rowH(id), info = autoParam(param);
    const saved = autoOf(id)?.[param] ?? [];
    const atOf = (x: number) => clamp(snapTo(posAtX(x), p.snap), 0, bars), vOf = (y: number) => clamp(1 - (y - lane.top - PAD) / (h - 2 * PAD), 0, 1);
    const tell = (at: number, v: number) => p.onHint(`${name} ${info.name.toLowerCase()}: ${autoText(param, v)} at ${posLabel(at)}`);
    const hit = (e.target as HTMLElement).closest<HTMLElement>('[data-auto-pt]'), idx = hit ? Number(hit.dataset.autoPt) : -1;
    let pts = saved;
    const draft = (next: AutoPt[]) => { pts = next; setAutoDraft({ id, param, pts: next }); };
    if (tool === 'erase') {
      // sweep away the points between where the press began and where it is now
      const a0 = posAtX(e.clientX);
      if (idx >= 0) draft(saved.filter((_, k) => k !== idx));
      track(m => draft(removePts(saved, a0, posAtX(m.clientX))), () => { setAutoDraft(null); if (pts.length !== saved.length) p.setAuto(id, param, pts); });
      return;
    }
    if (idx >= 0 || tool !== 'draw') {
      // a point: new where you pressed, or the one under the pointer; then it follows the drag
      let at = idx >= 0 ? saved[idx].at : atOf(e.clientX), v = idx >= 0 ? saved[idx].v : vOf(e.clientY);
      let cur = idx >= 0 ? saved : setPt(saved, at, v), i = cur.findIndex(x => x.at === at);
      draft(cur); tell(at, v);
      track(m => { at = atOf(m.clientX); v = vOf(m.clientY); cur = movePt(cur, i, at, v); i = cur.findIndex(x => x.at === at); draft(cur); tell(at, v); },
        () => { setAutoDraft(null); p.setAuto(id, param, cur); });
      return;
    }
    // Draw: a freehand line, one point per grid step the pointer passes
    let last = atOf(e.clientX), cur = setPt(saved, last, vOf(e.clientY));
    draft(cur); tell(last, vOf(e.clientY));
    track(m => {
      const at = atOf(m.clientX), v = vOf(m.clientY), step = p.snap, lo = Math.min(last, at), hi = Math.max(last, at);
      cur = removePts(cur, lo, hi);
      for (let x = lo; x <= hi + 1e-9; x += step) cur = setPt(cur, +x.toFixed(6), v);
      last = at; draft(cur); tell(at, v);
    }, () => { setAutoDraft(null); p.setAuto(id, param, cur); });
  };
  /** The envelope over a track: the shown line and its points, with the track's other lines faint behind it */
  const envelope = (id: string) => {
    const param = p.autoShown[id];
    if (!param) return null;
    const h = rowH(id), auto = autoOf(id), info = autoParam(param), pts = envPts(id, param), name = trackName(id);
    const path = (list: AutoPt[]) => (list.length ? [`M0,${yOfV(list[0].v, h)}`, ...list.map(x => `L${x.at * ppb},${yOfV(x.v, h)}`), `L${width},${yOfV(list[list.length - 1].v, h)}`].join(' ') : '');
    const base = yOfV(info.neutral, h), line = path(pts);
    const removeAt = (i: number) => p.setAuto(id, param, pts.filter((_, k) => k !== i));
    return <>
      <svg width={width} height={h} className="absolute inset-0 pointer-events-none z-[2]" aria-hidden="true" data-auto-lane={id} data-auto-param={param}>
        {AUTO_PARAMS.filter(x => x.id !== param && auto?.[x.id]?.length).map(x => <path key={x.id} d={path(auto![x.id]!)} fill="none" stroke={x.color} strokeOpacity={0.4} strokeWidth={1} strokeDasharray="4 3" />)}
        <line x1={0} x2={width} y1={base} y2={base} stroke={info.color} strokeOpacity={0.5} strokeDasharray="3 4" />
        {line && <>
          <path d={`${line} L${width},${base} L0,${base} Z`} fill={info.color} fillOpacity={0.12} />
          <path d={line} fill="none" stroke="#07050C" strokeOpacity={0.7} strokeWidth={4} strokeLinejoin="round" />
          <path d={line} fill="none" stroke={info.color} strokeWidth={2} strokeLinejoin="round" />
        </>}
      </svg>
      {pts.map((x, i) => (
        <span key={i} data-auto-pt={i} role="slider" tabIndex={-1} aria-label={`${name} ${info.name.toLowerCase()} point ${i + 1}`} aria-valuemin={0} aria-valuemax={1} aria-valuenow={+x.v.toFixed(3)} aria-valuetext={`${autoText(param, x.v)} at ${posLabel(x.at)}`}
          onPointerDown={e => autoDown(id, param, e)}
          onDoubleClick={e => { e.stopPropagation(); removeAt(i); }}
          onContextMenu={e => { e.preventDefault(); e.stopPropagation(); setMenu({ x: e.clientX, y: e.clientY, label: `${name} ${info.name.toLowerCase()} envelope`, items: [
            { label: 'Remove this point', onPick: () => removeAt(i) },
            { label: 'Clear the line', danger: true, onPick: () => p.setAuto(id, param, []) },
            { label: 'Hide the envelope', keys: 'A', onPick: () => p.onShowAuto(id, null) },
          ] }); }}
          title={`${info.name}: ${autoText(param, x.v)} at ${posLabel(x.at)}. Drag to move it, double-click to remove it.`}
          className={`absolute w-3 h-3 -ml-1.5 -mt-1.5 rounded-full touch-none z-[3] ${tool === 'hand' ? 'pointer-events-none' : tool === 'erase' ? 'cursor-not-allowed' : 'cursor-grab'}`}
          style={{ left: x.at * ppb, top: yOfV(x.v, h), background: '#fff', border: `2px solid ${info.color}`, boxShadow: '0 1px 3px rgba(0,0,0,0.6)' }} />
      ))}
    </>;
  };
  /** The envelope's controls in the track's header: which line is shown, clear it, hide it */
  const envHead = (id: string, name: string) => {
    const param = p.autoShown[id]!, auto = autoOf(id), info = autoParam(param), pts = auto?.[param] ?? [];
    return (
      <div className="flex items-center gap-1" data-auto-head={id}>
        <Spline className="w-3.5 h-3.5 shrink-0" aria-hidden="true" style={{ color: info.color }} />
        <select value={param} onChange={e => p.onShowAuto(id, e.target.value as AutoParam)} aria-label={`${name} automation lane`} title="Which line is shown on the track. A dot marks the ones with points."
          className="h-6 px-1 rounded text-[11px] text-white flex-1 min-w-0" style={{ background: C.well, border: `1px solid ${C.line}` }}>
          {AUTO_PARAMS.map(x => <option key={x.id} value={x.id}>{x.name}{auto?.[x.id]?.length ? ' •' : ''}</option>)}
        </select>
        <button onClick={() => p.setAuto(id, param, [])} disabled={!pts.length} aria-label={`Clear ${name} ${info.name.toLowerCase()} automation`} title="Clear this line" className="w-6 h-6 rounded flex items-center justify-center text-[#A99DBF] hover:text-white disabled:opacity-40" style={toolStyle}><Trash2 className="w-3 h-3" aria-hidden="true" /></button>
        <button onClick={() => p.onShowAuto(id, null)} aria-label={`Hide ${name} automation`} title="Hide the envelope (its lines still play)" className="w-6 h-6 rounded flex items-center justify-center text-[#A99DBF] hover:text-white" style={toolStyle}><X className="w-3 h-3" aria-hidden="true" /></button>
      </div>
    );
  };
  /** The bottom edge of a track's header: drag it to size the track */
  const sizer = (id: string, name: string) => (
    <div role="separator" aria-orientation="horizontal" tabIndex={0} aria-label={`${name} track height`} aria-valuenow={rowH(id)} aria-valuemin={minRow} aria-valuemax={ROW_MAX} data-row-size={id}
      title="Drag down to make this track taller, up to make it shorter. Shift-drag sizes every track. Double-click sets it back."
      className={`absolute left-0 right-0 bottom-0 ${p.compact ? 'h-2.5' : 'h-1.5'} cursor-ns-resize touch-none hover:bg-[#9D00FF] focus-visible:bg-[#C77DFF] focus-visible:outline-none`}
      onPointerDown={e => sizeDown(id, e)} onDoubleClick={e => { e.stopPropagation(); p.setHeight(e.shiftKey ? null : id, null); }}
      onKeyDown={e => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); p.setHeight(id, clamp(rowH(id) + (e.key === 'ArrowDown' ? 12 : -12), minRow, ROW_MAX)); } }} />
  );
  const head = (num: number, id: string, name: string, sub: string, color: string, s: { vol: number; pan: number; mute: boolean; solo: boolean }, set: (x: Partial<typeof s>) => void) => p.compact ? (
    <div className="sticky left-0 z-10 shrink-0 px-2 py-1.5 flex flex-col justify-between overflow-hidden"
      style={{ width: H, background: p.selectedId === id ? '#1C1530' : C.panel, borderRight: `1px solid ${C.line}`, boxShadow: `inset 3px 0 0 ${p.selectedId === id ? color : `${color}66`}` }}
      onPointerDown={() => p.onSelect(id)} onContextMenu={e => { e.preventDefault(); trackMenu(id, e.clientX, e.clientY); }} title={sub}>
      <div className="flex items-center gap-1 min-w-0">
        <span className="text-[10px] font-bold font-mono shrink-0" style={{ color }}>{num}</span>
        <span className="text-xs font-bold truncate">{name}</span>
      </div>
      <div className="flex items-center gap-1">
        <Toggle on={s.mute} onClick={() => set({ mute: !s.mute })} label={`Mute ${name}`} color={C.hot}>M</Toggle>
        <Toggle on={s.solo} onClick={() => set({ solo: !s.solo })} label={`Solo ${name}`} color={C.amber}>S</Toggle>
        <button onClick={e => { const b = e.currentTarget.getBoundingClientRect(); trackMenu(id, b.left, b.bottom + 4); }} aria-label={`More for ${name}`} aria-haspopup="menu" className="w-7 h-7 rounded flex items-center justify-center text-[#A99DBF]"><MoreVertical className="w-4 h-4" aria-hidden="true" /></button>
      </div>
      <Meter id={id} register={p.register} className="h-1" />
      {sizer(id, name)}
    </div>
  ) : (
    <div className="sticky left-0 z-10 shrink-0 px-2 py-1.5 flex flex-col gap-1 cursor-default overflow-hidden"
      style={{ width: H, background: p.selectedId === id ? '#1C1530' : C.panel, borderRight: `1px solid ${C.line}`, boxShadow: p.selectedId === id ? `inset 3px 0 0 ${color}` : `inset 3px 0 0 ${color}66` }}
      onPointerDown={() => p.onSelect(id)} onContextMenu={e => { e.preventDefault(); trackMenu(id, e.clientX, e.clientY); }}>
      <div className="flex items-center gap-1.5 min-w-0">
        <span className="w-5 h-5 rounded text-[10px] font-bold flex items-center justify-center shrink-0 font-mono" style={{ background: C.well, color }}>{num}</span>
        <div className="min-w-0 flex-1 leading-tight">
          <span className="block text-xs font-bold truncate" title={name}>{name}</span>
          <span className="block text-[10px] text-[#8F82A8] truncate">{sub}</span>
        </div>
        <Toggle on={s.mute} onClick={() => set({ mute: !s.mute })} label={`Mute ${name}`} color={C.hot}>M</Toggle>
        <Toggle on={s.solo} onClick={() => set({ solo: !s.solo })} label={`Solo ${name}`} color={C.amber}>S</Toggle>
        <button onClick={() => p.onToggleAuto(id)} aria-pressed={!!p.autoShown[id]} aria-label={`Automation for ${name}${hasAuto(autoOf(id)) ? ' (drawn)' : ''}`} title={`Envelopes: draw ${name}’s volume, pan, filter or sends over the song (A)`}
          className="w-5 h-6 rounded flex items-center justify-center hover:text-white relative" style={{ color: p.autoShown[id] ? color : '#8F82A8' }}>
          <Spline className="w-3.5 h-3.5" aria-hidden="true" />
          {hasAuto(autoOf(id)) && <span aria-hidden="true" className="absolute top-0.5 right-0 w-1.5 h-1.5 rounded-sm" style={{ background: color }} />}
        </button>
        <button onClick={e => { const b = e.currentTarget.getBoundingClientRect(); trackMenu(id, b.left, b.bottom + 4); }} aria-label={`More for ${name}`} aria-haspopup="menu" title="Duplicate, rename, remove and more (or right-click the track)" className="w-5 h-6 rounded flex items-center justify-center text-[#8F82A8] hover:text-white"><MoreVertical className="w-3.5 h-3.5" aria-hidden="true" /></button>
      </div>
      {/* a track dragged down to a sliver keeps its name, mute and solo; the fader (or the envelope's controls) comes back as it grows */}
      {rowH(id) >= 58 && p.autoShown[id] && envHead(id, name)}
      {rowH(id) >= 58 && !p.autoShown[id] && <div className="flex items-center gap-2">
        <Fader value={s.vol} max={1.25} reset={0.8} length={104} onChange={v => set({ vol: v })} label={`${name} volume`} color={color} format={v => `${Math.round(v * 100)}%`} onHint={p.onHint} />
        <Knob size={20} bipolar value={s.pan} min={-1} max={1} reset={0} onChange={v => set({ pan: Math.abs(v) < 0.04 ? 0 : v })} label={`${name} pan`} color="#8FA8FF" format={v => (Math.abs(v) < 0.04 ? 'centre' : `${Math.round(Math.abs(v) * 100)}% ${v < 0 ? 'left' : 'right'}`)} onHint={p.onHint} />
        <Meter id={id} register={p.register} className="flex-1 h-1.5" />
      </div>}
      {sizer(id, name)}
    </div>
  );

  const lane = (id: string, evs: Ev[], children: React.ReactNode) => (
    <div className={`relative ${tool === 'hand' ? (panning ? 'cursor-grabbing' : 'cursor-grab') : ''}`} data-lane={id} style={{ width, background: p.selectedId === id ? 'rgba(157,0,255,0.05)' : undefined, touchAction: tool === 'select' || tool === 'hand' ? 'pan-x pan-y' : 'none' }} onPointerDown={e => laneDown(id, evs, e)}
      onContextMenu={e => { e.preventDefault(); if (lastPointer.current === 'mouse') trackMenu(id, e.clientX, e.clientY); }}>{children}{envelope(id)}</div>
  );
  const rowStyle = (id: string) => ({ height: rowH(id), borderBottom: `1px solid ${C.lineSoft}` });
  // bar lines, beat lines (and 16ths once there is room for them), and every other 4 bars a faint band so phrases read at a glance
  const fine = ppb >= 192;
  const gridBg = {
    backgroundImage: `linear-gradient(90deg, ${C.line} 1px, transparent 1px), linear-gradient(90deg, ${ppb >= 32 ? C.lineSoft : 'transparent'} 1px, transparent 1px), ${fine ? 'linear-gradient(90deg, rgba(255,255,255,0.035) 1px, transparent 1px), ' : ''}linear-gradient(90deg, rgba(255,255,255,0.022) 50%, transparent 50%)`,
    backgroundSize: `${ppb}px 100%, ${ppb / 4}px 100%, ${fine ? `${ppb / 16}px 100%, ` : ''}${ppb * 8}px 100%`,
    backgroundPosition: Array(fine ? 4 : 3).fill(`${H}px 0`).join(', '), backgroundRepeat: Array(fine ? 4 : 3).fill('repeat-y').join(', '),
  };
  const region = regionDraft ?? p.region;
  /** An instrument clip: its notes, small, the pattern repeating bar after bar */
  const instBody = (t: AudioTrack) => (ev: Ev) => {
    const inst = t.inst!, ns = inst.notes;
    if (!ns.length) return null;
    const hi = Math.max(...ns.map(x => x.n)), span = Math.max(8, hi - Math.min(...ns.map(x => x.n)) + 1), color = t.mute ? '#4B3F60' : t.color;
    // the pattern runs on from wherever the clip was cut: bar j of it sits j - off bars into the clip
    const off = ev.off ?? 0, j0 = Math.floor(off), count = Math.max(0, Math.min(129, Math.ceil(off + ev.len) - j0));
    return Array.from({ length: count }, (_, k) => {
      const j = j0 + k - off, bar = (((j0 + k) % inst.bars) + inst.bars) % inst.bars;
      return ns.map((x, i) => (Math.floor(x.t / BAR_TICKS) !== bar ? null : (
        <span key={`${k}-${i}`} className="absolute rounded-[1px]" style={{ left: (j + x.t / BAR_TICKS - bar) * ppb + 1, width: Math.max(2, (x.len / BAR_TICKS) * ppb - 1), top: `${10 + ((hi - x.n) / span) * 78}%`, height: `${Math.max(5, 78 / span)}%`, background: color, opacity: 0.5 + x.v * 0.5 }} />
      )));
    });
  };
  const instText = (t: AudioTrack) => (t.inst!.kind === 'sampler' ? `plays ${p.tracks.find(x => x.id === t.inst!.srcId)?.name ?? 'one of your sounds'}` : INSTS[t.inst!.kind].name);
  const tempoText = (t: AudioTrack) => `${t.bpm ? `${Math.round(t.bpm * 10) / 10} BPM` : 'tempo unknown'}${t.lock ? (t.mode === 'speed' ? ', speed-up' : ', follows tempo') : ', free'}`;

  return (
    <div ref={p.scrollRef} className="relative h-full overflow-auto" data-tool={tool} style={{ background: C.frame, cursor: panning ? 'grabbing' : undefined }}
      onPointerDownCapture={panDown} onMouseDownCapture={e => { if (e.button === 1) e.preventDefault(); }}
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
      <div ref={content} className="relative" style={{ width: H + width, minHeight: '100%', ...gridBg }}>
        {/* Ruler: loop strip above bar numbers */}
        <div className="sticky top-0 z-20 flex" style={{ height: RULER, background: C.panel, borderBottom: `1px solid ${C.line}` }}>
          <div className="sticky left-0 z-30 shrink-0 px-2 flex items-center gap-1.5" style={{ width: H, background: C.panel, borderRight: `1px solid ${C.line}` }}>
            <span className="text-[11px] font-bold text-white">Tracks</span>
            {!p.compact && (
              <select value={bars} onChange={e => p.setBars(Number(e.target.value))} aria-label="Song length" title="Song length: how many bars the timeline holds"
                className="h-6 px-1 rounded text-[11px] text-white" style={{ background: C.well, border: `1px solid ${C.line}` }}>
                {p.barOptions.map(b => <option key={b} value={b}>{b} bars</option>)}
              </select>
            )}
            <button onClick={addMenu} aria-haspopup="menu" aria-label="Add a track" title="Add a track: import files, start an empty one, or record vocals" className={`${toolBtn} h-6 ml-auto whitespace-nowrap`} style={toolStyle}>
              <Plus className="w-3 h-3" aria-hidden="true" /> Track
            </button>
            <input ref={fileInput} type="file" accept="audio/*,.mid,.midi" multiple tabIndex={-1} aria-label="Import audio or MIDI files" className="sr-only" onChange={e => { if (e.target.files) p.onAddAudio(Array.from(e.target.files)); e.target.value = ''; }} />
          </div>
          <div ref={timeline} className="relative" style={{ width }}>
            <div className="absolute inset-x-0 top-0 h-3.5 cursor-pointer touch-none" onPointerDown={regionDown} data-loop-strip="" title="The loop region. Drag either end to make it longer or shorter, or drag outside it to draw a new one."
              style={{ background: C.well, borderBottom: `1px solid ${C.lineSoft}` }}>
              <div aria-hidden="true" data-loop-region="" className="absolute top-0.5 bottom-0.5 rounded-sm cursor-ew-resize" style={{ left: region.start * ppb, width: region.len * ppb, background: p.loopOn ? C.amber : '#5A4A2A' }}>
                <span className="absolute left-0 top-0 bottom-0 w-1 rounded-l-sm" style={{ background: p.loopOn ? '#fff' : '#A99DBF' }} />
                <span className="absolute right-0 top-0 bottom-0 w-1 rounded-r-sm" style={{ background: p.loopOn ? '#fff' : '#A99DBF' }} />
              </div>
            </div>
            {/* Markers: named places in the song */}
            <div className="absolute inset-x-0" data-marker-lane="" style={{ top: 14, height: MK, borderBottom: `1px solid ${C.lineSoft}` }}
              onDoubleClick={e => p.onAddMark(clamp(snapTo(posAtX(e.clientX), p.snap), 0, bars - p.snap))}
              onContextMenu={e => {
                e.preventDefault(); const at = clamp(snapTo(posAtX(e.clientX), p.snap), 0, bars - p.snap);
                setMenu({ x: e.clientX, y: e.clientY, label: 'Markers', items: [{ label: `Add a marker at ${posLabel(at)}`, keys: 'K', onPick: () => p.onAddMark(at) }, { label: 'Remove every marker', danger: true, disabled: !p.marks.length, onPick: () => p.setMarks([]) }] });
              }}
              title="Markers. Double-click to drop one here, or press K to drop one where the song is playing.">
              {!p.marks.length && <span className="sticky inline-block whitespace-nowrap px-1.5 text-[10px] pointer-events-none" style={{ left: H + 6, lineHeight: `${MK - 1}px`, color: C.faint }}>{p.compact ? 'Double-tap here to add a marker' : 'Double-click here to add a marker, or press K while it plays'}</span>}
              {p.marks.map(m => {
                const at = markDraft?.id === m.id ? markDraft.at : m.at, text = markLabel(p.marks, m);
                return (
                  <div key={m.id} data-marker={m.id} className="absolute top-0 bottom-0" style={{ left: at * ppb, zIndex: naming === m.id ? 2 : 1 }}>
                    {naming === m.id ? (
                      <input autoFocus defaultValue={m.name} maxLength={40} aria-label={`Name for marker ${text}`} placeholder="Name"
                        className="w-28 px-1 text-[11px] rounded-sm text-white" style={{ height: MK - 1, background: C.well, border: `1px solid ${MARK}` }}
                        onPointerDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}
                        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.currentTarget.value = m.name; e.currentTarget.blur(); } }}
                        onBlur={e => { const name = e.target.value.trim(); setNaming(null); if (name !== m.name) p.setMarks(p.marks.map(x => (x.id === m.id ? { ...x, name } : x))); }} />
                    ) : (
                      <button type="button" onPointerDown={e => markDown(m, e)} onDoubleClick={e => { e.stopPropagation(); setNaming(m.id); }}
                        onContextMenu={e => { e.preventDefault(); e.stopPropagation(); markMenu(m, e.clientX, e.clientY); }}
                        onKeyDown={e => {
                          if (e.key === 'Enter') { e.preventDefault(); p.setCursor(m.at); }
                          else if (e.key === 'F2') { e.preventDefault(); setNaming(m.id); }
                          else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); e.stopPropagation(); dropMark(m); }
                          else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                            e.preventDefault(); e.stopPropagation();
                            const to = clamp(m.at + (e.key === 'ArrowLeft' ? -p.snap : p.snap), 0, bars - p.snap);
                            if (!p.marks.some(x => x.at === to)) p.setMarks(p.marks.map(x => (x.id === m.id ? { ...x, at: to } : x)).sort((a, b) => a.at - b.at));
                          }
                        }}
                        aria-label={`Marker ${text} at ${posLabel(m.at)}`} title={`Marker ${text}, ${posLabel(m.at)}. Click to start from here. Drag to move it, double-click to name it, right-click for more.`}
                        className="block max-w-[132px] min-w-[16px] px-1 rounded-r-sm text-[10px] font-bold truncate cursor-pointer touch-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
                        style={{ height: MK - 1, lineHeight: `${MK - 1}px`, background: MARK, color: '#07050C' }}>{text}</button>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="absolute inset-x-0 bottom-0 cursor-pointer" style={{ top: 14 + MK }} onPointerDown={e => { p.setCursor(clamp(floorTo(posAtX(e.clientX), p.snap), 0, bars - p.snap)); }} title="Click to move the start position">
              {Array.from({ length: bars }, (_, b) => (
                <span key={b} className="absolute top-0 bottom-0 pl-1 pt-1 text-[10px] font-mono" style={{ left: b * ppb, width: ppb, borderLeft: `1px solid ${b % 4 === 0 ? '#4A3D66' : C.line}`, color: b % 4 === 0 ? C.text : '#A99DBF' }}>
                  {(ppb >= 28 || b % 4 === 0) ? b + 1 : ''}
                  {ppb >= 40 && [1, 2, 3].map(q => <span key={q} aria-hidden="true" className="absolute bottom-0 w-px h-1.5" style={{ left: (q * ppb) / 4, background: C.line }} />)}
                  {/* zoomed in, each beat is numbered too */}
                  {ppb >= 240 && [1, 2, 3].map(q => <span key={`n${q}`} aria-hidden="true" className="absolute top-1" style={{ left: (q * ppb) / 4 + 3, color: C.faint }}>{b + 1}.{q + 1}</span>)}
                </span>
              ))}
              <span aria-hidden="true" className="absolute bottom-0 w-0 h-0" style={{ left: p.cursor * ppb - 5, borderLeft: '5px solid transparent', borderRight: '5px solid transparent', borderBottom: `7px solid ${C.lcd}` }} />
            </div>
          </div>
        </div>

        {/* Beat track */}
        <div className="flex" style={rowStyle('beat')}>
          {head(1, 'beat', 'Beat', 'drum pattern from the beat editor', C.accent, p.beat, p.updateBeat)}
          {lane('beat', p.beat.events, clips('beat', p.beat.events, '#B44DFF', 'Beat', beatBody))}
        </div>

        {/* Chops track */}
        {p.chops && (
          <div className="flex" style={rowStyle('chops')}>
            {head(2, 'chops', 'Chops', `pads from ${p.chops.name}`, '#FF4FA3', p.chops.track, p.updateChops)}
            {lane('chops', p.chops.track.events, clips('chops', p.chops.track.events, '#FF4FA3', 'Chops', chopBody))}
          </div>
        )}

        {/* Audio tracks */}
        {p.tracks.map((t, i) => (
          <div key={t.id} className="flex" style={rowStyle(t.id)}>
            {head(i + (p.chops ? 3 : 2), t.id, t.name, t.inst ? instText(t) : tempoText(t), t.color, t, x => p.updateTrack(t.id, x))}
            {lane(t.id, t.events, <>
              {t.blank && p.recording?.id !== t.id && (
                <span data-blank="" className="sticky inline-flex items-center h-full text-[11px] pointer-events-none" style={{ left: H + 12, color: C.faint }}>
                  Empty track. Press R or the mic button to record here from the start marker.
                </span>
              )}
              {clips(t.id, t.events, t.color, t.name, t.inst ? instBody(t) : audioBody(t), true)}
            </>)}
          </div>
        ))}

        {/* A take being recorded */}
        {p.recording && <div aria-hidden="true" className="absolute pointer-events-none rounded-[4px] z-[4]" style={{ top: RULER + (tops[rows.findIndex(r => r.id === p.recording!.id)] ?? tops[rows.length]) + 4, height: (rows.some(r => r.id === p.recording!.id) ? rowH(p.recording.id) : ROW) - 8, left: H + p.recording.start * ppb, width: 'var(--rec-w, 0px)', background: 'rgba(255,51,85,0.25)', border: '1px solid #FF3355' }}>
          <div className="h-4 px-1.5 text-[10px] font-bold leading-4 truncate" style={{ background: '#FF3355', color: '#07050C' }}>Recording</div>
        </div>}

        {/* Drop row */}
        <div className="flex" style={{ height: 72 }}>
          <div className="sticky left-0 z-10 shrink-0 px-3 flex items-center text-[11px] text-[#8F82A8]" style={{ width: H, background: C.panel, borderRight: `1px solid ${C.line}` }}>
            {p.compact ? 'Add tracks above, or loops from Sounds' : 'Drop loops, vocals or a song to flip anywhere on the timeline'}
          </div>
          <div className="relative" style={{ width }}>
            <div className="absolute inset-y-2 left-2 right-2 rounded-md flex items-center justify-center text-xs"
              style={{ border: `1px dashed ${dropBar !== null ? C.lcd : C.line}`, color: dropBar !== null ? C.lcd : C.faint }}>
              {dropBar !== null ? `Drop to start at bar ${dropBar + 1}` : 'Drop WAV, MP3 or MIDI files here, or drag a loop from Sounds'}
            </div>
          </div>
        </div>

        {/* Loop region shading, selection box, drop target bar, playhead */}
        {p.marks.map(m => <div key={m.id} aria-hidden="true" data-marker-line="" className="absolute bottom-0 w-px pointer-events-none" style={{ top: RULER, left: H + (markDraft?.id === m.id ? markDraft.at : m.at) * ppb, background: 'rgba(217,204,245,0.3)' }} />)}
        {p.loopOn && <div aria-hidden="true" className="absolute bottom-0 pointer-events-none" style={{ top: RULER, left: H + region.start * ppb, width: region.len * ppb, background: 'rgba(255,176,32,0.05)', borderLeft: '1px solid rgba(255,176,32,0.35)', borderRight: '1px solid rgba(255,176,32,0.35)' }} />}
        {box && <div aria-hidden="true" data-select-box="" className="absolute pointer-events-none z-[5] rounded-sm" style={{ left: H + Math.min(box.x0, box.x1) * ppb, width: Math.abs(box.x1 - box.x0) * ppb, top: RULER + tops[Math.min(box.r0, box.r1)], height: tops[Math.max(box.r0, box.r1) + 1] - tops[Math.min(box.r0, box.r1)], background: 'rgba(255,255,255,0.08)', border: '1px dashed rgba(255,255,255,0.7)' }} />}
        {dropBar !== null && <div aria-hidden="true" className="absolute bottom-0 w-0.5 pointer-events-none" style={{ top: RULER, left: H + dropBar * ppb, background: C.lcd }} />}
        {menu && <Menu at={menu} items={menu.items} label={menu.label} onClose={() => setMenu(null)} />}
        <div ref={p.playheadRef} aria-hidden="true" className="absolute top-0 bottom-0 w-px pointer-events-none z-[25]" style={{ left: H, transform: `translateX(${p.cursor * ppb}px)`, background: '#fff', boxShadow: '0 0 6px rgba(255,255,255,0.7)' }}>
          <span className="absolute -left-[5px] w-0 h-0" style={{ top: 14 + MK, borderLeft: '5.5px solid transparent', borderRight: '5.5px solid transparent', borderTop: '7px solid #fff' }} />
        </div>
      </div>
    </div>
  );
}
