import { fromBase64, toBase64 } from "./vault";

/**
 * A small GitHub REST client for the data repository (api.github.com allows browser requests
 * from any origin). Only what sync needs: refs, trees, blobs, commits, and the contents API for
 * the first commit of an empty repository. Tokens never appear in errors.
 */

export const GITHUB_API = "https://api.github.com";

export class GitHubError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "GitHubError";
  }
}

export interface TreeEntry {
  path: string;
  mode: "100644";
  type: "blob";
  /** Inline file content, or `sha: null` to delete the path. */
  content?: string;
  sha?: string | null;
}

export interface RepoTreeItem {
  path: string;
  type: "blob" | "tree" | "commit";
  sha: string;
}

export interface GitHubClientOptions {
  token: string;
  repo: string;
  fetchImpl?: typeof fetch;
  api?: string;
  timeoutMs?: number;
}

function describe(status: number, fallback: string): string {
  switch (status) {
    case 401:
      return "GitHub didn't accept the token (wrong, expired or revoked).";
    case 403:
      return "GitHub refused the request: the token may lack Contents read/write, or a rate limit was hit.";
    case 404:
      return "Repository not found, or the token has no access to it.";
    case 409:
      return "The repository is empty.";
    case 422:
      return "GitHub rejected the change (someone else saved first).";
    default:
      return fallback;
  }
}

export class GitHubClient {
  private readonly fetchImpl: typeof fetch;
  private readonly api: string;
  private readonly timeoutMs: number;

  constructor(private readonly opts: GitHubClientOptions) {
    this.fetchImpl = opts.fetchImpl ?? ((...args) => fetch(...args));
    this.api = opts.api ?? GITHUB_API;
    this.timeoutMs = opts.timeoutMs ?? 20_000;
  }

  get repo(): string {
    return this.opts.repo;
  }

  async request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(`${this.api}/repos/${this.opts.repo}${path}`, {
        method,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${this.opts.token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: abort.signal,
        cache: "no-store",
      });
    } catch {
      throw new GitHubError(0, "Couldn't reach GitHub (offline or blocked).");
    } finally {
      clearTimeout(timer);
    }
  }

  private async json<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.request(method, path, body);
    if (!res.ok) throw new GitHubError(res.status, describe(res.status, `GitHub answered ${res.status}.`));
    return (await res.json()) as T;
  }

  /** Checks that the repository exists and the token can read it. */
  async getRepo(): Promise<{ private: boolean; defaultBranch: string }> {
    const r = await this.json<{ private: boolean; default_branch: string }>("GET", "");
    return { private: r.private, defaultBranch: r.default_branch };
  }

  /**
   * Head commit of a branch. With an ETag, an unchanged branch answers 304, which GitHub does not
   * count against the rate limit. `null` sha = branch or repository is empty.
   */
  async getHead(branch: string, etag?: string): Promise<{ status: "unchanged" } | { status: "ok"; sha: string | null; etag?: string }> {
    const res = await this.request("GET", `/git/ref/heads/${branch}`, undefined, etag ? { "If-None-Match": etag } : {});
    if (res.status === 304) return { status: "unchanged" };
    if (res.status === 404 || res.status === 409) return { status: "ok", sha: null };
    if (!res.ok) throw new GitHubError(res.status, describe(res.status, `GitHub answered ${res.status}.`));
    const body = (await res.json()) as { object: { sha: string } };
    return { status: "ok", sha: body.object.sha, etag: res.headers.get("ETag") ?? undefined };
  }

  async getCommitTree(commitSha: string): Promise<string> {
    const c = await this.json<{ tree: { sha: string } }>("GET", `/git/commits/${commitSha}`);
    return c.tree.sha;
  }

  async getTree(treeSha: string): Promise<RepoTreeItem[]> {
    const t = await this.json<{ tree: RepoTreeItem[]; truncated: boolean }>("GET", `/git/trees/${treeSha}?recursive=1`);
    if (t.truncated) throw new GitHubError(0, "The data repository is too large to list in one request.");
    return t.tree;
  }

  async getBlobText(sha: string): Promise<string> {
    const b = await this.json<{ content: string; encoding: string }>("GET", `/git/blobs/${sha}`);
    if (b.encoding !== "base64") throw new GitHubError(0, "Unexpected blob encoding.");
    return new TextDecoder().decode(fromBase64(b.content.replace(/\s+/g, "")));
  }

  async createTree(baseTree: string | null, entries: TreeEntry[]): Promise<string> {
    const t = await this.json<{ sha: string }>("POST", "/git/trees", baseTree ? { base_tree: baseTree, tree: entries } : { tree: entries });
    return t.sha;
  }

  async createCommit(message: string, tree: string, parents: string[]): Promise<string> {
    const c = await this.json<{ sha: string }>("POST", "/git/commits", { message, tree, parents });
    return c.sha;
  }

  /** Moves the branch to `sha` only if that is a fast-forward. `false` = someone else committed first. */
  async updateHead(branch: string, sha: string): Promise<boolean> {
    const res = await this.request("PATCH", `/git/refs/heads/${branch}`, { sha, force: false });
    if (res.ok) return true;
    if (res.status === 422 || res.status === 409) return false;
    throw new GitHubError(res.status, describe(res.status, `GitHub answered ${res.status}.`));
  }

  /** First file in an empty repository (the Git Data API refuses to work on an empty repository). */
  async createFile(path: string, content: string, message: string): Promise<void> {
    const res = await this.request("PUT", `/contents/${path}`, { message, content: toBase64(new TextEncoder().encode(content)) });
    if (!res.ok && res.status !== 422) throw new GitHubError(res.status, describe(res.status, `GitHub answered ${res.status}.`));
  }
}

/** Git's blob id for a text file: sha1("blob <bytes>\0<content>"). Lets us compare with tree entries without downloading. */
export async function gitBlobSha(text: string): Promise<string> {
  const body = new TextEncoder().encode(text);
  const header = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(header.length + body.length);
  all.set(header);
  all.set(body, header.length);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", all));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}
