import { describe, expect, it } from 'vitest';
import { hashDeviceKey, isDeviceKey, linkDevice, MAX_DEVICES, newSecretKey, vaultAccess, vaultView } from '../../../supabase/functions/make-server-715f71b9/deviceKeys';

const paid = (deviceKeys?: string[]) => ({ is24k: true, secretKey: 'J-CLUB-AAAA-BBBB-CCCC', crate: [{ videoId: 'x' }], deviceKeys });
const free = (deviceKeys?: string[]) => ({ ...paid(deviceKeys), is24k: false, secretKey: null });

describe('vault access', () => {
  it('knowing the public visitor ID is not enough', () => {
    expect(vaultAccess(paid(['mine']), null)).toBe('denied');
    expect(vaultAccess(paid(['mine']), 'someone-else')).toBe('denied');
    expect(vaultView(paid(['mine']), 'denied')).toEqual({ is24k: false, crate: [], hasSecretKey: false, secretKey: null, needsSecretKey: false });
  });
  it('a linked device sees everything, including its Secret Key', () => {
    expect(vaultAccess(paid(['mine']), 'mine')).toBe('owner');
    expect(vaultView(paid(['mine']), 'owner')).toMatchObject({ is24k: true, secretKey: 'J-CLUB-AAAA-BBBB-CCCC', crate: [{ videoId: 'x' }] });
  });
  it('old free vaults are adopted by the first device; old paid ones need the Secret Key', () => {
    expect(vaultAccess(free(), 'first')).toBe('adopt');
    expect(vaultAccess(paid(), 'first')).toBe('needs-key');
    expect(vaultView(paid(), 'needs-key')).toMatchObject({ secretKey: null, needsSecretKey: true });
  });
  it('keeps the most recent devices', () => {
    const vault = free();
    for (let i = 0; i < MAX_DEVICES + 3; i++) linkDevice(vault, `d${i}`);
    linkDevice(vault, 'd5');
    expect(vault.deviceKeys).toHaveLength(MAX_DEVICES);
    expect(vault.deviceKeys?.at(-1)).toBe('d5');
    expect(vault.deviceKeys).not.toContain('d0');
  });
});

describe('keys', () => {
  it('accepts only long random device keys, and hashes them', async () => {
    expect(isDeviceKey('a'.repeat(43))).toBe(true);
    expect(isDeviceKey('Guest_ABC1234')).toBe(false);
    expect(isDeviceKey(undefined)).toBe(false);
    expect(await hashDeviceKey('a'.repeat(43))).toMatch(/^[0-9a-f]{64}$/);
  });
  it('makes Secret Keys in the usual form, without repeats', () => {
    const keys = new Set(Array.from({ length: 500 }, newSecretKey));
    expect(keys.size).toBe(500);
    for (const key of keys) expect(key).toMatch(/^J-CLUB-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  });
});
