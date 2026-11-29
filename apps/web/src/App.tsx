import { useCallback, useEffect, useMemo, useState } from "react";
import { AppContext, type AppServices, type Connection } from "./app-context";
import { CommandPalette } from "./components/CommandPalette";
import { ConnectPanel } from "./components/ConnectPanel";
import { Library } from "./components/Library";
import { Reader } from "./components/Reader";
import { CommandRegistry } from "./lib/commands";
import { fetchPublishedVault, loadSession, loadStoredVault, storeVault } from "./lib/connection";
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

  const setLibrary = useCallback((update: (doc: LibraryDoc) => LibraryDoc) => {
    setLibraryState((prev) => {
      const next = update(prev);
      if (next !== prev) saveLibrary(next);
      return next;
    });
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

  const reloadLibrary = useCallback(() => setLibraryState(loadLibrary()), []);
  const { status: syncStatus, syncNow } = useSync(secrets, reloadLibrary);

  const connection: Connection = useMemo(() => {
    const open = () => setConnectOpen(true);
    if (secrets) return { state: "unlocked", repo: secrets.repo, label: syncLabel(syncStatus), open };
    if (vault) return { state: "locked", label: "Unlock", open };
    return { state: "none", label: "Connect", open };
  }, [secrets, vault, syncStatus]);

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
        </ConnectPanel>
      )}
      <div className="visually-hidden" aria-live="polite" role="status">
        {message}
      </div>
    </AppContext.Provider>
  );
}
