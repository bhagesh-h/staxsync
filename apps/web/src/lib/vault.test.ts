import { describe, expect, it } from "vitest";
import { GitHubClient, gitBlobSha } from "./github";
import { isVaultFile, openVault, parseVault, passphraseProblem, sealVault, vaultFromParam, vaultToParam, type KdfParams } from "./vault";

// Cheap parameters keep the tests fast; the format and code path are the same as the default.
const FAST: KdfParams = { memoryKiB: 1024, iterations: 1, parallelism: 1 };
const secrets = { repo: "someone/library", githubToken: "github_pat_example", googleClientId: "123-abc.apps.googleusercontent.com" };

describe("vault", () => {
  it("opens with the right passphrase and keeps the secrets out of the file", async () => {
    const vault = await sealVault(secrets, "correct horse battery staple ok", FAST);
    expect(isVaultFile(vault)).toBe(true);
    expect(JSON.stringify(vault)).not.toContain("github_pat_example");
    expect(await openVault(vault, "correct horse battery staple ok")).toEqual({ ok: true, secrets });
  });

  it("refuses a wrong passphrase and tampered data", async () => {
    const vault = await sealVault(secrets, "correct horse battery staple ok", FAST);
    expect(await openVault(vault, "wrong horse battery staple ok")).toEqual({ ok: false, reason: "wrong-passphrase" });
    const flipped = vault.data.startsWith("A") ? `B${vault.data.slice(1)}` : `A${vault.data.slice(1)}`;
    expect((await openVault({ ...vault, data: flipped }, "correct horse battery staple ok")).ok).toBe(false);
  });

  it("uses a fresh salt and IV every time", async () => {
    const a = await sealVault(secrets, "same passphrase same passphrase", FAST);
    const b = await sealVault(secrets, "same passphrase same passphrase", FAST);
    expect(a.kdf.salt).not.toBe(b.kdf.salt);
    expect(a.cipher.iv).not.toBe(b.cipher.iv);
  });

  it("round-trips through an unlock link and rejects hostile parameters", async () => {
    const vault = await sealVault(secrets, "correct horse battery staple ok", FAST);
    const param = vaultToParam(vault);
    expect(param).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(vaultFromParam(param)).toEqual(vault);
    expect(vaultFromParam("not-a-vault")).toBeNull();
    expect(parseVault(JSON.stringify({ ...vault, kdf: { ...vault.kdf, memoryKiB: 64 * 1024 * 1024 } }))).toBeNull();
    expect(parseVault(JSON.stringify({ ...vault, version: 2 }))).toBeNull();
  });

  it("asks for 16 characters or 5 words", () => {
    expect(passphraseProblem("short")).not.toBeNull();
    expect(passphraseProblem("sixteen chars!!!")).toBeNull();
    expect(passphraseProblem("ab cd ef gh ij")).toBeNull();
  });
});

describe("git blob ids", () => {
  it("match git's own (`printf 'hello\\n' | git hash-object --stdin`)", async () => {
    expect(await gitBlobSha("hello\n")).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
    expect(await gitBlobSha("")).toBe("e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
  });
});

describe("GitHub client", () => {
  it("sends the ETag and treats 304 as unchanged; an empty repository has no head", async () => {
    const seen: (string | null)[] = [];
    const answers = [new Response(null, { status: 304 }), new Response("{}", { status: 409 }), new Response('{"object":{"sha":"abc"}}', { status: 200, headers: { ETag: '"e2"' } })];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      seen.push(new Headers(init.headers).get("If-None-Match"));
      return answers.shift()!;
    }) as unknown as typeof fetch;
    const gh = new GitHubClient({ token: "t", repo: "me/lib", fetchImpl });
    expect(await gh.getHead("main", '"e1"')).toEqual({ status: "unchanged" });
    expect(await gh.getHead("main")).toEqual({ status: "ok", sha: null });
    expect(await gh.getHead("main")).toEqual({ status: "ok", sha: "abc", etag: '"e2"' });
    expect(seen).toEqual(['"e1"', null, null]);
  });
});

describe("Google Drive client", () => {
  it("names PDFs readably and escapes search values", async () => {
    const { DriveClient, drivePdfName } = await import("./drive");
    expect(drivePdfName({ title: "A/B: test?", authors: ["Ada Lovelace"], year: 1843 }, "x.pdf")).toBe("1843 - Lovelace - A B test.pdf");
    expect(drivePdfName(undefined, "x.pdf")).toBe("x.pdf");
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ files: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    await new DriveClient("t", fetchImpl).findPaperPdf("p_it's");
    expect(new URL(urls[0]!).searchParams.get("q")).toBe("appProperties has { key='paperId' and value='p_it\\'s' } and trashed=false");
  });
});
