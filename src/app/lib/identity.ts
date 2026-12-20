// Who this browser is, without fingerprinting it.
//
// - The visitor ID is public: it names the vault and shows on the leaderboard.
// - The device key is private: a long random value that proves this browser owns its vault.
// Both are random and kept in localStorage. Nothing about the device itself is read.

const DEVICE_KEY = 'jc_device_key_v1';
const VAULT_ID = 'jc_vault_id_v1';
const LEGACY_ID = 'jc_fp_v2'; // the old fingerprint ID: kept so existing crates and leaderboard names carry on

const randomText = (bytes: number) => {
  const values = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...values)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const randomHex = (digits: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(Math.ceil(digits / 2))), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, digits).toUpperCase();

const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* private mode: lasts this visit */ } };

let memoryKey: string | null = null;
/** The private key. Never shown, never put in a URL, sent only in the X-Device-Key header. */
export function deviceKey(): string {
  const stored = read(DEVICE_KEY);
  if (stored && stored.length >= 32) return stored;
  memoryKey ??= randomText(32);
  write(DEVICE_KEY, memoryKey);
  return memoryKey;
}

/** A new guest name in the usual form, from a random source instead of the device. */
export const newGuestId = () => `Guest_${randomHex(7)}`;

/** The vault this browser uses. Existing visitors keep their old ID. */
export function vaultId(): string {
  const id = read(VAULT_ID) ?? read(LEGACY_ID);
  if (id) return id;
  const fresh = `v_${randomHex(16)}`;
  write(VAULT_ID, fresh);
  return fresh;
}
/** After linking with a Secret Key, or when another browser already owns the old ID. */
export function useVaultId(id: string): void { write(VAULT_ID, id); }
export const freshVaultId = (): string => { const id = `v_${randomHex(16)}`; write(VAULT_ID, id); return id; };
