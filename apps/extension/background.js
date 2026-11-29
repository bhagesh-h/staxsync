import { detectPaper, fetchPdfInPage } from "./detect.js";
import { queue } from "./queue.js";

/**
 * StaxSync Capture: finds the paper on a page, downloads its PDF, and hands both to the open
 * StaxSync website tab, which saves them to GitHub and Google Drive. This extension holds no
 * tokens and never talks to GitHub or Drive itself.
 *
 * Website ⇄ extension messages (protocol 1), over a port the website opens:
 *   site → ext  hello { protocol, unlocked, drive }
 *   ext → site  hello { protocol, version, queued }
 *   ext → site  capture { captureId, record, pdf: { size, sha256 } | null }
 *               pdf-chunk { captureId, seq, data }   (base64, 1 MB of PDF each)
 *               pdf-end { captureId }
 *   site → ext  progress { captureId, stage, paperId?, message? }
 */

const PROTOCOL = 1;
const DEFAULT_SITE = "https://bhagesh-h.github.io/staxsync/";
const CHUNK_BYTES = 1024 * 1024;
const MAX_PDF_BYTES = 200 * 1024 * 1024;
/** Website stages after which the capture can leave the queue. */
const DONE = new Set(["ready", "saved-no-pdf"]);

let sitePort = null;
const popups = new Set();

async function siteUrl() {
  const { siteUrl } = await chrome.storage.sync.get("siteUrl");
  return typeof siteUrl === "string" && /^https?:\/\//.test(siteUrl) ? siteUrl : DEFAULT_SITE;
}

function isLocal(origin) {
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

async function allowedOrigin(origin) {
  if (!origin) return false;
  return origin === new URL(await siteUrl()).origin || isLocal(origin);
}

// ---- progress to open popups --------------------------------------------------------------

async function setState(id, patch) {
  const c = await queue.get(id);
  if (!c) return;
  const next = { ...c, ...patch, updatedAt: Date.now() };
  await queue.put(next);
  for (const p of popups) p.postMessage({ type: "state", capture: publicView(next) });
}

/** What the popup may see (no PDF bytes). */
function publicView(c) {
  const { pdfBase64: _bytes, ...rest } = c;
  return rest;
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "popup") return;
  popups.add(port);
  port.onDisconnect.addListener(() => popups.delete(port));
});

// ---- the website tab ------------------------------------------------------------------------

chrome.runtime.onConnectExternal.addListener((port) => {
  // Listen at once: the website's first message arrives right after it connects.
  const allowed = allowedOrigin(port.sender && port.sender.origin).then((ok) => {
    if (!ok) port.disconnect();
    else sitePort = port;
    return ok;
  });
  port.onDisconnect.addListener(() => {
    if (sitePort === port) sitePort = null;
  });
  port.onMessage.addListener(async (msg) => {
    if (await allowed) await onSiteMessage(port, msg);
  });
});

async function onSiteMessage(port, msg) {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "hello") {
    const all = await queue.all();
    port.postMessage({ type: "hello", protocol: PROTOCOL, version: chrome.runtime.getManifest().version, queued: all.length });
    if (msg.protocol !== PROTOCOL) return;
    for (const c of all) if (c.stage !== "fetching") await send(port, c);
  } else if (msg.type === "progress" && typeof msg.captureId === "string") {
    const stage = String(msg.stage || "");
    await setState(msg.captureId, { stage, paperId: msg.paperId, message: msg.message ? String(msg.message).slice(0, 300) : "" });
    if (DONE.has(stage)) {
      const c = await queue.get(msg.captureId);
      // Keep a small record (no bytes) so the popup can still show "done".
      if (c) await queue.put({ ...publicView(c), pdfBase64: undefined, stage, done: true });
    }
  }
}

async function send(port, c) {
  if (c.done) return;
  const pdf = c.pdfBase64 ? { size: c.pdfSize, sha256: c.pdfSha256 } : null;
  port.postMessage({ type: "capture", captureId: c.id, record: c.record, pdf });
  if (c.pdfBase64) {
    // 1 MB of PDF = 4/3 MB of base64; cut on a multiple of 4 characters.
    const step = Math.ceil(CHUNK_BYTES / 3) * 4;
    for (let seq = 0, i = 0; i < c.pdfBase64.length; seq++, i += step) {
      port.postMessage({ type: "pdf-chunk", captureId: c.id, seq, data: c.pdfBase64.slice(i, i + step) });
    }
    port.postMessage({ type: "pdf-end", captureId: c.id });
  }
}

/** Sends the capture now if the website is connected; otherwise opens the website in the background. */
async function deliver(id) {
  const c = await queue.get(id);
  if (!c) return;
  if (sitePort) {
    await send(sitePort, c);
    return;
  }
  await setState(id, { stage: "waiting-site" });
  const url = await siteUrl();
  const tabs = await chrome.tabs.query({});
  if (!tabs.some((t) => t.url && t.url.startsWith(url))) await chrome.tabs.create({ url, active: false });
  // The website connects when it loads and asks for everything queued.
}

// ---- capture --------------------------------------------------------------------------------

