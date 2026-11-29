import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import type { GitHubClient, RepoTreeItem, TreeEntry } from "./github";
import { mergeRecords, mergeSet, mergeText } from "./merge";
import { fromRepoFiles, mergeFile, type RepoFiles } from "./repo-files";
import { SyncEngine } from "./sync";
import type { Annotation } from "./types";

// localStorage stand-in for the engine's saved state.
beforeEach(() => {
  const store = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  } as Storage;
});

const blobSha = (text: string) => {
  const body = Buffer.from(text, "utf8");
  return createHash("sha1").update(Buffer.concat([Buffer.from(`blob ${body.length}\0`), body])).digest("hex");
};

/** In-memory repository with the same behaviour as GitHub for the calls sync makes. */
class MemoryRepo {
  blobs = new Map<string, string>();
  trees = new Map<string, Map<string, string>>();
  commits = new Map<string, { tree: string; parents: string[] }>();
  head: string | null = null;
  n = 0;
  /** Runs once right before the next ref update (to simulate another device racing). */
  beforeUpdate: (() => Promise<void>) | null = null;

  files(): RepoFiles {
    if (!this.head) return {};
    const t = this.trees.get(this.commits.get(this.head)!.tree)!;
    return Object.fromEntries([...t].map(([p, s]) => [p, this.blobs.get(s)!]));
  }

  client(): GitHubClient {
    const repo = this;
    return {
      repo: "me/lib",
      async getHead() {
        return { status: "ok" as const, sha: repo.head, etag: repo.head ?? undefined };
      },
      async getCommitTree(sha: string) {
        return repo.commits.get(sha)!.tree;
      },
      async getTree(sha: string): Promise<RepoTreeItem[]> {
        return [...repo.trees.get(sha)!].map(([path, s]) => ({ path, sha: s, type: "blob" as const }));
      },
      async getBlobText(sha: string) {
        return repo.blobs.get(sha)!;
      },
      async createTree(base: string | null, entries: TreeEntry[]) {
        const files = new Map(base ? repo.trees.get(base)! : []);
        for (const e of entries) {
          if (e.sha === null) files.delete(e.path);
          else {
            const s = blobSha(e.content!);
            repo.blobs.set(s, e.content!);
            files.set(e.path, s);
          }
        }
        const id = `t${repo.n++}`;
        repo.trees.set(id, files);
        return id;
      },
      async createCommit(_m: string, tree: string, parents: string[]) {
        const id = `c${repo.n++}`;
        repo.commits.set(id, { tree, parents });
        return id;
      },
      async updateHead(_b: string, sha: string) {
        if (repo.beforeUpdate) {
          const f = repo.beforeUpdate;
          repo.beforeUpdate = null;
          await f();
        }
        const c = repo.commits.get(sha)!;
        if (repo.head && !c.parents.includes(repo.head)) return false;
        repo.head = sha;
        return true;
      },
      async createFile(path: string, content: string) {
        const self = this as unknown as GitHubClient;
        const tree = await self.createTree(null, [{ path, mode: "100644", type: "blob", content }]);
        repo.head = await self.createCommit("init", tree, []);
      },
    } as unknown as GitHubClient;
  }
}

/** A device: its local files plus an engine. */
function device(repo: MemoryRepo, name: string, initial: RepoFiles = {}) {
  const d = { files: { ...initial } as RepoFiles, engine: null as unknown as SyncEngine };
  // Each device keeps its own sync state (separate browsers): give each its own storage key.
  d.engine = new SyncEngine({ ...repo.client(), repo: `me/lib-${name}` } as GitHubClient, {
    readLocal: () => ({ ...d.files }),
    applyLocal: (files) => {
      d.files = { ...files };
    },
  });
  return d;
}

const ann = (id: string, updatedAt = "2026-01-01T00:00:00Z", comment = ""): Annotation => ({
  id,
  kind: "highlight",
  page: 0,
  comment,
  replies: [],
  input: "mouse",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt,
});
const annFile = (...list: Annotation[]) => `${JSON.stringify({ version: 1, paperId: "p1", annotations: list }, null, 2)}\n`;
const paperFile = (tags: string[], status = "unread") =>
  `${JSON.stringify({ version: 1, id: "p1", file: "a.pdf", size: 1, tags, status, addedAt: "2026-01-01T00:00:00Z" }, null, 2)}\n`;

