/**
 * A small Google Drive v3 client: one folder (StaxSync/papers), PDF upload, PDF download URL.
 * With the `drive.file` scope, searches only ever see files StaxSync created.
 */

export const DRIVE_API = "https://www.googleapis.com/drive/v3";
export const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const FOLDER = "application/vnd.google-apps.folder";

export class DriveError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "DriveError";
  }
}

/** Escapes a value for a Drive search query string literal. */
function q(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

export function driveFileUrl(fileId: string): string {
  return `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`;
}

export class DriveClient {
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly token: string,
    fetchImpl?: typeof fetch,
  ) {
    this.fetchImpl = fetchImpl ?? ((...args) => fetch(...args));
  }

  private async call(url: string, init: RequestInit = {}): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchImpl(url, { ...init, headers: { Authorization: `Bearer ${this.token}`, ...(init.headers ?? {}) } });
    } catch {
      throw new DriveError(0, "Couldn't reach Google Drive.");
    }
    if (res.status === 401) throw new DriveError(401, "Google sign-in expired. Sign in again.");
    if (res.status === 403) throw new DriveError(403, "Google Drive refused the request (quota or permission).");
    if (!res.ok) throw new DriveError(res.status, `Google Drive answered ${res.status}.`);
    return res;
  }

  private async find(query: string): Promise<string | null> {
    const params = new URLSearchParams({ q: `${query} and trashed=false`, fields: "files(id)", pageSize: "1", spaces: "drive" });
    const body = (await (await this.call(`${DRIVE_API}/files?${params.toString()}`)).json()) as { files?: { id: string }[] };
    return body.files?.[0]?.id ?? null;
  }

  private async folder(name: string, parent: string): Promise<string> {
    const found = await this.find(`mimeType='${FOLDER}' and name='${q(name)}' and '${q(parent)}' in parents`);
    if (found) return found;
    const res = await this.call(`${DRIVE_API}/files?fields=id`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, mimeType: FOLDER, parents: [parent] }),
    });
    return ((await res.json()) as { id: string }).id;
  }

  /** The StaxSync/papers folder, created on first use. */
  async papersFolder(): Promise<string> {
    return this.folder("papers", await this.folder("StaxSync", "root"));
  }

  /** A PDF this website uploaded earlier for this paper, if any (makes uploads safe to repeat). */
  findPaperPdf(paperId: string): Promise<string | null> {
    return this.find(`appProperties has { key='paperId' and value='${q(paperId)}' }`);
  }

  /** Resumable upload (works for large PDFs); returns the new file id. */
  async uploadPdf(name: string, pdf: Blob, folderId: string, appProperties: Record<string, string>): Promise<string> {
    const start = await this.call(`${DRIVE_UPLOAD}/files?uploadType=resumable&fields=id`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": "application/pdf",
        "X-Upload-Content-Length": String(pdf.size),
      },
      body: JSON.stringify({ name, mimeType: "application/pdf", parents: [folderId], appProperties }),
    });
    // Browsers may not expose Location; the upload id header is exposed and names the same session.
    const uploadId = start.headers.get("X-GUploader-UploadID");
    const session = start.headers.get("Location") ?? (uploadId ? `${DRIVE_UPLOAD}/files?uploadType=resumable&upload_id=${encodeURIComponent(uploadId)}&fields=id` : null);
    if (!session) throw new DriveError(0, "Google Drive didn't start the upload.");
    const res = await this.call(session, { method: "PUT", headers: { "Content-Type": "application/pdf" }, body: await pdf.arrayBuffer() });
    return ((await res.json()) as { id: string }).id;
  }
}

/** `2022 - Uddin - Clonal hematopoiesis of indeterminate….pdf` (todo.md §3.4). */
export function drivePdfName(meta: { title?: string; authors?: string[]; year?: number } | undefined, fallback: string): string {
  if (!meta?.title) return fallback;
  const author = meta.authors?.[0]?.split(/\s+/).pop() ?? "Unknown";
  const title = meta.title.length > 60 ? `${meta.title.slice(0, 59).trimEnd()}…` : meta.title;
  const clean = `${meta.year ?? "n.d."} - ${author} - ${title}`.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
  return `${clean}.pdf`;
}
