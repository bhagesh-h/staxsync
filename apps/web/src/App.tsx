import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppContext, type AppServices, type Connection } from "./app-context";
import { CommandPalette } from "./components/CommandPalette";
import { ConnectPanel } from "./components/ConnectPanel";
import { Library } from "./components/Library";
import { Reader } from "./components/Reader";
import { CommandRegistry } from "./lib/commands";
import { DriveClient, DriveError } from "./lib/drive";
import { papersToUpload, uploadPdfs } from "./lib/drive-upload";
import { forgetGoogleToken, googleToken, prepareGoogleSignIn, signInToGoogle } from "./lib/google";
import { fetchPublishedVault, loadSession, loadStoredVault, storeVault } from "./lib/connection";
import { useCapture } from "./lib/use-capture";
import { syncLabel, useSync } from "./lib/use-sync";
import { vaultFromParam, type VaultFile, type VaultSecrets } from "./lib/vault";
import { loadLibrary, loadPreference, saveLibrary, savePreference, type LibraryDoc } from "./lib/storage";

type Route = { name: "library" } | { name: "paper"; id: string };

/** `#/connect?vault=…` (an unlock link): keep the vault, then show the library with the Unlock panel. */
function takeVaultFromHash(): VaultFile | null {
  const m = /^#\/connect\?(?:.*&)?vault=([A-Za-z0-9_-]+)/.exec(window.location.hash);
  if (!m?.[1]) return null;
  const vault = vaultFromParam(m[1]);
  history.replaceState(null, "", `${window.location.pathname}${window.location.search}#/`);
  if (vault) storeVault(vault);
  return vault;
}

function parseHash(): Route {
  const m = /^#\/paper\/([^/?#]+)/.exec(window.location.hash);
  return m?.[1] ? { name: "paper", id: decodeURIComponent(m[1]) } : { name: "library" };
}

