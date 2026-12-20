// Who may see and change a crate vault. Plain TypeScript: runs in the Supabase function (Deno) and in tests (Node).
//
// A visitor ID is public (it shows on the games leaderboard), so it must never be enough on its own.
// Each browser keeps a private random device key; the server stores only its SHA-256 hash.

export const MAX_DEVICES = 10;

export interface Guarded {
  is24k: boolean;
  secretKey: string | null;
  deviceKeys?: string[];
}

export type Access =
  | 'owner'      // this device is linked to the vault
  | 'adopt'      // free vault from before device keys: the first device to ask takes it
  | 'needs-key'  // paid vault from before device keys: prove it with the Secret Key
  | 'denied';    // linked to other devices

/** Device keys are long random strings made by the browser. Anything else is refused. */
export const isDeviceKey = (key: unknown): key is string => typeof key === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(key);

export async function hashDeviceKey(key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function vaultAccess(vault: Guarded, deviceHash: string | null): Access {
  if (!deviceHash) return 'denied';
  const linked = vault.deviceKeys ?? [];
  if (linked.includes(deviceHash)) return 'owner';
  if (linked.length > 0) return 'denied';
  return vault.is24k ? 'needs-key' : 'adopt';
}

/** Adds a device, keeping the most recent ones. */
export function linkDevice(vault: Guarded, deviceHash: string): void {
  vault.deviceKeys = [...(vault.deviceKeys ?? []).filter((h) => h !== deviceHash), deviceHash].slice(-MAX_DEVICES);
}

/** What the browser may see. The Secret Key goes only to a linked device of a paid member. */
export function vaultView<T extends Guarded & { crate: unknown[] }>(vault: T, access: Access) {
  if (access !== 'owner') return { is24k: false, crate: [], hasSecretKey: false, secretKey: null, needsSecretKey: access === 'needs-key' };
  return { is24k: vault.is24k, crate: vault.crate, hasSecretKey: !!vault.secretKey, secretKey: vault.is24k ? vault.secretKey : null, needsSecretKey: false };
}

const SECRET_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** J-CLUB-XXXX-XXXX-XXXX from a secure random source (Math.random is guessable). */
export function newSecretKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const chars = Array.from(bytes, (b) => SECRET_CHARS[b % SECRET_CHARS.length]).join('');
  return `J-CLUB-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}