async function sha256Hex(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

function fromBase64(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const PDF_PROBLEMS = {
  "login page": "No access to the PDF yet: the publisher sent a login page. Click 'Access through your institution' on the page, choose your university (Uni Bonn: Uni-ID), log in, then Retry. Or connect the university VPN.",
  "http 401": "No access to the PDF (the publisher refused). Log in through your institution or connect the VPN, then Retry.",
  "http 403": "No access to the PDF (the publisher refused). Log in through your institution or connect the VPN, then Retry.",
  "not a pdf": "The PDF link didn't return a PDF.",
  "http 404": "The page's PDF links don't work (the publisher answered 404). Open the PDF yourself and save it from that tab, or use Upload PDF….",
  "too large": "The PDF is larger than 200 MB.",
  timeout: "The PDF download took too long.",
  insecure: "The PDF link isn't HTTPS.",
  network: "Couldn't download the PDF (network or the publisher blocked it).",
};

async function tryFetchPdf(tabId, url) {
  const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, func: fetchPdfInPage, args: [url, MAX_PDF_BYTES] });
  if (result && result.ok) return result;
  // A PDF on another site can't be read from the page (CORS); the extension itself may fetch it.
  if (result && result.reason === "network") {
    try {
      const res = await fetch(url, { credentials: "include" });
      const buf = new Uint8Array(await res.arrayBuffer());
      if (res.ok && buf.length <= MAX_PDF_BYTES && String.fromCharCode(...buf.subarray(0, 5)) === "%PDF-") {
        let s = "";
        for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        return { ok: true, base64: btoa(s), size: buf.length };
      }
    } catch {
      // Fall through to the page's reason.
    }
  }
  return result || { ok: false, reason: "network" };
}

async function addCapture(record, pdfBase64, pdfSize, extra = {}) {
  const id = crypto.randomUUID();
  const capture = { id, record, stage: "queued", createdAt: Date.now(), updatedAt: Date.now(), ...extra };
  if (pdfBase64) {
    capture.pdfBase64 = pdfBase64;
    capture.pdfSize = pdfSize;
    capture.pdfSha256 = await sha256Hex(fromBase64(pdfBase64));
  }
  await queue.put(capture);
  return capture;
}

async function capturePage(tabId, info, tags, withPdf) {
  const record = {
    title: info.title,
    authors: info.authors,
    year: info.year,
    journal: info.journal,
    doi: info.doi,
    url: info.url,
    tags,
    via: info.isPdf ? "extension-pdf-tab" : "extension-page",
  };
  const urls = (Array.isArray(info.pdfUrls) && info.pdfUrls.length ? info.pdfUrls : [info.pdfUrl]).filter((u) => typeof u === "string" && u).slice(0, 5);
  if (withPdf && urls.length) {
    // Try each likely PDF link until one is a real PDF; explain the most useful failure.
    let pdf = null;
    const reasons = [];
    for (const url of urls) {
      pdf = await tryFetchPdf(tabId, url);
      if (pdf.ok) break;
      reasons.push(pdf.reason);
    }
    if (!pdf || !pdf.ok) {
      const reason = ["login page", "http 401", "http 403"].find((r) => reasons.includes(r)) || reasons[reasons.length - 1] || "network";
      return { ok: false, problem: PDF_PROBLEMS[reason] || `Couldn't download the PDF (${reason}).` };
    }
    const c = await addCapture(record, pdf.base64, pdf.size);
    void deliver(c.id);
    return { ok: true, capture: publicView(c) };
  }
  const c = await addCapture(record, null, 0, { noPdf: true });
  void deliver(c.id);
  return { ok: true, capture: publicView(c) };
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  // Only this extension's own pages talk here.
  if (sender.id !== chrome.runtime.id) return false;
  (async () => {
    switch (msg && msg.type) {
      case "detect": {
        const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: msg.tabId }, func: detectPaper });
        return { ok: true, info: result };
      }
      case "save":
        return capturePage(msg.tabId, msg.info, Array.isArray(msg.tags) ? msg.tags.map(String).slice(0, 50) : [], msg.withPdf !== false);
      case "upload": {
        const out = [];
        for (const f of msg.files || []) {
          if (typeof f.base64 !== "string" || !f.base64.startsWith("JVBERi0")) continue; // "%PDF-"
          const c = await addCapture({ title: String(f.name || "").replace(/\.pdf$/i, ""), authors: [], tags: msg.tags || [], via: "extension-upload" }, f.base64, f.size);
          out.push(publicView(c));
          void deliver(c.id);
        }
        return { ok: true, captures: out };
      }
      case "captures":
        return { ok: true, captures: (await queue.all()).map(publicView), connected: sitePort !== null };
      case "retry":
        await deliver(String(msg.id));
        return { ok: true };
      case "forget":
        await queue.remove(String(msg.id));
        return { ok: true };
      case "settings":
        if (typeof msg.siteUrl === "string" && /^https?:\/\//.test(msg.siteUrl)) await chrome.storage.sync.set({ siteUrl: msg.siteUrl });
        return { ok: true, siteUrl: await siteUrl() };
      default:
        return { ok: false };
    }
  })().then(reply, (e) => reply({ ok: false, problem: String(e && e.message ? e.message : e) }));
  return true;
});
