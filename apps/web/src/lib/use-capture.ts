import { useEffect, useRef, useState } from "react";
import { readPdfMeta } from "../pdf/metadata";
import { applyCapture, CAPTURE_PROTOCOL, captureMeta, EXTENSION_ID, findCapturedPaper, isPdfBytes, MAX_PDF_BYTES, parseRecord, sha256Hex, type CaptureRecord } from "./capture";
import { DriveClient, drivePdfName } from "./drive";
import { googleToken } from "./google";
import { newId } from "./ids";
import type { LibraryDoc } from "./storage";
import { fromBase64 } from "./vault";

interface Port {
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: { addListener(fn: (message: unknown) => void): void };
  onDisconnect: { addListener(fn: () => void): void };
}

interface Runtime {
  connect(extensionId: string): Port;
}

/** `chrome.runtime` is only there in Chrome when an extension lets this site connect to it. */
function extensionRuntime(): Runtime | null {
  const runtime = (globalThis as { chrome?: { runtime?: Partial<Runtime> } }).chrome?.runtime;
  return typeof runtime?.connect === "function" ? (runtime as Runtime) : null;
}

interface Incoming {
  record: CaptureRecord;
  pdf: { size: number; sha256: string } | null;
  chunks: string[];
  length: number;
}

export interface CaptureHost {
  unlocked: boolean;
  driveReady: boolean;
  getLibrary: () => LibraryDoc;
  setLibrary: (update: (doc: LibraryDoc) => LibraryDoc) => void;
  syncNow: () => void;
  announce: (message: string) => void;
}

/**
 * Receives captures from the extension while this tab is open: saves the paper at once (and
 * commits it), uploads the PDF to Drive, and tells the extension each step. If the library is
 * locked or Drive isn't signed in, the extension keeps the capture queued and sends it again on
 * the next hello.
 */
