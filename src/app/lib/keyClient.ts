// Ask the key worker for an AudioBuffer's key. Falls back to the main thread (after a yield)
// where workers are unavailable, so detection still happens, just less smoothly.
import { detectKey, type DetectedKey } from './key';

let worker: Worker | null | undefined;
let nextId = 1;
const waiting = new Map<number, (k: DetectedKey | null) => void>();

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(new URL('./keyWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; key: DetectedKey | null }>) => { waiting.get(e.data.id)?.(e.data.key); waiting.delete(e.data.id); };
    worker.onerror = () => { for (const r of waiting.values()) r(null); waiting.clear(); worker = null; };
  } catch { worker = null; }
  return worker;
}

/** Mix to mono (a copy, so the buffer itself is untouched) */
function mono(buffer: AudioBuffer) {
  const out = new Float32Array(buffer.length), n = buffer.numberOfChannels;
  for (let c = 0; c < n; c++) { const d = buffer.getChannelData(c); for (let i = 0; i < d.length; i++) out[i] += d[i] / n; }
  return out;
}

export function detectKeyOf(buffer: AudioBuffer): Promise<DetectedKey | null> {
  const data = mono(buffer), w = getWorker();
  if (!w) return new Promise(r => setTimeout(() => { try { r(detectKey(data, buffer.sampleRate)); } catch { r(null); } }, 0));
  const id = nextId++;
  return new Promise(r => { waiting.set(id, r); w.postMessage({ id, data, sampleRate: buffer.sampleRate }, [data.buffer]); });
}
