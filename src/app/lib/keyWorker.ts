/// <reference lib="webworker" />
// Runs key detection off the main thread, so importing a long file never freezes the studio.
import { detectKey } from './key';

self.onmessage = (e: MessageEvent<{ id: number; data: Float32Array; sampleRate: number }>) => {
  const { id, data, sampleRate } = e.data;
  let key = null;
  try { key = detectKey(data, sampleRate); } catch { /* treat as no key */ }
  (self as unknown as Worker).postMessage({ id, key });
};
