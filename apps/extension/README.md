# StaxSync Capture (Chrome extension)

Saves the paper on the page you're reading to your StaxSync library: title, authors, DOI and the PDF. It hands everything to the open StaxSync website tab, which saves it to GitHub and Google Drive. The extension itself has no tokens and never talks to GitHub or Drive.

Plain JavaScript, no build step. Desktop Chrome (or Edge, Brave) only: phones and tablets don't run extensions.

## Install

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and pick this `apps/extension` folder.
3. Pin **StaxSync Capture** to the toolbar.

The extension ID is always `leggekjafbmnanpklohebgjelcbfbefk` (fixed by the `key` in `manifest.json`), which is how the website recognises it.

## Use

1. Keep a StaxSync tab open and unlocked, and signed in to Google Drive (Connect panel).
2. On a paper's page, click the extension (or press `Alt+Shift+S`).
3. Check the title and DOI, add tags if you like, click **Save**.

The popup says exactly what happened: *Saved to library. PDF in Google Drive.*, or what it is waiting for.

- **No StaxSync tab open?** The extension opens one in the background and keeps the capture until that tab is unlocked and signed in to Drive. Nothing is lost if you close the browser in between.
- **Publisher sends a login page instead of the PDF?** Click "Access through your institution" on the publisher's page, pick your university (Uni Bonn: log in with your Uni-ID), or connect the university VPN, then **Retry**. The PDF is downloaded inside the page, so your login applies. You can also **Save without PDF**.
- **PDF on your computer?** **Upload PDF…** opens a page where you pick PDF files. StaxSync reads title, authors and DOI from each PDF.
- **Same paper again?** It is matched by DOI (or by the PDF itself) and not added twice.
- **Website address:** the popup footer shows where StaxSync lives (default `https://bhagesh-h.github.io/staxsync/`). Change it there, e.g. to `http://localhost:5173/` while developing.

## What it reads on a page

In order: `citation_*` meta tags (most publishers), Dublin Core / PRISM / bepress tags, JSON-LD, known URL patterns (doi.org, arXiv), then a DOI link or DOI text near the top of the page. PDF links come from `citation_pdf_url`, the arXiv pattern, and the page's "Download PDF" buttons. The extension tries them in that order until one returns a real PDF (some publishers' tags are stale, e.g. Springer), and skips supplementary files. On a PDF tab, the PDF itself is saved.

## Permissions

- **Read and change data on all websites**: needed to read the paper's details and download its PDF with your publisher login. Nothing is read until you click the extension.
- **Tabs, scripting, storage**: find the StaxSync tab, run the reader on the current page, remember the website address.

## Files

```
manifest.json   permissions, fixed key, which sites may connect (externally_connectable)
background.js   capture queue and handoff to the website tab
detect.js       runs in the page: finds metadata, downloads the PDF
queue.js        captures kept in IndexedDB until the website confirms them
popup.*         toolbar popup
upload.*        upload PDFs from your computer
```

The design follows the Zotero Connector's behaviour (save first, then show progress; the desktop side does the saving). No Zotero code is used.

Tests: `./dev.sh e2e --project=extension` loads this folder into Chromium and captures from fixture publisher pages.
