import { mergeObject, mergeRecords, mergeText, newerRecord } from "./merge";
import type { LibraryDoc, PaperDoc } from "./storage";
import type { Annotation, PaperRecord, Tag } from "./types";

/**
 * How the library looks in the GitHub data repository (todo.md §3.1). Plain, readable files:
 *
 *   tags.json                 all tags
 *   papers/<id>.json          one paper: metadata, tags, status
 *   annotations/<id>.json     that paper's highlights, comments, notes and ink
 *   notes/<id>.md             that paper's note
 *
 * Files from the repository are untrusted input: paths and shapes are checked before use.
 */

export type RepoFiles = Record<string, string>;

const ID = "[A-Za-z0-9_-]{1,120}";
const PATH = new RegExp(`^(?:tags\\.json|papers/${ID}\\.json|annotations/${ID}\\.json|notes/${ID}\\.md)$`);
/** Larger files are left alone (not read, not written). */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
const FILE_VERSION = 1;

export function isSyncedPath(path: string): boolean {
  return PATH.test(path);
}

function stringify(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function parseJson(text: string | undefined): Record<string, unknown> | undefined {
  if (text === undefined) return undefined;
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** A file written by a newer StaxSync: read-only for this version (todo.md §17.4). */
export function isNewerFile(text: string | undefined): boolean {
  const v = parseJson(text)?.version;
  return typeof v === "number" && v > FILE_VERSION;
}

const isString = (v: unknown): v is string => typeof v === "string";

function isPaper(v: unknown, id: string): v is PaperRecord {
  const p = v as PaperRecord;
  return (
    p?.id === id &&
    isString(p.file) &&
    typeof p.size === "number" &&
    Array.isArray(p.tags) &&
    p.tags.every(isString) &&
    (p.status === "unread" || p.status === "reading" || p.status === "read") &&
    isString(p.addedAt)
  );
}

function isAnnotation(v: unknown): v is Annotation {
  const a = v as Annotation;
  return isString(a?.id) && isString(a.kind) && Number.isInteger(a.page) && a.page >= 0 && isString(a.comment) && Array.isArray(a.replies) && isString(a.updatedAt);
}

function isTag(v: unknown): v is Tag {
  const t = v as Tag;
  return isString(t?.id) && isString(t.name);
}

function paperFile(p: PaperRecord): string {
  return stringify({ version: FILE_VERSION, ...p });
}

function annotationsFile(paperId: string, annotations: Annotation[]): string {
  return stringify({ version: FILE_VERSION, paperId, annotations });
}

function tagsFile(tags: Tag[]): string {
  return stringify({ version: FILE_VERSION, tags });
}

/** The repository files for the current local state. Empty annotation lists and notes have no file. */
export function toRepoFiles(library: LibraryDoc, paper: (id: string) => PaperDoc): RepoFiles {
  const files: RepoFiles = { "tags.json": tagsFile(library.tags) };
  for (const p of Object.values(library.papers)) {
    if (!isSyncedPath(`papers/${p.id}.json`)) continue;
    files[`papers/${p.id}.json`] = paperFile(p);
    const doc = paper(p.id);
    if (doc.annotations.length > 0) files[`annotations/${p.id}.json`] = annotationsFile(p.id, doc.annotations);
    if (doc.note.trim() !== "") files[`notes/${p.id}.md`] = doc.note;
  }
  return files;
}

export interface LocalState {
  library: LibraryDoc;
  papers: Record<string, { annotations: Annotation[]; note: string }>;
}

/** Reads repository files back into local state. Invalid or newer files are skipped. */
export function fromRepoFiles(files: RepoFiles): LocalState {
  const library: LibraryDoc = { version: 1, papers: {}, tags: [] };
  const papers: LocalState["papers"] = {};
  const tags = parseJson(files["tags.json"]);
  if (tags?.version === FILE_VERSION && Array.isArray(tags.tags)) library.tags = tags.tags.filter(isTag).map((t) => ({ id: t.id, name: t.name }));
  for (const [path, text] of Object.entries(files)) {
    const m = /^(papers|annotations|notes)\/(.+)\.(json|md)$/.exec(path);
    if (!m || !isSyncedPath(path)) continue;
    const [, kind, id] = m as unknown as [string, string, string];
    const entry = (papers[id] ??= { annotations: [], note: "" });
    if (kind === "notes") {
      entry.note = text;
      continue;
    }
    const data = parseJson(text);
    if (data?.version !== FILE_VERSION) continue;
    if (kind === "papers") {
      const { version: _v, ...record } = data;
      if (isPaper(record, id)) library.papers[id] = record;
    } else if (Array.isArray(data.annotations)) {
      entry.annotations = data.annotations.filter(isAnnotation);
    }
  }
  return { library, papers };
}

/**
 * Three-way merge of one file. `undefined` = the file doesn't exist on that side.
 * Returns the merged content, or `undefined` for "no file".
 */
export function mergeFile(path: string, base: string | undefined, local: string | undefined, remote: string | undefined): string | undefined {
  if (local === remote || local === base) return remote;
  if (remote === base) return local;
  if (isNewerFile(remote) || isNewerFile(base)) return remote;

  if (path.startsWith("notes/")) {
    const text = mergeText(base, local ?? "", remote ?? "");
    return text.trim() === "" ? undefined : text;
  }

  const b = parseJson(base);
  const l = parseJson(local);
  const r = parseJson(remote);
  if (!r) return local;
  if (!l) return remote;

  if (path === "tags.json") {
    const list = (d: Record<string, unknown> | undefined) => (Array.isArray(d?.tags) ? d.tags.filter(isTag) : []);
    return tagsFile(mergeRecords(b ? list(b) : undefined, list(l), list(r)));
  }

  if (path.startsWith("annotations/")) {
    const list = (d: Record<string, unknown> | undefined) => (Array.isArray(d?.annotations) ? d.annotations.filter(isAnnotation) : []);
    const merged = mergeRecords(b ? list(b) : undefined, list(l), list(r), newerRecord);
    return merged.length > 0 ? annotationsFile(String(r.paperId ?? l.paperId), merged) : undefined;
  }

  // papers/<id>.json: field by field; tags merge as a set.
  return stringify(mergeObject(b, l, r, ["tags"]));
}
