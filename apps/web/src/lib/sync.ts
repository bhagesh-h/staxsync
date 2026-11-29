import { GitHubError, gitBlobSha, type GitHubClient, type TreeEntry } from "./github";
import { isNewerFile, isSyncedPath, MAX_FILE_BYTES, mergeFile, type RepoFiles } from "./repo-files";

/**
 * Sync with the GitHub data repository (todo.md §5), without a server:
 *
 * 1. Pull: ask for the branch head with an ETag (an unchanged head costs nothing). If it moved,
 *    list the tree, download only files whose blob id changed, and three-way merge them with
 *    local edits against the last synced copy ("base").
 * 2. Push: commit every file that differs from base in one commit (Git Data API), and move the
 *    branch only as a fast-forward. If another device got there first, pull, merge, try again.
 *
 * Base copies and the head are kept in localStorage per repository, so a reload doesn't
 * re-download everything. Losing them is safe: the next sync merges without a base.
 */

const BRANCH = "main";
const STATE_VERSION = 1;
const MAX_ATTEMPTS = 5;

interface BaseEntry {
  sha: string;
  content: string;
}

interface SyncState {
  version: 1;
  head: string | null;
  tree: string | null;
  etag?: string;
  base: Record<string, BaseEntry>;
}

export interface SyncHost {
  /** Current local state as repository files (after asking open editors to save). */
  readLocal(): RepoFiles;
  /** Write merged files back into local state; `changed` lists paths whose content changed. */
  applyLocal(files: RepoFiles, changed: string[]): void;
}

export type SyncPhase = "idle" | "syncing" | "offline" | "error";

export interface SyncStatus {
  phase: SyncPhase;
  /** Local changes not yet in GitHub. */
  pending: number;
  lastSyncedAt?: number;
  message?: string;
}

function emptyState(): SyncState {
  return { version: STATE_VERSION, head: null, tree: null, base: {} };
}

function stateKey(repo: string): string {
  return `staxsync.sync.${repo}`;
}

export function loadSyncState(repo: string): SyncState {
  try {
    const raw = localStorage.getItem(stateKey(repo));
    const s = raw ? (JSON.parse(raw) as SyncState) : null;
    return s?.version === STATE_VERSION && typeof s.base === "object" && s.base !== null ? s : emptyState();
  } catch {
    return emptyState();
  }
}

function saveSyncState(repo: string, state: SyncState): void {
  try {
    localStorage.setItem(stateKey(repo), JSON.stringify(state));
  } catch {
    // Full storage: sync still works, it just re-checks more files next time.
  }
}

export function clearSyncState(repo: string): void {
  try {
    localStorage.removeItem(stateKey(repo));
  } catch {
    // Nothing to clear.
  }
}

/** Paths whose local content differs from the last synced copy (newer-version files excluded). */
function changedPaths(local: RepoFiles, base: Record<string, BaseEntry>): string[] {
  const paths = new Set([...Object.keys(local), ...Object.keys(base)]);
  return [...paths].filter((p) => isSyncedPath(p) && local[p] !== base[p]?.content && !isNewerFile(base[p]?.content)).sort();
}

async function inBatches<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

export class SyncEngine {
  private state: SyncState;
  private running: Promise<void> | null = null;
  private again = false;
  private listeners = new Set<(s: SyncStatus) => void>();
  status: SyncStatus = { phase: "idle", pending: 0 };

  constructor(
    private readonly client: GitHubClient,
    private readonly host: SyncHost,
    private readonly device = "browser",
  ) {
    this.state = loadSyncState(client.repo);
  }

  subscribe(fn: (s: SyncStatus) => void): () => void {
    this.listeners.add(fn);
    fn(this.status);
    return () => this.listeners.delete(fn);
  }

  private setStatus(patch: Partial<SyncStatus>): void {
    this.status = { ...this.status, ...patch };
    for (const fn of this.listeners) fn(this.status);
  }

  /** Number of local changes not yet committed. */
  pending(): number {
    return changedPaths(this.host.readLocal(), this.state.base).length;
  }

  refreshPending(): void {
    this.setStatus({ pending: this.pending() });
  }

