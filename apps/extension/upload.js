/** Upload page: local PDFs go through the same queue and handoff as captures from a page. */

const STAGES = {
  queued: "waiting for the StaxSync tab",
  "waiting-site": "opening StaxSync",
  locked: "unlock StaxSync to finish",
  "needs-google": "sign in to Google Drive in StaxSync to finish",
  received: "received",
  saved: "saved, PDF uploading",
  uploading: "saved, PDF uploading",
  ready: "saved, PDF in Google Drive",
  failed: "failed",
};
const list = document.getElementById("list");
const rows = new Map();

function show(capture) {
  let li = rows.get(capture.id);
  if (!li) {
    li = document.createElement("li");
    rows.set(capture.id, li);
    list.append(li);
  }
  li.textContent = `${capture.record.title}: ${STAGES[capture.stage] || capture.stage}${capture.message ? ` (${capture.message})` : ""}`;
}

async function toBase64(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  let s = "";
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}

document.getElementById("send").addEventListener("click", async () => {
  const input = document.getElementById("files");
  const tags = document.getElementById("tags").value.split(",").map((t) => t.trim()).filter(Boolean);
  const files = [];
  for (const f of input.files) {
    if (f.size > 200 * 1024 * 1024) continue;
    files.push({ name: f.name, size: f.size, base64: await toBase64(f) });
  }
  const r = await chrome.runtime.sendMessage({ type: "upload", files, tags });
  for (const c of r.captures || []) show(c);
  if (files.length > (r.captures || []).length) {
    const li = document.createElement("li");
    li.textContent = "Some files were skipped (not a PDF, or larger than 200 MB).";
    list.append(li);
  }
  input.value = "";
});

const port = chrome.runtime.connect({ name: "popup" });
port.onMessage.addListener((msg) => {
  if (msg.type === "state" && rows.has(msg.capture.id)) show(msg.capture);
});