export function useCapture(host: CaptureHost): "none" | "connected" {
  const [state, setState] = useState<"none" | "connected">("none");
  const hostRef = useRef(host);
  hostRef.current = host;
  const helloRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    const runtime = extensionRuntime();
    if (!runtime) return;
    let port: Port | null = null;
    let stopped = false;
    let retry: number | undefined;
    let delay = 2_000;
    const incoming = new Map<string, Incoming>();
    const busy = new Set<string>();

    const progress = (captureId: string, stage: string, extra: { paperId?: string; message?: string } = {}) =>
      port?.postMessage({ type: "progress", captureId, stage, ...extra });

    const hello = () => port?.postMessage({ type: "hello", protocol: CAPTURE_PROTOCOL, unlocked: hostRef.current.unlocked, drive: hostRef.current.driveReady });
    helloRef.current = hello;

    async function save(captureId: string, item: Incoming, bytes: Uint8Array<ArrayBuffer> | null) {
      const h = hostRef.current;
      progress(captureId, "received");
      if (!h.unlocked) return progress(captureId, "locked");
      const token = googleToken();
      if (bytes && !token) return progress(captureId, "needs-google");
      if (busy.has(captureId)) return;
      busy.add(captureId);
      try {
        let sha: string | undefined;
        if (bytes) {
          sha = await sha256Hex(bytes);
          if (!isPdfBytes(bytes) || (item.pdf && sha !== item.pdf.sha256)) throw new Error("The PDF arrived damaged. Try again.");
        }
        const fromPdf = bytes ? await readPdfMeta({ data: bytes }, item.record.title || "Untitled").catch(() => null) : null;
        const meta = captureMeta(item.record, fromPdf);
        const existing = findCapturedPaper(h.getLibrary(), meta.doi, sha);
        const paperId = existing?.id ?? newId("p");
        const file = existing?.file ?? drivePdfName(meta, `${meta.title}.pdf`);
        h.setLibrary((doc) => applyCapture(doc, paperId, meta, item.record.tags, file, bytes?.length ?? 0, new Date().toISOString()));
        const note = existing ? "Already in your library; added what was new." : undefined;
        progress(captureId, "saved", { paperId, message: note });
        h.syncNow();
        h.announce(`Added from the extension: ${meta.title}`);

        if (!bytes) return progress(captureId, "saved-no-pdf", { paperId, message: note });
        const current = h.getLibrary().papers[paperId];
        if (current?.pdf?.driveFileId) return progress(captureId, "ready", { paperId, message: "This paper already had a PDF; kept it." });
        progress(captureId, "uploading", { paperId });
        const drive = new DriveClient(token!);
        const blob = new Blob([bytes], { type: "application/pdf" });
        const driveFileId =
          (await drive.findPaperPdf(paperId)) ?? (await drive.uploadPdf(file, blob, await drive.papersFolder(), { paperId, ...(meta.doi ? { doi: meta.doi } : {}) }));
        h.setLibrary((doc) => {
          const p = doc.papers[paperId];
          return p ? { ...doc, papers: { ...doc.papers, [paperId]: { ...p, size: bytes.length, pdf: { driveFileId, size: bytes.length, sha256: sha } } } } : doc;
        });
        h.syncNow();
        progress(captureId, "ready", { paperId, message: note });
      } catch (e) {
        progress(captureId, "failed", { message: e instanceof Error ? e.message : "Saving failed." });
      } finally {
        busy.delete(captureId);
      }
    }

    function onMessage(raw: unknown) {
      if (typeof raw !== "object" || raw === null) return;
      const msg = raw as Record<string, unknown>;
      const id = typeof msg.captureId === "string" ? msg.captureId.slice(0, 100) : "";
      switch (msg.type) {
        case "hello":
          if (msg.protocol !== CAPTURE_PROTOCOL) hostRef.current.announce("The StaxSync extension and this website don't match. Update the extension or reload this page.");
          setState("connected");
          delay = 2_000;
          return;
        case "capture": {
          const record = parseRecord(msg.record);
          if (!id || !record) return;
          const pdfMeta = msg.pdf as { size?: unknown; sha256?: unknown } | null;
          const pdf =
            pdfMeta && typeof pdfMeta.size === "number" && pdfMeta.size > 0 && pdfMeta.size <= MAX_PDF_BYTES && typeof pdfMeta.sha256 === "string"
              ? { size: pdfMeta.size, sha256: pdfMeta.sha256 }
              : null;
          const item = { record, pdf, chunks: [], length: 0 };
          incoming.set(id, item);
          if (!pdf) {
            incoming.delete(id);
            void save(id, item, null);
          }
          return;
        }
        case "pdf-chunk": {
          const item = incoming.get(id);
          if (!item?.pdf || typeof msg.data !== "string") return;
          item.length += msg.data.length;
          if ((item.length * 3) / 4 > item.pdf.size + 4) {
            incoming.delete(id);
            progress(id, "failed", { message: "The PDF was larger than announced." });
            return;
          }
          item.chunks.push(msg.data);
          return;
        }
        case "pdf-end": {
          const item = incoming.get(id);
          if (!item?.pdf) return;
          incoming.delete(id);
          let bytes: Uint8Array<ArrayBuffer>;
          try {
            bytes = fromBase64(item.chunks.join(""));
          } catch {
            progress(id, "failed", { message: "The PDF arrived damaged. Try again." });
            return;
          }
          void save(id, item, bytes);
          return;
        }
      }
    }

    function open() {
      if (stopped) return;
      try {
        port = runtime!.connect(EXTENSION_ID);
      } catch {
        port = null;
        retry = window.setTimeout(open, (delay = Math.min(delay * 2, 60_000)));
        return;
      }
      const p = port;
      p.onMessage.addListener(onMessage);
      p.onDisconnect.addListener(() => {
        if (port === p) port = null;
        setState("none");
        // The extension's worker sleeps after a while; reconnecting wakes it.
        if (!stopped) retry = window.setTimeout(open, (delay = Math.min(delay * 2, 60_000)));
      });
      hello();
    }

    open();
    return () => {
      stopped = true;
      window.clearTimeout(retry);
      port?.disconnect();
    };
  }, []);

  // Tell the extension when the library unlocks or Drive signs in, so queued captures come again.
  useEffect(() => {
    helloRef.current();
  }, [host.unlocked, host.driveReady]);

  return state;
}
