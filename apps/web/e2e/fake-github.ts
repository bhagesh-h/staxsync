import { createHash } from "node:crypto";
import type { BrowserContext, Page, Route } from "@playwright/test";

/**
 * An in-memory GitHub repository behind page.route: just the REST endpoints StaxSync uses
 * (repo, refs, commits, recursive trees, blobs, contents). Blob ids are real git blob ids, so
 * the website's own hashing matches. Several pages or contexts can share one fake repository,
 * which is how the tests play two devices. No network, no real account.
 */

interface Commit {
  tree: string;
  parents: string[];
  message: string;
}

const sha1 = (s: string | Buffer) => createHash("sha1").update(s).digest("hex");
const blobSha = (content: string) => {
  const body = Buffer.from(content, "utf8");
  return sha1(Buffer.concat([Buffer.from(`blob ${body.length}\0`), body]));
};

export class FakeGitHub {
  readonly blobs = new Map<string, string>();
  readonly trees = new Map<string, Map<string, string>>();
  readonly commits = new Map<string, Commit>();
  head: string | null = null;
  /** Number of commits created through the API (not counting `commitFiles`). */
  apiCommits = 0;
  /** Each request as "METHOD path", for assertions. */
  readonly log: string[] = [];

  constructor(
    readonly repo = "someone/library",
    readonly token = "github_pat_fake_token",
    readonly isPrivate = true,
  ) {}

  private storeTree(files: Map<string, string>): string {
    const sha = sha1(JSON.stringify([...files].sort(([a], [b]) => a.localeCompare(b))));
    this.trees.set(sha, new Map(files));
    return sha;
  }

  private storeBlob(content: string): string {
    const sha = blobSha(content);
    this.blobs.set(sha, content);
    return sha;
  }

  private storeCommit(commit: Commit): string {
    const sha = sha1(JSON.stringify(commit) + Math.random());
    this.commits.set(sha, commit);
    return sha;
  }

  /** Path → content at the head commit. */
  files(): Record<string, string> {
    if (!this.head) return {};
    const tree = this.trees.get(this.commits.get(this.head)!.tree)!;
    return Object.fromEntries([...tree].map(([path, sha]) => [path, this.blobs.get(sha)!]));
  }

  /** Commit as "another device" would (null content deletes the path). */
  commitFiles(changes: Record<string, string | null>, message = "Other device"): void {
    const files = new Map(this.head ? this.trees.get(this.commits.get(this.head)!.tree)! : []);
    for (const [path, content] of Object.entries(changes)) {
      if (content === null) files.delete(path);
      else files.set(path, this.storeBlob(content));
    }
    this.head = this.storeCommit({ tree: this.storeTree(files), parents: this.head ? [this.head] : [], message });
  }

  async install(target: Page | BrowserContext): Promise<void> {
    await target.route("https://api.github.com/**", (route) => this.handle(route));
  }

  private async handle(route: Route): Promise<void> {
    const req = route.request();
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE",
      "Access-Control-Allow-Headers": "Authorization, Content-Type, If-None-Match, X-GitHub-Api-Version, Accept",
      "Access-Control-Expose-Headers": "ETag",
    };
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const url = new URL(req.url());
    const prefix = `/repos/${this.repo}`;
    const reply = (status: number, body?: unknown, headers: Record<string, string> = {}) =>
      route.fulfill({ status, headers: { ...cors, "Content-Type": "application/json", ...headers }, body: body === undefined ? "" : JSON.stringify(body) });
    this.log.push(`${req.method()} ${url.pathname}`);

    if (req.headers()["authorization"] !== `Bearer ${this.token}`) return reply(401, { message: "Bad credentials" });
    if (!url.pathname.startsWith(prefix)) return reply(404, { message: "Not Found" });
    const path = url.pathname.slice(prefix.length);
    const body = () => JSON.parse(req.postData() ?? "{}") as Record<string, unknown>;

    if (path === "" && req.method() === "GET") return reply(200, { private: this.isPrivate, default_branch: "main" });