describe("merge rules", () => {
  it("sets keep additions and removals from both sides", () => {
    expect(mergeSet(["a", "b"], ["a", "b", "c"], ["b", "d"])).toEqual(["b", "d", "c"]);
    expect(mergeSet(undefined, ["x"], ["y"])).toEqual(["y", "x"]);
  });

  it("records: concurrent additions survive; a deletion loses to an edit", () => {
    const base = [ann("1"), ann("2")];
    const local = [ann("1", "2026-02-01T00:00:00Z", "edited"), ann("3")]; // edits 1, deletes 2, adds 3
    const remote = [ann("1"), ann("2", "2026-02-02T00:00:00Z", "kept"), ann("4")]; // edits 2, adds 4
    const ids = mergeRecords(base, local, remote).map((a) => [a.id, a.comment]);
    expect(ids).toEqual([
      ["1", "edited"],
      ["2", "kept"],
      ["4", ""],
      ["3", ""],
    ]);
  });

  it("text: both edits are kept when they conflict", () => {
    expect(mergeText("x", "x local", "x")).toBe("x local");
    expect(mergeText("x", "local", "remote")).toBe("remote\n\n---\n\nlocal");
  });

  it("papers: tags merge as sets, a one-sided field change wins", () => {
    const merged = mergeFile("papers/p1.json", paperFile(["t1"]), paperFile(["t1", "t2"], "read"), paperFile([]));
    const p = JSON.parse(merged!);
    expect(p.tags).toEqual(["t2"]);
    expect(p.status).toBe("read");
  });

  it("never rewrites a file from a newer version", () => {
    const newer = `{"version": 9, "whatever": true}`;
    expect(mergeFile("papers/p1.json", paperFile([]), paperFile(["t"]), newer)).toBe(newer);
  });

  it("drops hostile paths and shapes when reading files", () => {
    const state = fromRepoFiles({
      "papers/../../evil.json": paperFile([]),
      "papers/p1.json": paperFile(["t1"]),
      "annotations/p1.json": `${JSON.stringify({ version: 1, paperId: "p1", annotations: [ann("ok"), { id: 5 }, null] })}`,
    });
    expect(Object.keys(state.library.papers)).toEqual(["p1"]);
    expect(state.papers.p1!.annotations.map((a) => a.id)).toEqual(["ok"]);
  });
});

describe("sync engine", () => {
  it("starts an empty repository and commits local files", async () => {
    const repo = new MemoryRepo();
    const a = device(repo, "a", { "papers/p1.json": paperFile(["t1"]) });
    await a.engine.sync();
    expect(a.engine.status.phase).toBe("idle");
    expect(repo.files()["papers/p1.json"]).toBe(paperFile(["t1"]));
    expect(repo.files()["schema-version.json"]).toBeDefined();
    expect(a.engine.pending()).toBe(0);
  });

  it("two devices converge, keeping both sides' highlights", async () => {
    const repo = new MemoryRepo();
    const a = device(repo, "a", { "papers/p1.json": paperFile([]) });
    await a.engine.sync();
    const b = device(repo, "b", {});
    await b.engine.sync();
    expect(b.files["papers/p1.json"]).toBe(paperFile([]));

    a.files["annotations/p1.json"] = annFile(ann("fromA"));
    b.files["annotations/p1.json"] = annFile(ann("fromB"));
    await a.engine.sync();
    await b.engine.sync();
    await a.engine.sync();

    const ids = (files: RepoFiles) => JSON.parse(files["annotations/p1.json"]!).annotations.map((x: Annotation) => x.id).sort();
    expect(ids(repo.files())).toEqual(["fromA", "fromB"]);
    expect(ids(a.files)).toEqual(["fromA", "fromB"]);
    expect(ids(b.files)).toEqual(["fromA", "fromB"]);
  });

  it("retries when another device commits between pull and push", async () => {
    const repo = new MemoryRepo();
    const a = device(repo, "a", { "papers/p1.json": paperFile([]) });
    await a.engine.sync();
    const b = device(repo, "b", {});
    await b.engine.sync();

    b.files["notes/p1.md"] = "from b";
    a.files["papers/p1.json"] = paperFile(["tagA"]);
    repo.beforeUpdate = () => a.engine.sync(); // A wins the race
    await b.engine.sync();

    expect(repo.files()["notes/p1.md"]).toBe("from b");
    expect(JSON.parse(repo.files()["papers/p1.json"]!).tags).toEqual(["tagA"]);
    expect(b.engine.pending()).toBe(0);
  });

  it("a deletion on one device reaches the other", async () => {
    const repo = new MemoryRepo();
    const a = device(repo, "a", { "papers/p1.json": paperFile([]), "notes/p1.md": "note" });
    await a.engine.sync();
    const b = device(repo, "b", {});
    await b.engine.sync();
    delete a.files["notes/p1.md"];
    await a.engine.sync();
    await b.engine.sync();
    expect(repo.files()["notes/p1.md"]).toBeUndefined();
    expect(b.files["notes/p1.md"]).toBeUndefined();
  });
});
