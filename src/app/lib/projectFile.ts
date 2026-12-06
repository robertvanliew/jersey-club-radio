// ── Project files: one self-contained file per song ─────────────────────────
// A plain ZIP (stored, not compressed: audio barely compresses) holding project.json and the
// user's own audio under audio/<track id>.<ext>. Any unzip tool can open it, so the audio is
// never locked in. Written and read by our own code: no dependencies.

export const PROJECT_FORMAT = 'jersey-club-studio-project';
/** Bump when the layout of project.json changes in a way older readers can't follow */
export const PROJECT_VERSION = 1;
export const PROJECT_EXT = '.jcstudio';

export type ProjectManifest = {
  format: typeof PROJECT_FORMAT; version: number; savedAt: string;
  /** The song, in the same shape the studio keeps in this browser */
  project: Record<string, unknown>;
  /** Track id to its audio file inside the zip */
  audio: Record<string, string>;
};

export class ProjectFileError extends Error {}

// ── CRC-32 (the ZIP checksum) ──
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(b: Uint8Array) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/** Store-only ZIP of named files */
export function zip(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder(), parts: Uint8Array[] = [], central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); local.setUint32(14, crc, true); local.setUint32(18, size, true); local.setUint32(22, size, true);
    local.setUint16(26, name.length, true);
    parts.push(new Uint8Array(local.buffer), name, f.data);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true);
    cd.setUint32(16, crc, true); cd.setUint32(20, size, true); cd.setUint32(24, size, true); cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + size;
  }
  const cdSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)], out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of all) { out.set(p, o); o += p.length; }
  return out;
}

/** Read a store-only ZIP. Throws ProjectFileError on anything else. */
export function unzip(b: Uint8Array): Map<string, Uint8Array> {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), dec = new TextDecoder();
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) if (dv.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new ProjectFileError('This is not a Jersey Club Studio project file.');
  const count = dv.getUint16(end + 10, true);
  let p = dv.getUint32(end + 16, true);
  const out = new Map<string, Uint8Array>();
  for (let n = 0; n < count; n++) {
    if (p + 46 > b.length || dv.getUint32(p, true) !== 0x02014b50) throw new ProjectFileError('The project file is damaged.');
    const method = dv.getUint16(p + 10, true), crc = dv.getUint32(p + 16, true), size = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true), extra = dv.getUint16(p + 30, true), comment = dv.getUint16(p + 32, true), at = dv.getUint32(p + 42, true);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nameLen));
    if (method !== 0) throw new ProjectFileError('The project file was re-zipped with compression. Open the original file.');
    if (at + 30 > b.length || dv.getUint32(at, true) !== 0x04034b50) throw new ProjectFileError('The project file is damaged.');
    const start = at + 30 + dv.getUint16(at + 26, true) + dv.getUint16(at + 28, true);
    if (start + size > b.length) throw new ProjectFileError('The project file is cut short. Was the download finished?');
    const data = b.subarray(start, start + size);
    if (crc32(data) !== crc) throw new ProjectFileError(`The project file is damaged (${name}).`);
    out.set(name, data);
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

/** A file extension from the audio's first bytes, so the files inside open in any player */
export function audioExt(b: Uint8Array) {
  const s = String.fromCharCode(...b.subarray(0, 4));
  if (s === 'RIFF') return 'wav';
  if (s === 'fLaC') return 'flac';
  if (s === 'OggS') return 'ogg';
  if (s === 'FORM') return 'aiff';
  if (s.startsWith('ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return 'mp3';
  if (String.fromCharCode(...b.subarray(4, 8)) === 'ftyp') return 'm4a';
  return 'bin';
}

/** Pack a song and its audio into one file */
export function packProject(project: Record<string, unknown>, audio: Record<string, Uint8Array>, savedAt = new Date().toISOString()): Uint8Array {
  const files: { name: string; data: Uint8Array }[] = [], paths: Record<string, string> = {};
  for (const [id, data] of Object.entries(audio)) { const path = `audio/${id}.${audioExt(data)}`; paths[id] = path; files.push({ name: path, data }); }
  const manifest: ProjectManifest = { format: PROJECT_FORMAT, version: PROJECT_VERSION, savedAt, project, audio: paths };
  return zip([{ name: 'project.json', data: new TextEncoder().encode(JSON.stringify(manifest)) }, ...files]);
}

/** Unpack a project file: the song and each track's audio bytes */
export function unpackProject(b: Uint8Array): { manifest: ProjectManifest; audio: Record<string, Uint8Array> } {
  const files = unzip(b), json = files.get('project.json');
  if (!json) throw new ProjectFileError('This is not a Jersey Club Studio project file.');
  let m: ProjectManifest;
  try { m = JSON.parse(new TextDecoder().decode(json)); } catch { throw new ProjectFileError('The project file is damaged.'); }
  if (m?.format !== PROJECT_FORMAT || typeof m.project !== 'object' || !m.project) throw new ProjectFileError('This is not a Jersey Club Studio project file.');
  if (typeof m.version !== 'number' || m.version > PROJECT_VERSION) throw new ProjectFileError('This project was saved by a newer version of the studio. Reload the page to update, then open it again.');
  const audio: Record<string, Uint8Array> = {};
  for (const [id, path] of Object.entries(m.audio ?? {})) {
    const data = files.get(path);
    if (!data) throw new ProjectFileError(`The project file is missing its audio (${path}).`);
    audio[id] = data;
  }
  return { manifest: m, audio };
}