    if (path === "/git/ref/heads/main" && req.method() === "GET") {
      if (!this.head) return reply(409, { message: "Git Repository is empty." });
      const etag = `"${this.head}"`;
      // Real GitHub answers 304 for a matching If-None-Match; Playwright can't fulfil a 304 in every
      // engine, so the fake always answers 200 (the client handles both; unit tests cover 304).
      return reply(200, { object: { sha: this.head } }, { ETag: etag });
    }

    let m = /^\/git\/commits\/([0-9a-f]+)$/.exec(path);
    if (m && req.method() === "GET") {
      const c = this.commits.get(m[1]!);
      return c ? reply(200, { sha: m[1], tree: { sha: c.tree }, parents: c.parents.map((sha) => ({ sha })) }) : reply(404);
    }

    m = /^\/git\/trees\/([0-9a-f]+)$/.exec(path);
    if (m && req.method() === "GET") {
      const t = this.trees.get(m[1]!);
      if (!t) return reply(404);
      return reply(200, { sha: m[1], truncated: false, tree: [...t].map(([p, sha]) => ({ path: p, type: "blob", mode: "100644", sha })) });
    }

    m = /^\/git\/blobs\/([0-9a-f]+)$/.exec(path);
    if (m && req.method() === "GET") {
      const content = this.blobs.get(m[1]!);
      if (content === undefined) return reply(404);
      return reply(200, { sha: m[1], encoding: "base64", content: Buffer.from(content, "utf8").toString("base64").replace(/(.{60})/g, "$1\n") });
    }

    if (path === "/git/trees" && req.method() === "POST") {
      const b = body() as { base_tree?: string; tree: { path: string; content?: string; sha?: string | null }[] };
      const files = new Map(b.base_tree ? (this.trees.get(b.base_tree) ?? []) : []);
      if (b.base_tree && !this.trees.has(b.base_tree)) return reply(422, { message: "base_tree not found" });
      for (const e of b.tree) {
        if (e.sha === null) files.delete(e.path);
        else if (typeof e.content === "string") files.set(e.path, this.storeBlob(e.content));
        else if (e.sha) files.set(e.path, e.sha);
      }
      return reply(201, { sha: this.storeTree(files) });
    }

    if (path === "/git/commits" && req.method() === "POST") {
      const b = body() as { message: string; tree: string; parents: string[] };
      if (!this.trees.has(b.tree)) return reply(422, { message: "tree not found" });
      this.apiCommits++;
      return reply(201, { sha: this.storeCommit({ tree: b.tree, parents: b.parents, message: b.message }) });
    }

    if (path === "/git/refs/heads/main" && req.method() === "PATCH") {
      const b = body() as { sha: string; force?: boolean };
      const c = this.commits.get(b.sha);
      if (!c) return reply(422, { message: "Object does not exist" });
      const fastForward = this.head === null ? c.parents.length === 0 : c.parents.includes(this.head);
      if (!fastForward && !b.force) return reply(422, { message: "Update is not a fast forward" });
      this.head = b.sha;
      return reply(200, { object: { sha: b.sha } });
    }

    m = /^\/contents\/(.+)$/.exec(path);
    if (m && req.method() === "PUT") {
      const b = body() as { content: string; message: string };
      if (this.head && this.files()[m[1]!] !== undefined) return reply(422, { message: "sha wasn't supplied" });
      this.commitFiles({ [m[1]!]: Buffer.from(b.content, "base64").toString("utf8") }, b.message);
      return reply(201, { commit: { sha: this.head } });
    }

    return reply(404, { message: `Fake GitHub doesn't implement ${req.method()} ${path}` });
  }
}

export const PASSPHRASE = "correct horse battery staple ok";

/** Fills in the Connect form and waits until the library is connected. */
export async function connect(page: Page, fake: FakeGitHub, opts: { remember?: boolean; token?: string; googleClientId?: string } = {}): Promise<void> {
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  const panel = page.getByTestId("connect-panel");
  await panel.getByLabel("Repository").fill(fake.repo);
  await panel.getByLabel("GitHub token").fill(opts.token ?? fake.token);
  if (opts.googleClientId) await panel.getByLabel("Google client ID (optional)").fill(opts.googleClientId);
  await panel.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await panel.getByLabel("Passphrase again").fill(PASSPHRASE);
  if (opts.remember) await panel.getByLabel("Remember this device").check();
  await panel.getByRole("button", { name: "Connect", exact: true }).click();
}
