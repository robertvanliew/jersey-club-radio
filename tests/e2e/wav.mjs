// Tiny WAV writer and test tones for the studio e2e tests (16-bit mono PCM)
export const SR = 44100;

export function wav(samples, sr = SR) {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((s, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s)) * 32767), 44 + i * 2));
  return b;
}

/** MIDI notes with a few harmonics, held for `sec` seconds */
export function chord(midis, sec, sr = SR) {
  const d = new Float32Array(Math.round(sec * sr));
  for (const m of midis) for (let h = 1; h <= 4; h++) {
    const f = 440 * 2 ** ((m - 69) / 12) * h, a = 0.18 / h;
    for (let i = 0; i < d.length; i++) d[i] += a * Math.sin((2 * Math.PI * f * i) / sr);
  }
  return d;
}

/** A kick: a falling sine with a fast decay, half a second long */
export function kick(sr = SR) {
  const d = new Float32Array(Math.round(0.5 * sr)); let ph = 0;
  for (let i = 0; i < d.length; i++) { const t = i / sr; ph += (2 * Math.PI * (50 + 120 * Math.exp(-t * 30))) / sr; d[i] = Math.sin(ph) * Math.exp(-t * 8) * 0.9; }
  return d;
}

/** The same, in stereo: left and right given separately (16-bit PCM) */
export function wavStereo(left, right, sr = SR) {
  const n = Math.min(left.length, right.length), b = Buffer.alloc(44 + n * 4);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 4, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(n * 4, 40);
  const put = (s, at) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s)) * 32767), at);
  for (let i = 0; i < n; i++) { put(left[i], 44 + i * 4); put(right[i], 46 + i * 4); }
  return b;
}
