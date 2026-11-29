import { ensureTag } from "./library";
import type { LibraryDoc } from "./storage";
import type { PaperMeta, PaperRecord } from "./types";

/**
 * Captures from the StaxSync Chrome extension (apps/extension). The extension finds the paper and
 * its PDF; this website checks them and saves them. Everything that arrives here is untrusted:
 * fields are type-checked and length-limited, and PDFs are checked by size, sha256 and "%PDF-".
 */

/** Fixed by the `key` in apps/extension/manifest.json. */
export const EXTENSION_ID = "leggekjafbmnanpklohebgjelcbfbefk";
export const CAPTURE_PROTOCOL = 1;
export const MAX_PDF_BYTES = 200 * 1024 * 1024;

export interface CaptureRecord {
  title: string;
  authors: string[];
  year?: number;
  journal?: string;
  doi?: string;
  url?: string;
  tags: string[];
  via: string;
}

const text = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

export function parseRecord(raw: unknown): CaptureRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const list = (v: unknown, n: number, max: number) => (Array.isArray(v) ? v.map((x) => text(x, max)).filter(Boolean).slice(0, n) : []);
  const doi = text(r.doi, 200);
  const year = typeof r.year === "number" && Number.isInteger(r.year) && r.year > 1400 && r.year < 2200 ? r.year : undefined;
  const url = text(r.url, 2000);
  return {
    title: text(r.title, 500),
    authors: list(r.authors, 200, 200),
    year,
    journal: text(r.journal, 300) || undefined,
    doi: /^10\.\d{4,9}\/\S+$/.test(doi) ? doi : undefined,
    url: /^https?:\/\//.test(url) ? url : undefined,
    tags: list(r.tags, 50, 60),
    via: text(r.via, 40) || "extension",
  };
}

/** Registry/page data first, then what the PDF itself says. */
export function captureMeta(record: CaptureRecord, fromPdf: PaperMeta | null): PaperMeta {
  return {
    title: record.title || fromPdf?.title || "Untitled",
    authors: record.authors.length > 0 ? record.authors : (fromPdf?.authors ?? []),
    moreAuthors: record.authors.length > 0 ? false : (fromPdf?.moreAuthors ?? false),
    year: record.year ?? fromPdf?.year,
    journal: record.journal ?? fromPdf?.journal,
    doi: record.doi ?? fromPdf?.doi,
    pages: fromPdf?.pages ?? 0,
  };
}

/** The paper this capture belongs to, if it's already in the library (same DOI or same PDF). */
export function findCapturedPaper(doc: LibraryDoc, doi: string | undefined, sha256: string | undefined): PaperRecord | undefined {
  const d = doi?.toLowerCase();
  return Object.values(doc.papers).find((p) => (d && p.meta?.doi?.toLowerCase() === d) || (sha256 && p.pdf?.sha256 === sha256));
}

/** Adds or updates the paper for a capture, with its tags. Existing metadata and tags are kept. */
export function applyCapture(doc: LibraryDoc, paperId: string, meta: PaperMeta, tags: string[], file: string, size: number, now: string): LibraryDoc {
  let next = doc;
  const tagIds: string[] = [];
  for (const name of tags) {
    const r = ensureTag(next, name);
    next = r.doc;
    if (r.tagId && !tagIds.includes(r.tagId)) tagIds.push(r.tagId);
  }
  const existing = next.papers[paperId];
  const paper: PaperRecord = existing
    ? { ...existing, meta: existing.meta ?? meta, tags: [...existing.tags, ...tagIds.filter((t) => !existing.tags.includes(t))] }
    : { id: paperId, file, size, tags: tagIds, status: "unread", addedAt: now, meta };
  return { ...next, papers: { ...next.papers, [paperId]: paper } };
}

export async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function isPdfBytes(bytes: Uint8Array): boolean {
  return bytes.length > 5 && String.fromCharCode(...bytes.subarray(0, 5)) === "%PDF-";
}
