import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { KIT_LANES, kitFile, LOOPS } from './studio';

const pub = (url: string) => join(__dirname, '../../../public', url);

describe('the site kit ships with the build', () => {
  it('has every kit file the code asks for, as a real WAV', () => {
    for (const lane of KIT_LANES) {
      const f = pub(kitFile(lane));
      expect(existsSync(f), `missing ${kitFile(lane)}`).toBe(true);
      const b = readFileSync(f);
      expect(b.toString('ascii', 0, 4) + b.toString('ascii', 8, 12), kitFile(lane)).toBe('RIFFWAVE');
      expect(b.length, `${kitFile(lane)} is too small to be a sound`).toBeGreaterThan(1000);
    }
  });
  it('has every library loop the code lists', () => {
    for (const l of LOOPS) expect(existsSync(pub(l.url)), `missing ${l.url}`).toBe(true);
  });
});
