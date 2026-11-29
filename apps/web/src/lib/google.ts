/**
 * Google sign-in for Drive, done in the browser with Google's redirect token flow (no client
 * secret, no popup, works on phones). The page goes to Google and comes back with a short-lived
 * access token in the address fragment; it is kept in sessionStorage (this tab only) and is
 * renewed by signing in again, which Google does without asking once you have agreed.
 *
 * Scope `drive.file`: StaxSync can only see files it created itself.
 */

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_KEY = "staxsync.google-token";
const PENDING_KEY = "staxsync.google-pending";

interface StoredToken {
  accessToken: string;
  expiresAt: number;
}

function sessionGet(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function sessionSet(key: string, value: string | null): void {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch {
    // Without sessionStorage the token lasts until the next reload.
  }
}

/** Must match an "Authorized redirect URI" of the OAuth client exactly. */
export function redirectUri(): string {
  return `${window.location.origin}${window.location.pathname}`;
}

export function googleSignInUrl(clientId: string, state: string, silent = false): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(),
    response_type: "token",
    scope: DRIVE_SCOPE,
    include_granted_scopes: "true",
    state,
  });
  if (silent) params.set("prompt", "none");
  return `${AUTH_URL}?${params.toString()}`;
}

let leaving = false;

/** True while the page is on its way to Google sign-in (unsaved edits are kept in this browser and sync on return). */
export function isLeavingForSignIn(): boolean {
  return leaving;
}

/** Leaves the page for Google's sign-in; comes back to the same screen. */
export function startGoogleSignIn(clientId: string, silent = false): void {
  leaving = true;
  const state = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  sessionSet(PENDING_KEY, JSON.stringify({ state, returnHash: window.location.hash || "#/" }));
  window.location.assign(googleSignInUrl(clientId, state, silent));
}

export type GoogleRedirect = { ok: true } | { ok: false; error: string };

/**
 * Reads Google's answer from the address fragment (call once at startup, before routing).
 * `null` = this page load isn't a return from Google.
 */
export function takeGoogleRedirect(): GoogleRedirect | null {
  const hash = window.location.hash.replace(/^#/, "");
  if (!/(^|&)(access_token|error)=/.test(hash)) return null;
  const params = new URLSearchParams(hash);
  let pending: { state?: string; returnHash?: string } = {};
  try {
    pending = JSON.parse(sessionGet(PENDING_KEY) ?? "{}") as typeof pending;
  } catch {
    // Treated as a state mismatch below.
  }
  sessionSet(PENDING_KEY, null);
  const back = typeof pending.returnHash === "string" && pending.returnHash.startsWith("#/") ? pending.returnHash : "#/";
  // Take the token out of the address bar (and history) right away.
  history.replaceState(null, "", `${window.location.pathname}${window.location.search}${back}`);

  if (!pending.state || params.get("state") !== pending.state) return { ok: false, error: "Google sign-in didn't match this tab. Try again." };
  const error = params.get("error");
  if (error) return { ok: false, error: error === "access_denied" ? "Google Drive access was not allowed." : `Google sign-in failed (${error}).` };
  const accessToken = params.get("access_token");
  const expiresIn = Number(params.get("expires_in") ?? "3600");
  if (!accessToken) return { ok: false, error: "Google sign-in returned no token." };
  if (!(params.get("scope") ?? DRIVE_SCOPE).includes(DRIVE_SCOPE)) return { ok: false, error: "Google Drive access was not allowed." };
  const stored: StoredToken = { accessToken, expiresAt: Date.now() + Math.max(60, expiresIn) * 1000 };
  sessionSet(TOKEN_KEY, JSON.stringify(stored));
  return { ok: true };
}

/** A token with at least a minute left, or null (sign in again). */
export function googleToken(): string | null {
  try {
    const t = JSON.parse(sessionGet(TOKEN_KEY) ?? "null") as StoredToken | null;
    return t && typeof t.accessToken === "string" && t.expiresAt - 60_000 > Date.now() ? t.accessToken : null;
  } catch {
    return null;
  }
}

export function forgetGoogleToken(): void {
  sessionSet(TOKEN_KEY, null);
}
