import { isVaultSecrets, parseVault, type VaultFile, type VaultSecrets } from "./vault";

/**
 * Where the vault and the unlocked credentials live in this browser.
 *
 * - The **vault** (ciphertext) is kept in localStorage, and can also come from a published
 *   `vault.json` next to the website or from an unlock link.
 * - The **unlocked credentials** live in sessionStorage: they survive reloads and the Google
 *   sign-in redirect in this tab, and disappear when the tab closes.
 * - **Remember this device** also keeps them in localStorage until you lock or disconnect.
 */

const VAULT_KEY = "staxsync.vault";
const SESSION_KEY = "staxsync.session";
const DEVICE_KEY = "staxsync.device-secrets";

function read(store: () => Storage, key: string): string | null {
  try {
    return store().getItem(key);
  } catch {
    return null;
  }
}

function write(store: () => Storage, key: string, value: string | null): void {
  try {
    if (value === null) store().removeItem(key);
    else store().setItem(key, value);
  } catch {
    // Blocked storage: the session simply won't survive a reload.
  }
}

const local = () => localStorage;
const session = () => sessionStorage;

export function loadStoredVault(): VaultFile | null {
  return parseVault(read(local, VAULT_KEY));
}

export function storeVault(vault: VaultFile | null): void {
  write(local, VAULT_KEY, vault ? JSON.stringify(vault) : null);
}

function parseSecrets(raw: string | null): VaultSecrets | null {
  if (!raw) return null;
  try {
    const data: unknown = JSON.parse(raw);
    return isVaultSecrets(data) ? data : null;
  } catch {
    return null;
  }
}

export function loadSession(): VaultSecrets | null {
  return parseSecrets(read(session, SESSION_KEY)) ?? parseSecrets(read(local, DEVICE_KEY));
}

export function isRemembered(): boolean {
  return read(local, DEVICE_KEY) !== null;
}

export function storeSession(secrets: VaultSecrets, remember: boolean): void {
  write(session, SESSION_KEY, JSON.stringify(secrets));
  write(local, DEVICE_KEY, remember ? JSON.stringify(secrets) : null);
}

/** Lock: forget the unlocked credentials (the vault stays, so the passphrase unlocks again). */
export function clearSession(): void {
  write(session, SESSION_KEY, null);
  write(local, DEVICE_KEY, null);
}

/** A `vault.json` published with the website (lets every device unlock with just the passphrase). */
export async function fetchPublishedVault(fetchImpl: typeof fetch = fetch): Promise<VaultFile | null> {
  try {
    const res = await fetchImpl("vault.json", { cache: "no-store" });
    if (!res.ok) return null;
    const text = await res.text();
    return text.length < 20_000 ? parseVault(text) : null;
  } catch {
    return null;
  }
}