function initialTheme(): "light" | "dark" {
  const saved = loadPreference("theme");
  if (saved === "light" || saved === "dark") return saved;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function App() {
  const registry = useMemo(() => new CommandRegistry(), []);
  const [route, setRoute] = useState<Route>(parseHash);
  const [library, setLibraryState] = useState<LibraryDoc>(loadLibrary);
  const [theme, setTheme] = useState<"light" | "dark">(initialTheme);
  const [message, setMessage] = useState("");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [linkVault] = useState(takeVaultFromHash);
  const [vault, setVault] = useState<VaultFile | null>(() => linkVault ?? loadStoredVault());
  const [secrets, setSecrets] = useState<VaultSecrets | null>(() => (linkVault ? null : loadSession()));
  const [connectOpen, setConnectOpen] = useState(linkVault !== null);
  const [googleSignedIn, setGoogleSignedIn] = useState(() => googleToken() !== null);
  const [driveNote, setDriveNote] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  // Tokens last about an hour; notice when this one has run out.
  useEffect(() => {
    const t = window.setInterval(() => setGoogleSignedIn(googleToken() !== null), 30_000);
    return () => window.clearInterval(t);
  }, []);

  // A vault.json published with the website lets a new device unlock with just the passphrase.
  useEffect(() => {
    if (vault) return;
    let cancelled = false;
    void fetchPublishedVault().then((v) => {
      if (v && !cancelled) setVault((cur) => cur ?? v);
    });
    return () => {
      cancelled = true;
    };
  }, [vault]);

  useEffect(() => {
    const onHash = () => setRoute(parseHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    savePreference("theme", theme);
  }, [theme]);

  // Updates apply to storage at once (not on React's next render), so sync and capture code
  // that runs right after an update sees it.
  const libraryRef = useRef(library);
  const setLibrary = useCallback((update: (doc: LibraryDoc) => LibraryDoc) => {
    const prev = libraryRef.current;
    const next = update(prev);
    if (next === prev) return;
    libraryRef.current = next;
    saveLibrary(next);
    setLibraryState(next);
  }, []);

  const announce = useCallback((text: string) => {
    // Clearing first makes screen readers repeat identical messages.
    setMessage("");
    requestAnimationFrame(() => setMessage(text));
  }, []);

  const toggleTheme = useCallback(() => setTheme((t) => (t === "dark" ? "light" : "dark")), []);

  useEffect(
    () =>
      registry.register([
        { id: "app_palette_open", title: "Show all commands", keys: ["mod+k"], global: true, run: () => setPaletteOpen(true) },
        { id: "app_theme_toggle", title: "Switch light / dark theme", run: toggleTheme },
        { id: "app_library_open", title: "Go to library", run: () => (window.location.hash = "#/") },
        { id: "app_connection_open", title: "Connect, unlock or lock the library", run: () => setConnectOpen(true) },
      ]),
    [registry, toggleTheme],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const command = registry.forKey(e);
      if (command) {
        e.preventDefault();
        command.run();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [registry]);

  const reloadLibrary = useCallback(() => {
    libraryRef.current = loadLibrary();
    setLibraryState(libraryRef.current);
  }, []);
  const { status: syncStatus, syncNow } = useSync(secrets, reloadLibrary);

  const clientId = secrets?.googleClientId;
  // Load Google's sign-in script ahead of time: the window may only open straight from a click.
  useEffect(() => {
    if (clientId) void prepareGoogleSignIn(clientId).catch((e: unknown) => setDriveNote(e instanceof Error ? e.message : "Couldn't load Google sign-in."));
  }, [clientId]);

  const signInGoogle = useCallback(() => {
    if (!clientId) return;
    void signInToGoogle(clientId).then((r) => {
      setGoogleSignedIn(googleToken() !== null);
      if (r.ok) {
        setDriveNote(null);
        announce("Signed in to Google Drive");
      } else {
        setDriveNote(r.error);
        setConnectOpen(true);
      }
    });
  }, [clientId, announce]);

  const uploadToDrive = useCallback(async () => {
    const token = googleToken();
    if (!token) return setGoogleSignedIn(false);
    const todo = papersToUpload(Object.values(loadLibrary().papers));
    if (todo.length === 0) return setDriveNote("Every PDF is already in Google Drive.");
    setUploading(true);
    try {
      const r = await uploadPdfs(
        todo,
        new DriveClient(token),
        (paperId, pdf) =>
          setLibrary((doc) => {
            const p = doc.papers[paperId];
            return p ? { ...doc, papers: { ...doc.papers, [paperId]: { ...p, pdf } } } : doc;
          }),
        (done, total) => setDriveNote(`Uploading ${Math.min(done + 1, total)} of ${total}…`),
      );
      setDriveNote(r.failed.length ? `Uploaded ${r.uploaded}. Couldn't upload: ${r.failed.join(", ")}.` : `Uploaded ${r.uploaded} ${r.uploaded === 1 ? "PDF" : "PDFs"} to Google Drive.`);
      announce("Upload finished");
    } catch (e) {
      if (e instanceof DriveError && e.status === 401) {
        forgetGoogleToken();
        setGoogleSignedIn(false);
      }
      setDriveNote(e instanceof Error ? e.message : "Upload failed.");
    } finally {
      setUploading(false);
    }
  }, [setLibrary, announce]);

  useCapture({
    unlocked: secrets !== null,
    driveReady: googleSignedIn,
    getLibrary: () => libraryRef.current,
    setLibrary,
    syncNow,
    announce,
  });

  const connection: Connection = useMemo(() => {
    const open = () => setConnectOpen(true);
    const google = { available: Boolean(clientId), signedIn: googleSignedIn, signIn: signInGoogle };
    if (secrets) return { state: "unlocked", repo: secrets.repo, label: syncLabel(syncStatus), open, google };
    if (vault) return { state: "locked", label: "Unlock", open, google };
    return { state: "none", label: "Connect", open, google };
  }, [secrets, vault, syncStatus, clientId, googleSignedIn, signInGoogle]);

  const services: AppServices = useMemo(
    () => ({ registry, announce, theme, toggleTheme, connection }),
    [registry, announce, theme, toggleTheme, connection],
  );
  const paper = route.name === "paper" ? library.papers[route.id] : undefined;

  return (
    <AppContext.Provider value={services}>
      {route.name === "paper" && paper ? (
        <Reader key={paper.id} paper={paper} setLibrary={setLibrary} />
      ) : (
        <Library library={library} setLibrary={setLibrary} missingPaper={route.name === "paper"} />
      )}
      {paletteOpen && <CommandPalette onClose={() => setPaletteOpen(false)} />}
      {connectOpen && (
        <ConnectPanel vault={vault} secrets={secrets} onVault={setVault} onSecrets={setSecrets} onClose={() => setConnectOpen(false)}>
          <p role="status" data-testid="sync-status">
            {syncLabel(syncStatus)}
            {syncStatus?.lastSyncedAt ? ` · checked ${new Date(syncStatus.lastSyncedAt).toLocaleTimeString()}` : ""}
            {syncStatus?.message ? ` · ${syncStatus.message}` : ""}
          </p>
          <div className="row">
            <button className="btn" type="button" onClick={syncNow}>
              Sync now
            </button>
          </div>
          {clientId ? (
            <div className="row" data-testid="drive-section">
              <span>Google Drive: {googleSignedIn ? "signed in" : "not signed in"}</span>
              {googleSignedIn ? (
                <button className="btn" type="button" onClick={() => void uploadToDrive()} disabled={uploading}>
                  Upload PDFs to Drive
                </button>
              ) : (
                <button className="btn" type="button" onClick={signInGoogle}>
                  Sign in to Google Drive
                </button>
              )}
            </div>
          ) : (
            <p className="meta">To keep PDFs in Google Drive, choose Change settings and add a Google client ID.</p>
          )}
          {driveNote && (
            <p className="meta" role="status" data-testid="drive-note">
              {driveNote}
            </p>
          )}
        </ConnectPanel>
      )}
      <div className="visually-hidden" aria-live="polite" role="status">
        {message}
      </div>
    </AppContext.Provider>
  );
}
