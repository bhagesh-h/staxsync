/**
 * Google sign-in for Drive with Google Identity Services' token model, Google's documented
 * choice for browser-only apps (no server): Google's own script opens a sign-in window and hands
 * the access token back by message. The token never appears in the address bar, so it can't leak
 * through history, logs or other pages. There is no client secret.
 *
 * (Google's authorization-code flow with PKCE still requires the client secret for web clients,
 * which would need a server or put the secret in this website.)
 *
 * Tokens last about an hour and are kept in sessionStorage (this tab only). Signing in again after
 * that usually just flashes the window, since you agreed before. Scope `drive.file`: StaxSync can
 * only see files it created itself.
 */

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const GIS_SCRIPT = "https://accounts.google.com/gsi/client";
const TOKEN_KEY = "staxsync.google-token";
const CONSENTED_KEY = "staxsync.google-consented";

interface StoredToken {
  accessToken: string;
  expiresAt: number;
}

interface TokenResponse {
  access_token?: string;
  expires_in?: number | string;
  scope?: string;
  error?: string;
  error_description?: string;
}

interface TokenClient {
  requestAccessToken(overrides?: { prompt?: string }): void;
}

interface Gis {
  accounts: {
    oauth2: {
      initTokenClient(config: {
        client_id: string;
        scope: string;
        callback: (response: TokenResponse) => void;
        error_callback?: (error: { type?: string }) => void;
      }): TokenClient;
    };
  };
}

export type GoogleSignIn = { ok: true } | { ok: false; error: string };

function get(store: () => Storage, key: string): string | null {
  try {
    return store().getItem(key);
  } catch {
    return null;
  }
}

function set(store: () => Storage, key: string, value: string | null): void {
  try {
    if (value === null) store().removeItem(key);
    else store().setItem(key, value);
  } catch {
    // Without storage the token lasts until the next reload.
  }
}

const session = () => sessionStorage;
const local = () => localStorage;

let scriptLoading: Promise<Gis> | null = null;

function loadScript(): Promise<Gis> {
  scriptLoading ??= new Promise<Gis>((resolve, reject) => {
    const existing = (globalThis as { google?: Gis }).google;
    if (existing?.accounts?.oauth2) return resolve(existing);
    const script = document.createElement("script");
    script.src = GIS_SCRIPT;
    script.async = true;
    script.onload = () => {
      const g = (globalThis as { google?: Gis }).google;
      if (g?.accounts?.oauth2) resolve(g);
      else reject(new Error("Google sign-in didn't load."));
    };
    script.onerror = () => reject(new Error("Couldn't load Google sign-in (offline or blocked)."));
    document.head.appendChild(script);
  }).catch((e: unknown) => {
    scriptLoading = null;
    throw e;
  });
  return scriptLoading;
}

let client: { clientId: string; tokenClient: TokenClient } | null = null;
let waiting: ((result: GoogleSignIn) => void) | null = null;

function finish(result: GoogleSignIn): void {
  const done = waiting;
  waiting = null;
  done?.(result);
}

/**
 * Loads Google's script and prepares the sign-in window ahead of time. Browsers only allow the
 * window when it opens straight from a tap or click, so this must have finished before then.
 */
export async function prepareGoogleSignIn(clientId: string): Promise<void> {
  if (client?.clientId === clientId) return;
  const gis = await loadScript();
  const tokenClient = gis.accounts.oauth2.initTokenClient({
    client_id: clientId,
    scope: DRIVE_SCOPE,
    callback: (r) => {
      if (r.error || !r.access_token) {
        return finish({ ok: false, error: r.error === "access_denied" ? "Google Drive access was not allowed." : `Google sign-in failed (${r.error ?? "no token"}).` });
      }
      if (r.scope && !r.scope.split(" ").includes(DRIVE_SCOPE)) return finish({ ok: false, error: "Google Drive access was not allowed." });
      const expiresIn = Number(r.expires_in ?? 3600);
      const stored: StoredToken = { accessToken: r.access_token, expiresAt: Date.now() + Math.max(60, expiresIn) * 1000 };
      set(session, TOKEN_KEY, JSON.stringify(stored));
      set(local, CONSENTED_KEY, "1");
      finish({ ok: true });
    },
    error_callback: (e) => {
      finish({
        ok: false,
        error:
          e.type === "popup_failed_to_open"
            ? "The browser blocked the Google sign-in window. Allow pop-ups for this site, then try again."
            : e.type === "popup_closed"
              ? "Google sign-in was closed before it finished."
              : "Google sign-in failed.",
      });
    },
  });
  client = { clientId, tokenClient };
}

/** Opens Google's sign-in window. Call it directly from a click or tap handler. */
export async function signInToGoogle(clientId: string): Promise<GoogleSignIn> {
  if (client?.clientId !== clientId) {
    // Not loaded yet: browsers keep a tap "fresh" for a few seconds, so loading first usually works.
    try {
      await prepareGoogleSignIn(clientId);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "Couldn't load Google sign-in." };
    }
  }
  if (!client) return { ok: false, error: "Couldn't load Google sign-in." };
  finish({ ok: false, error: "Google sign-in was started again." });
  const result = new Promise<GoogleSignIn>((resolve) => {
    waiting = resolve;
  });
  // After the first agreement, Google can return a token without asking again.
  client.tokenClient.requestAccessToken(get(local, CONSENTED_KEY) ? { prompt: "" } : {});
  return result;
}

/** A token with at least a minute left, or null (sign in again). */
export function googleToken(): string | null {
  try {
    const t = JSON.parse(get(session, TOKEN_KEY) ?? "null") as StoredToken | null;
    return t && typeof t.accessToken === "string" && t.expiresAt - 60_000 > Date.now() ? t.accessToken : null;
  } catch {
    return null;
  }
}

export function forgetGoogleToken(): void {
  set(session, TOKEN_KEY, null);
}