  /** Runs a sync; calls while one is running queue exactly one more run. */
  sync(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.runOnce();
      } while (this.again);
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async runOnce(): Promise<void> {
    this.setStatus({ phase: "syncing" });
    try {
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        await this.pull();
        const pushed = await this.push();
        if (pushed) break;
        // Another device committed between our pull and push: wait a moment, merge again.
        await new Promise((r) => setTimeout(r, 200 + Math.random() * 600 * (attempt + 1)));
        if (attempt === MAX_ATTEMPTS - 1) throw new GitHubError(0, "Couldn't save: other devices kept saving at the same moment. Will retry.");
      }
      saveSyncState(this.client.repo, this.state);
      this.setStatus({ phase: "idle", pending: this.pending(), lastSyncedAt: Date.now(), message: undefined });
    } catch (e) {
      saveSyncState(this.client.repo, this.state);
      const offline = e instanceof GitHubError && e.status === 0 && /reach/.test(e.message);
      this.setStatus({ phase: offline ? "offline" : "error", pending: this.pending(), message: e instanceof Error ? e.message : "Sync failed." });
    }
  }

  private async pull(): Promise<void> {
    const head = await this.client.getHead(BRANCH, this.state.head ? this.state.etag : undefined);
    if (head.status === "unchanged") return;
    if (head.sha === this.state.head) {
      this.state.etag = head.etag;
      return;
    }
    if (head.sha === null) {
      // Empty repository: nothing to merge.
      this.state = { ...this.state, head: null, tree: null, etag: undefined };
      return;
    }

    const tree = await this.client.getCommitTree(head.sha);
    const items = (await this.client.getTree(tree)).filter((i) => i.type === "blob" && isSyncedPath(i.path));
    const remoteSha = new Map(items.map((i) => [i.path, i.sha]));
    const base = this.state.base;

    // Download only files whose blob id differs from our base copy.
    const toFetch = items.filter((i) => base[i.path]?.sha !== i.sha);
    const fetched = new Map<string, string>();
    await inBatches(toFetch, 6, async (i) => {
      const text = await this.client.getBlobText(i.sha);
      if (text.length <= MAX_FILE_BYTES) fetched.set(i.path, text);
    });

    const remote: RepoFiles = {};
    for (const [path, sha] of remoteSha) {
      const text = base[path]?.sha === sha ? base[path].content : fetched.get(path);
      if (text !== undefined) remote[path] = text;
    }

    const local = this.host.readLocal();
    const next: RepoFiles = { ...local };
    const changed: string[] = [];
    const remoteChanged = new Set([...toFetch.map((i) => i.path), ...Object.keys(base).filter((p) => !remoteSha.has(p))]);
    for (const path of remoteChanged) {
      const merged = mergeFile(path, base[path]?.content, local[path], remote[path]);
      if (merged === local[path]) continue;
      if (merged === undefined) delete next[path];
      else next[path] = merged;
      changed.push(path);
    }
    if (changed.length > 0) this.host.applyLocal(next, changed);

    const newBase: Record<string, BaseEntry> = {};
    for (const [path, sha] of remoteSha) {
      const content = remote[path];
      if (content !== undefined) newBase[path] = { sha, content };
    }
    this.state = { ...this.state, head: head.sha, tree, etag: head.etag, base: newBase };
  }

  /** Commits local changes. `false` = the branch moved meanwhile (pull and try again). */
  private async push(): Promise<boolean> {
    let local = this.host.readLocal();
    let paths = changedPaths(local, this.state.base);
    if (paths.length === 0) return true;

    if (this.state.head === null) {
      // The Git Data API can't start an empty repository; the contents API can.
      await this.client.createFile("schema-version.json", `${JSON.stringify({ version: 1 }, null, 2)}\n`, "Start StaxSync library");
      return false;
    }

    // Read again right before committing so the commit has the newest edits.
    local = this.host.readLocal();
    paths = changedPaths(local, this.state.base);
    const entries: TreeEntry[] = paths.map((path) =>
      local[path] === undefined ? { path, mode: "100644", type: "blob", sha: null } : { path, mode: "100644", type: "blob", content: local[path] },
    );
    const tree = await this.client.createTree(this.state.tree, entries);
    const message = `Save ${paths.length} ${paths.length === 1 ? "change" : "changes"} from ${this.device}`;
    const commit = await this.client.createCommit(message, tree, [this.state.head]);
    if (!(await this.client.updateHead(BRANCH, commit))) return false;

    const base = { ...this.state.base };
    for (const path of paths) {
      const content = local[path];
      if (content === undefined) delete base[path];
      else base[path] = { sha: await gitBlobSha(content), content };
    }
    this.state = { ...this.state, head: commit, tree, etag: undefined, base };
    return true;
  }
}
