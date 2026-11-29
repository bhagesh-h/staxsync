import { describe, expect, it } from "vitest";
import { applyCapture, captureMeta, findCapturedPaper, isPdfBytes, parseRecord } from "./capture";
import type { LibraryDoc } from "./storage";

const empty: LibraryDoc = { version: 1, papers: {}, tags: [] };

describe("captures from the extension", () => {
  it("keep only well-formed, bounded fields", () => {
    const r = parseRecord({ title: "  A   title ", authors: ["X", 5, "", "Y"], year: 2024.5, doi: "not a doi", url: "javascript:alert(1)", tags: ["a", "b"], extra: true })!;
    expect(r).toEqual({ title: "A title", authors: ["X", "Y"], year: undefined, journal: undefined, doi: undefined, url: undefined, tags: ["a", "b"], via: "extension" });
    expect(parseRecord("nope")).toBeNull();
    expect(parseRecord({ title: "x".repeat(10_000), authors: [], tags: [] })!.title).toHaveLength(500);
  });

  it("prefer the page's metadata, then the PDF's", () => {
    const pdfMeta = { title: "From PDF", authors: ["Pdf Author"], moreAuthors: true, year: 2020, journal: "PDF J", doi: "10.1/pdf", pages: 9 };
    const m = captureMeta(parseRecord({ title: "From page", authors: [], doi: "10.1234/page", tags: [] })!, pdfMeta);
    expect(m).toEqual({ title: "From page", authors: ["Pdf Author"], moreAuthors: true, year: 2020, journal: "PDF J", doi: "10.1234/page", pages: 9 });
  });

  it("find an existing paper by DOI (any case) or by PDF hash, and merge tags without duplicates", () => {
    const meta = { title: "T", authors: [], moreAuthors: false, doi: "10.1/ABC", pages: 1 };
    let doc = applyCapture(empty, "p1", meta, ["ml", "ML", "new"], "t.pdf", 10, "2026-01-01T00:00:00Z");
    expect(Object.keys(doc.papers)).toEqual(["p1"]);
    expect(doc.tags.map((t) => t.name)).toEqual(["ml", "new"]);
    expect(doc.papers.p1!.tags).toHaveLength(2);
    expect(findCapturedPaper(doc, "10.1/abc", undefined)?.id).toBe("p1");
    doc = applyCapture(doc, "p1", { ...meta, title: "Other" }, ["ml", "extra"], "x.pdf", 1, "2026-02-01T00:00:00Z");
    expect(doc.papers.p1!.meta!.title).toBe("T");
    expect(doc.papers.p1!.tags).toHaveLength(3);
    doc = { ...doc, papers: { ...doc.papers, p1: { ...doc.papers.p1!, pdf: { driveFileId: "d", size: 1, sha256: "abc" } } } };
    expect(findCapturedPaper(doc, undefined, "abc")?.id).toBe("p1");
    expect(findCapturedPaper(doc, "10.9/other", "zzz")).toBeUndefined();
  });

  it("recognise PDF bytes", () => {
    expect(isPdfBytes(new TextEncoder().encode("%PDF-1.7 ..."))).toBe(true);
    expect(isPdfBytes(new TextEncoder().encode("<html>login</html>"))).toBe(false);
  });
});
