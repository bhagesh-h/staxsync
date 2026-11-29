import { paperUrl } from "../pdf/pdfjs";
import { DriveClient, drivePdfName } from "./drive";
import { localPaper } from "./local-papers";
import type { PaperPdf, PaperRecord } from "./types";

/** Papers whose PDF is only in the local folder so far. */
export function papersToUpload(papers: PaperRecord[]): PaperRecord[] {
  return papers.filter((p) => !p.pdf?.driveFileId && localPaper(p.file) === "yes");
}

async function isPdf(blob: Blob): Promise<boolean> {
  const head = new Uint8Array(await blob.slice(0, 5).arrayBuffer());
  return String.fromCharCode(...head) === "%PDF-";
}

/**
 * Copies local PDFs to Drive (StaxSync/papers) and reports each file id. Safe to repeat: a PDF
 * uploaded before for the same paper is found and reused instead of uploaded twice.
 */
export async function uploadPdfs(
  papers: PaperRecord[],
  drive: DriveClient,
  onUploaded: (paperId: string, pdf: PaperPdf) => void,
  onProgress: (done: number, total: number) => void,
): Promise<{ uploaded: number; failed: string[] }> {
  const failed: string[] = [];
  let uploaded = 0;
  const folder = await drive.papersFolder();
  for (const [i, paper] of papers.entries()) {
    onProgress(i, papers.length);
    try {
      const res = await fetch(paperUrl(paper.file));
      const blob = res.ok ? await res.blob() : null;
      if (!blob || !(await isPdf(blob))) throw new Error("not a PDF");
      const id =
        (await drive.findPaperPdf(paper.id)) ??
        (await drive.uploadPdf(drivePdfName(paper.meta, paper.file), blob, folder, { paperId: paper.id, ...(paper.meta?.doi ? { doi: paper.meta.doi } : {}) }));
      onUploaded(paper.id, { driveFileId: id, size: blob.size });
      uploaded++;
    } catch (e) {
      if (e instanceof Error && e.name === "DriveError" && (e as Error & { status: number }).status === 401) throw e;
      failed.push(paper.meta?.title ?? paper.file);
    }
  }
  onProgress(papers.length, papers.length);
  return { uploaded, failed };
}
