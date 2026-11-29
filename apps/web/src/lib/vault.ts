import { argon2id } from "hash-wasm";
import { readVersioned } from "./versioned";

/**
 * The access vault (todo.md §10.3). The website's credentials are encrypted with a key derived
 * from your passphrase (Argon2id → AES-256-GCM). The ciphertext may be stored anywhere (this
 * browser, a published `vault.json`, an unlock link); without the passphrase it is useless.
 */

export interface VaultSecrets {
  /** `owner/name` of the private data repository. */
  repo: string;
  githubToken: string;
  googleClientId?: string;
}

export interface KdfParams {
  memoryKiB: number;
  iterations: number;
  parallelism: number;
}

export interface VaultFile {
  version: 1;
  kdf: { name: "argon2id"; salt: string } & KdfParams;
  cipher: { name: "AES-GCM"; iv: string };
  data: string;
}

/** About 0.5–1 s on a phone. Stored in each vault so it can change later without breaking old ones. */
export const DEFAULT_KDF: KdfParams = { memoryKiB: 64 * 1024, iterations: 3, parallelism: 1 };

/** Bounds on what a vault file may ask for, so a hostile file can't exhaust memory or CPU. */
const MAX_KDF: KdfParams = { memoryKiB: 512 * 1024, iterations: 20, parallelism: 4 };

const AAD = new TextEncoder().encode("staxsync-vault-v1");

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function isVaultFile(data: unknown): data is VaultFile {
  const v = data as VaultFile;
  if (v?.version !== 1 || typeof v.data !== "string" || v.cipher?.name !== "AES-GCM" || typeof v.cipher.iv !== "string") return false;
  const k = v.kdf;
  return (
    k?.name === "argon2id" &&
    typeof k.salt === "string" &&
    Number.isInteger(k.memoryKiB) &&
    Number.isInteger(k.iterations) &&
    Number.isInteger(k.parallelism) &&
    k.memoryKiB >= 8 * k.parallelism &&
    k.memoryKiB <= MAX_KDF.memoryKiB &&
    k.iterations >= 1 &&
    k.iterations <= MAX_KDF.iterations &&
    k.parallelism >= 1 &&
    k.parallelism <= MAX_KDF.parallelism
  );
}

export function parseVault(raw: string | null): VaultFile | null {
  const r = readVersioned<VaultFile>(raw, 1, {}, isVaultFile);
  return r.status === "ok" ? r.value : null;
}

export function isVaultSecrets(data: unknown): data is VaultSecrets {
  const s = data as VaultSecrets;
  return typeof s?.repo === "string" && typeof s.githubToken === "string" && (s.googleClientId === undefined || typeof s.googleClientId === "string");
}

export const REPO_PATTERN = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;

/** Passphrase rule: 16+ characters, or 5+ words. */
export function passphraseProblem(passphrase: string): string | null {
  const words = passphrase.trim().split(/\s+/).filter((w) => w.length >= 2);
  if (passphrase.length >= 16 || words.length >= 5) return null;
  return "Use at least 16 characters or 5 words.";
}

async function deriveKey(passphrase: string, salt: Uint8Array, params: KdfParams): Promise<CryptoKey> {
  const raw = await argon2id({
    password: passphrase.normalize("NFC"),
    salt,
    parallelism: params.parallelism,
    iterations: params.iterations,
    memorySize: params.memoryKiB,
    hashLength: 32,
    outputType: "binary",
  });
  return crypto.subtle.importKey("raw", new Uint8Array(raw), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function sealVault(secrets: VaultSecrets, passphrase: string, params: KdfParams = DEFAULT_KDF): Promise<VaultFile> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt, params);
  const plain = new TextEncoder().encode(JSON.stringify(secrets));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: AAD }, key, plain));
  return {
    version: 1,
    kdf: { name: "argon2id", salt: toBase64(salt), ...params },
    cipher: { name: "AES-GCM", iv: toBase64(iv) },
    data: toBase64(sealed),
  };
}

export type OpenResult = { ok: true; secrets: VaultSecrets } | { ok: false; reason: "wrong-passphrase" | "damaged" };

export async function openVault(vault: VaultFile, passphrase: string): Promise<OpenResult> {
  let key: CryptoKey;
  try {
    key = await deriveKey(passphrase, fromBase64(vault.kdf.salt), vault.kdf);
  } catch {
    return { ok: false, reason: "damaged" };
  }
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(vault.cipher.iv), additionalData: AAD }, key, fromBase64(vault.data));
  } catch {
    // GCM authentication fails for a wrong key (and for tampered data; both look the same).
    return { ok: false, reason: "wrong-passphrase" };
  }
  try {
    const secrets: unknown = JSON.parse(new TextDecoder().decode(plain));
    return isVaultSecrets(secrets) ? { ok: true, secrets } : { ok: false, reason: "damaged" };
  } catch {
    return { ok: false, reason: "damaged" };
  }
}

/** Vault as a URL-safe string, for an unlock link (`#/connect?vault=…`). Fragments never reach a server. */
export function vaultToParam(vault: VaultFile): string {
  return toBase64(new TextEncoder().encode(JSON.stringify(vault))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function vaultFromParam(param: string): VaultFile | null {
  try {
    return parseVault(new TextDecoder().decode(fromBase64(param)));
  } catch {
    return null;
  }
}
