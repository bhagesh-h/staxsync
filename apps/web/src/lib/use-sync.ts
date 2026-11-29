import { useEffect, useState } from "react";
import { GitHubClient } from "./github";
import { isLeavingForSignIn } from "./google";
import { fromRepoFiles, toRepoFiles } from "./repo-files";
import { loadLibrary, loadPaper, onLocalChange, saveLibrary, savePaper } from "./storage";
import { SyncEngine, type SyncStatus } from "./sync";
import type { VaultSecrets } from "./vault";

/** Open editors save their unsaved state when this fires (before sync reads local data). */
export const FLUSH_EVENT = "staxsync:flush";
/** Fired after merged remote changes were written locally; `detail` = changed paper ids. */
export const REMOTE_EVENT = "staxsync:remote";

const SAVE_DELAY_MS = 4_000;
const MIN_GAP_MS = 10_000;
const POLL_FOCUSED_MS = 3_000;
const POLL_VISIBLE_MS = 15_000;

function deviceName(): string {
  const ua = navigator.userAgent;
  if (/iPad|Macintosh.*Mobile/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "iPad";
  if (/iPhone/.test(ua)) return "iPhone";
  if (/Android/.test(ua)) return "Android";
  if (/Windows/.test(ua)) return "Windows";
  if (/Macintosh/.test(ua)) return "Mac";
  if (/CrOS/.test(ua)) return "Chromebook";
  if (/Linux/.test(ua)) return "Linux";
  return "browser";
}

function paperIdOf(path: string): string | null {
  return /^(?:annotations|notes|papers)\/(.+)\.(?:json|md)$/.exec(path)?.[1] ?? null;
}

/**
 * Keeps local data and the GitHub data repository in sync while the library is unlocked.
 * `onLibrary` receives the library after remote changes were merged in.
 */
export function useSync(secrets: VaultSecrets | null, onLibrary: () => void): { status: SyncStatus | null; syncNow: () => void } {
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [engine, setEngine] = useState<SyncEngine | null>(null);

  useEffect(() => {
    if (!secrets) {
      setStatus(null);
      setEngine(null);
      return;
    }
    const client = new GitHubClient({ token: secrets.githubToken, repo: secrets.repo });
    const e = new SyncEngine(
      client,
      {
        readLocal() {
          window.dispatchEvent(new Event(FLUSH_EVENT));
          return toRepoFiles(loadLibrary(), loadPaper);
        },
        applyLocal(files, changed) {
          const next = fromRepoFiles(files);
          const paperIds = new Set(changed.map(paperIdOf).filter((id): id is string => id !== null));
          saveLibrary(next.library);
          for (const id of paperIds) {
            const doc = loadPaper(id);
            const synced = next.papers[id] ?? { annotations: [], note: "" };
            savePaper({ ...doc, annotations: synced.annotations, note: synced.note });
          }
          onLibrary();
          window.dispatchEvent(new CustomEvent(REMOTE_EVENT, { detail: [...paperIds] }));
        },
      },
      deviceName(),
    );
    setEngine(e);
    const unsubscribe = e.subscribe(setStatus);

    let lastRun = 0;
    let saveTimer: number | undefined;
    const run = () => {
      window.clearTimeout(saveTimer);
      saveTimer = undefined;
      lastRun = Date.now();
      void e.sync();
    };
    const scheduleSave = () => {
      e.refreshPending();
      window.clearTimeout(saveTimer);
      const at = Math.max(Date.now() + SAVE_DELAY_MS, lastRun + MIN_GAP_MS);
      saveTimer = window.setTimeout(run, at - Date.now());
    };
    const stopLocal = onLocalChange(scheduleSave);

    const poll = window.setInterval(() => {
      if (document.visibilityState !== "visible" || saveTimer !== undefined) return;
      const gap = document.hasFocus() ? POLL_FOCUSED_MS : POLL_VISIBLE_MS;
      if (Date.now() - lastRun >= gap) run();
    }, 1_000);

    const onVisibility = () => {
      // Hidden tabs on phones may be frozen soon: save now. Visible again: catch up now.
      if (document.visibilityState === "hidden" ? e.status.pending > 0 || saveTimer !== undefined : true) run();
    };
    const onFocus = () => run();
    const onBeforeUnload = (ev: BeforeUnloadEvent) => {
      if (e.pending() > 0 && !isLeavingForSignIn()) {
        ev.preventDefault();
        void e.sync();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    window.addEventListener("beforeunload", onBeforeUnload);
    run();

    return () => {
      unsubscribe();
      stopLocal();
      window.clearTimeout(saveTimer);
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [secrets, onLibrary]);

  return { status, syncNow: () => void engine?.sync() };
}

/** One short phrase for the header: what's saved and what isn't. */
export function syncLabel(status: SyncStatus | null): string {
  if (!status) return "Connected";
  if (status.phase === "offline") return status.pending > 0 ? `Offline, ${status.pending} not saved` : "Offline";
  if (status.phase === "error") return "Not saved";
  if (status.phase === "syncing" && status.pending > 0) return "Saving…";
  if (status.pending > 0) return `${status.pending} not saved`;
  return "Saved";
}
