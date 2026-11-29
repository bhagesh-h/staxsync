import type { BrowserContext, Page, Route } from "@playwright/test";

/**
 * Google sign-in and Drive v3, in memory, behind page.route. Drive keeps folders and
 * PDFs, answers the searches StaxSync makes, and only serves files to the right token.
 */

export const GOOGLE_CLIENT_ID = "123-test.apps.googleusercontent.com";
const TOKEN = "fake-google-token";

interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  appProperties: Record<string, string>;
  bytes?: Buffer;
}

export class FakeGoogle {
  readonly files = new Map<string, DriveFile>();
  private uploads = new Map<string, Omit<DriveFile, "id" | "bytes">>();
  private n = 0;
  signIns = 0;

  pdfs(): DriveFile[] {
    return [...this.files.values()].filter((f) => f.mimeType === "application/pdf");
  }

  async install(target: Page | BrowserContext): Promise<void> {
    await target.route("https://accounts.google.com/**", (route) => this.signIn(route));
    await target.route("https://www.googleapis.com/**", (route) => this.drive(route));
  }

  /**
   * Google's sign-in script, replaced by one that answers like Google does once you have agreed:
   * the token arrives through the callback (no popup in tests, nothing in the address bar).
   */
  private async signIn(route: Route): Promise<void> {
    if (new URL(route.request().url()).pathname !== "/gsi/client") return route.fulfill({ status: 404, body: "" });
    this.signIns++;
    const script = `window.google = { accounts: { oauth2: { initTokenClient(cfg) {
      return { requestAccessToken() { setTimeout(() => {
        if (cfg.client_id !== ${JSON.stringify(GOOGLE_CLIENT_ID)}) { cfg.error_callback && cfg.error_callback({ type: "unknown" }); return; }
        cfg.callback({ access_token: ${JSON.stringify(TOKEN)}, token_type: "Bearer", expires_in: 3599, scope: cfg.scope });
      }, 20); } };
    } } } };`;
    await route.fulfill({ status: 200, contentType: "text/javascript", body: script });
  }

  private async drive(route: Route): Promise<void> {
    const req = route.request();
    const cors = {
      "Access-Control-Allow-Origin": req.headers()["origin"] ?? "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "authorization, content-type, x-upload-content-type, x-upload-content-length, range",
      "Access-Control-Expose-Headers": "X-GUploader-UploadID",
    };
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
      route.fulfill({ status, headers: { ...cors, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    if (req.headers()["authorization"] !== `Bearer ${TOKEN}`) return json(401, { error: { code: 401 } });

    const url = new URL(req.url());
    const path = url.pathname;

    if (path === "/drive/v3/files" && req.method() === "GET") {
      const q = url.searchParams.get("q") ?? "";
      const name = /name='([^']*)'/.exec(q)?.[1];
      const parent = /'([^']*)' in parents/.exec(q)?.[1];
      const paperId = /key='paperId' and value='([^']*)'/.exec(q)?.[1];
      const match = [...this.files.values()].filter(
        (f) => (name === undefined || f.name === name) && (parent === undefined || f.parents.includes(parent)) && (paperId === undefined || f.appProperties.paperId === paperId),
      );
      return json(200, { files: match.slice(0, 1).map((f) => ({ id: f.id })) });
    }

    if (path === "/drive/v3/files" && req.method() === "POST") {
      const b = JSON.parse(req.postData() ?? "{}") as { name: string; mimeType: string; parents: string[] };
      const id = `folder${++this.n}`;
      this.files.set(id, { id, name: b.name, mimeType: b.mimeType, parents: b.parents, appProperties: {} });
      return json(200, { id });
    }

    if (path === "/upload/drive/v3/files" && req.method() === "POST" && url.searchParams.get("uploadType") === "resumable") {
      const b = JSON.parse(req.postData() ?? "{}") as { name: string; mimeType: string; parents: string[]; appProperties: Record<string, string> };
      const uploadId = `up${++this.n}`;
      this.uploads.set(uploadId, { name: b.name, mimeType: b.mimeType, parents: b.parents, appProperties: b.appProperties ?? {} });
      // No Location header here: browsers don't always see it; StaxSync must fall back to the upload id.
      return route.fulfill({ status: 200, headers: { ...cors, "X-GUploader-UploadID": uploadId }, body: "" });
    }

    if (path === "/upload/drive/v3/files" && req.method() === "PUT") {
      const pending = this.uploads.get(url.searchParams.get("upload_id") ?? "");
      if (!pending) return json(404, { error: { code: 404 } });
      const id = `file${++this.n}`;
      this.files.set(id, { id, ...pending, bytes: req.postDataBuffer() ?? Buffer.alloc(0) });
      return json(200, { id });
    }

    const m = /^\/drive\/v3\/files\/([^/]+)$/.exec(path);
    if (m && req.method() === "GET" && url.searchParams.get("alt") === "media") {
      const f = this.files.get(decodeURIComponent(m[1]!));
      if (!f?.bytes) return json(404, { error: { code: 404 } });
      return route.fulfill({ status: 200, headers: { ...cors, "Content-Type": "application/pdf" }, body: f.bytes });
    }

    return json(404, { error: { message: `Fake Drive doesn't implement ${req.method()} ${path}` } });
  }
}
