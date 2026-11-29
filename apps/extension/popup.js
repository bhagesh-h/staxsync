/** The toolbar popup: shows what was found on the page, saves it, and reports progress honestly. */

const app = document.getElementById("app");
const ask = (msg) => chrome.runtime.sendMessage(msg);

const STAGES = {
  queued: "Waiting for the StaxSync tab…",
  "waiting-site": "Opening StaxSync in a background tab…",
  locked: "Unlock StaxSync in its tab to finish saving.",
  "needs-google": "Sign in to Google Drive in the StaxSync tab to finish saving the PDF.",
  received: "Received by StaxSync…",
  saved: "Saved to library. PDF uploading to Google Drive…",
  uploading: "Saved to library. PDF uploading to Google Drive…",
  ready: "Saved to library. PDF in Google Drive.",
  "saved-no-pdf": "Saved to library (without a PDF).",
  failed: "StaxSync couldn't save this.",
};

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "onclick") e.addEventListener("click", v);
    else if (v !== undefined && v !== null) e.setAttribute(k, v);
  }
  for (const c of children) if (c !== null && c !== undefined) e.append(c);
  return e;
}

async function activeTabId() {
  const fromQuery = Number(new URLSearchParams(location.search).get("tab"));
  if (fromQuery) return fromQuery;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab && tab.id;
}

let current = null; // capture id shown in the progress view

function showProgress(capture) {
  current = capture.id;
  const text = STAGES[capture.stage] || "Working…";
  const done = capture.stage === "ready" || capture.stage === "saved-no-pdf";
  app.replaceChildren(
    el("h1", {}, capture.record.title || "Untitled"),
    el("p", { role: "status", "data-testid": "capture-status" }, text),
    capture.message ? el("p", { class: capture.stage === "failed" ? "problem" : "meta" }, capture.message) : null,
    done
      ? null
      : el("div", { class: "row" }, el("button", { type: "button", onclick: () => void ask({ type: "retry", id: capture.id }) }, "Retry")),
  );
}

function showProblem(info, tabId, tags, problem) {
  app.replaceChildren(
    el("h1", {}, info.title || "Untitled"),
    el("p", { class: "problem", role: "alert" }, problem),
    el(
      "div",
      { class: "row" },
      el("button", { type: "button", onclick: () => void save(info, tabId, tags, true) }, "Retry"),
      el("button", { type: "button", onclick: () => void save(info, tabId, tags, false) }, "Save without PDF"),
      el("button", { type: "button", onclick: openUpload }, "Upload PDF…"),
    ),
  );
}

async function save(info, tabId, tags, withPdf) {
  app.replaceChildren(el("p", { class: "meta", role: "status" }, withPdf && info.pdfUrl ? "Downloading the PDF…" : "Saving…"));
  const r = await ask({ type: "save", tabId, info, tags, withPdf });
  if (r && r.ok) showProgress(r.capture);
  else showProblem(info, tabId, tags, (r && r.problem) || "Something went wrong.");
}

function showFound(info, tabId) {
  const authors = info.authors.length > 3 ? `${info.authors.slice(0, 3).join(", ")} et al.` : info.authors.join(", ");
  const where = [info.journal, info.year].filter(Boolean).join(", ");
  const tagInput = el("input", { id: "tags", type: "text", placeholder: "e.g. methods, to read", autocomplete: "off" });
  const tags = () => tagInput.value.split(",").map((t) => t.trim()).filter(Boolean);
  app.replaceChildren(
    el("h1", { "data-testid": "found-title" }, info.title || "Untitled"),
    authors ? el("p", {}, authors) : null,
    where ? el("p", { class: "meta" }, where) : null,
    el("p", { class: "mono", "data-testid": "found-doi" }, info.doi ? `doi:${info.doi}` : "No DOI found"),
    el("p", { class: "meta", "data-testid": "found-pdf" }, info.pdfUrl ? "PDF found" : "No PDF link on this page"),
    el("label", { for: "tags" }, "Tags (comma-separated)"),
    tagInput,
    el(
      "div",
      { class: "row" },
      el("button", { type: "button", onclick: () => void save(info, tabId, tags(), true) }, "Save"),
      info.pdfUrl ? el("button", { type: "button", onclick: () => void save(info, tabId, tags(), false) }, "Save without PDF") : null,
    ),
  );
  tagInput.focus();
}

function openUpload() {
  void chrome.tabs.create({ url: chrome.runtime.getURL("upload.html") });
}

async function start() {
  const settings = await ask({ type: "settings" });
  document.getElementById("site").textContent = settings.siteUrl;
  const tabId = await activeTabId();
  try {
    const r = await ask({ type: "detect", tabId });
    if (!r || !r.ok) throw new Error(r && r.problem);
    showFound(r.info, tabId);
  } catch {
    app.replaceChildren(el("p", {}, "This page can't be read (browser pages and the Chrome Web Store are off limits). Use Upload PDF… instead."));
  }
}

// Live progress from the background worker.
const port = chrome.runtime.connect({ name: "popup" });
port.onMessage.addListener((msg) => {
  if (msg.type === "state" && msg.capture.id === current) showProgress(msg.capture);
});

document.getElementById("upload").addEventListener("click", openUpload);
document.getElementById("change-site").addEventListener("click", () => {
  const form = document.getElementById("site-form");
  form.hidden = false;
  document.getElementById("site-url").value = document.getElementById("site").textContent;
});
document.getElementById("site-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const r = await ask({ type: "settings", siteUrl: document.getElementById("site-url").value.trim() });
  document.getElementById("site").textContent = r.siteUrl;
  e.target.hidden = true;
});

void start();
