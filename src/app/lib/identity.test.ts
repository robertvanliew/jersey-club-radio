import { beforeEach, describe, expect, it } from 'vitest';
import { deviceKey, freshVaultId, newGuestId, useVaultId, vaultId } from './identity';

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k), clear: () => store.clear(), key: () => null, length: 0,
  };
});

describe('browser identity without fingerprinting', () => {
  it('makes one long private key and keeps it', () => {
    const key = deviceKey();
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(deviceKey()).toBe(key);
  });
  it('keeps the old ID for existing visitors, and makes a random one for new visitors', () => {
    store.set('jc_fp_v2', 'Guest_ABC1234');
    expect(vaultId()).toBe('Guest_ABC1234');
    store.clear();
    const fresh = vaultId();
    expect(fresh).toMatch(/^v_[0-9A-F]{16}$/);
    expect(vaultId()).toBe(fresh);
  });
  it('switches vaults when told to', () => {
    useVaultId('Guest_OWNER01');
    expect(vaultId()).toBe('Guest_OWNER01');
    expect(freshVaultId()).not.toBe('Guest_OWNER01');
  });
  it('makes guest names in the usual form, not from the device', () => {
    const names = new Set(Array.from({ length: 200 }, newGuestId));
    expect(names.size).toBe(200);
    for (const n of names) expect(n).toMatch(/^Guest_[0-9A-F]{7}$/);
  });
});
