// Automation: a parameter drawn over the song as a line of points. Between points the value runs
// straight from one to the next; before the first and after the last it holds. Values are stored
// from 0 to 1 and mapped to the parameter when played, so every lane is drawn the same way.
// Volume, pan and filter lines add to the track's own controls: a volume line at its middle leaves
// the fader as set. A send line (reverb, delay) sets the send outright, so the knob only counts
// where there is no line.

export type AutoParam = 'vol' | 'pan' | 'filter' | 'verb' | 'delay';
export type AutoPt = { at: number; v: number };
export type Auto = Partial<Record<AutoParam, AutoPt[]>>;

/** Each parameter: its name, the value (0..1) that leaves the sound as the knob has it, and the colour its line is drawn in */
export const AUTO_PARAMS: { id: AutoParam; name: string; neutral: number; color: string }[] = [
  { id: 'vol', name: 'Volume', neutral: 0.75, color: '#5AA9FF' },
  { id: 'pan', name: 'Pan', neutral: 0.5, color: '#FF6EC7' },
  { id: 'filter', name: 'Filter', neutral: 0.5, color: '#FFB020' },
  { id: 'verb', name: 'Reverb send', neutral: 0, color: '#3EE6B0' },
  { id: 'delay', name: 'Delay send', neutral: 0, color: '#C77DFF' },
];
export const autoParam = (id: AutoParam) => AUTO_PARAMS.find(p => p.id === id) ?? AUTO_PARAMS[0];
/** How a volume line maps to gain: the middle (0.75) is 0 dB, the top is +5 dB, the bottom is silence */
export const autoGain = (v: number) => (Math.max(0, v) / 0.75) ** 2;
/** A pan or filter line maps to the knob's own range, -1..1 */
export const autoBipolar = (v: number) => Math.max(-1, Math.min(1, v * 2 - 1));
const db = (g: number) => (g <= 0.0001 ? '-inf dB' : `${g >= 1 ? '+' : ''}${(20 * Math.log10(g)).toFixed(1)} dB`);
/** A point's value as read out to the user */
export function autoText(param: AutoParam, v: number): string {
  if (param === 'vol') return db(autoGain(v));
  if (param === 'verb' || param === 'delay') return `${Math.round(Math.max(0, Math.min(1, v)) * 100)}%`;
  const x = autoBipolar(v);
  if (param === 'pan') return Math.abs(x) < 0.02 ? 'centre' : `${Math.round(Math.abs(x) * 100)}% ${x < 0 ? 'left' : 'right'}`;
  return Math.abs(x) < 0.03 ? 'open' : x < 0 ? `low-pass ${Math.round(-x * 100)}%` : `high-pass ${Math.round(x * 100)}%`;
}

const byAt = (a: AutoPt, b: AutoPt) => a.at - b.at;
/** The line's value at `at` */
export function autoAt(pts: AutoPt[], at: number): number {
  if (!pts.length) return NaN;
  const s = [...pts].sort(byAt);
  if (at <= s[0].at) return s[0].v;
  for (let i = 1; i < s.length; i++) {
    if (at <= s[i].at) { const a = s[i - 1], b = s[i]; return b.at === a.at ? b.v : a.v + ((b.v - a.v) * (at - a.at)) / (b.at - a.at); }
  }
  return s[s.length - 1].v;
}
/** n values of the line from `from` to `to`, evenly spaced, ready for an AudioParam value curve */
export function autoCurve(pts: AutoPt[], from: number, to: number, n = 33): Float32Array {
  return Float32Array.from({ length: n }, (_, i) => autoAt(pts, from + ((to - from) * i) / (n - 1)));
}
/** Put a point at `at` (replacing one already there), keeping the line in order */
export function setPt(pts: AutoPt[], at: number, v: number): AutoPt[] {
  return [...pts.filter(p => Math.abs(p.at - at) > 1e-9), { at, v: Math.min(1, Math.max(0, v)) }].sort(byAt);
}
/** Take out the points from a to b (inclusive) */
export const removePts = (pts: AutoPt[], a: number, b: number) => pts.filter(p => p.at < Math.min(a, b) - 1e-9 || p.at > Math.max(a, b) + 1e-9);
/** Move one point to a new place and value */
export function movePt(pts: AutoPt[], i: number, at: number, v: number): AutoPt[] {
  const rest = pts.filter((_, k) => k !== i);
  return setPt(rest, at, v);
}
/** True when any lane on this track has points */
export const hasAuto = (a: Auto | undefined | null) => !!a && AUTO_PARAMS.some(p => (a[p.id]?.length ?? 0) > 0);
/** Automation as a saved project holds it, with anything unusable left out */
export function tidyAuto(raw: unknown): Auto | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: Auto = {};
  for (const { id } of AUTO_PARAMS) {
    const pts = (raw as Record<string, unknown>)[id];
    if (!Array.isArray(pts)) continue;
    const seen = new Set<number>(), clean: AutoPt[] = [];
    for (const p of pts) {
      const at = Number(p?.at), v = Number(p?.v);
      if (!Number.isFinite(at) || !Number.isFinite(v) || at < 0 || at > 128 || seen.has(at)) continue;
      seen.add(at); clean.push({ at, v: Math.min(1, Math.max(0, v)) });
    }
    if (clean.length) out[id] = clean.sort(byAt);
  }
  return hasAuto(out) ? out : undefined;
}
