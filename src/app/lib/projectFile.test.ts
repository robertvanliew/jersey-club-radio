import { describe, it, expect } from 'vitest';
import { zip, unzip, crc32, packProject, unpackProject, audioExt, PROJECT_VERSION, ProjectFileError } from './projectFile';

const bytes = (s: string) => new TextEncoder().encode(s);
const wavHead = (n: number) => { const b = new Uint8Array(44 + n); b.set(bytes('RIFF')); b.set(bytes('WAVE'), 8); for (let i = 44; i < b.length; i++) b[i] = i & 0xff; return b; };

describe('project files', () => {
  it('computes the standard CRC-32', () => {
    expect(crc32(bytes('123456789'))).toBe(0xcbf43926);
  });
  it('round-trips files through a zip', () => {
    const files = new Map(unzip(zip([{ name: 'a.txt', data: bytes('hello') }, { name: 'dir/b.bin', data: new Uint8Array([0, 255, 7]) }])));
    expect(new TextDecoder().decode(files.get('a.txt'))).toBe('hello');
    expect([...files.get('dir/b.bin')!]).toEqual([0, 255, 7]);
  });
  it('packs a song with its audio and reads it back', () => {
    const project = { name: 'My song', bpm: 140, libTracks: [{ id: 't1', name: 'Take 1', stored: true }] };
    const take = wavHead(1000);
    const file = packProject(project, { t1: take });
    const { manifest, audio } = unpackProject(file);
    expect(manifest.version).toBe(PROJECT_VERSION);
    expect(manifest.project).toEqual(project);
    expect(manifest.audio.t1).toBe('audio/t1.wav');
    expect([...audio.t1]).toEqual([...take]);
  });
  it('turns away other files, damaged files and newer versions', () => {
    expect(() => unpackProject(bytes('not a zip at all'))).toThrow(ProjectFileError);
    const file = packProject({ name: 'x' }, { t1: wavHead(100) });
    const bad = file.slice(); bad[file.length - 22 - 2 * (46 + 12) - 5] ^= 0xff; // a byte near the end of the audio, before the central directory
    expect(() => unpackProject(bad)).toThrow(/damaged/);
    expect(() => unpackProject(file.slice(0, 120))).toThrow(ProjectFileError);
    const newer = zip([{ name: 'project.json', data: bytes(JSON.stringify({ format: 'jersey-club-studio-project', version: PROJECT_VERSION + 1, project: {}, audio: {} })) }]);
    expect(() => unpackProject(newer)).toThrow(/newer version/);
  });
  it('names audio by its real type', () => {
    expect(audioExt(wavHead(0))).toBe('wav');
    expect(audioExt(new Uint8Array([0x49, 0x44, 0x33, 4]))).toBe('mp3');
    expect(audioExt(bytes('fLaC'))).toBe('flac');
  });
});
