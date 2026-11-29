# StaxSync

A minimal research-paper reader for the web: read, highlight, comment, draw with a stylus, tag and organise PDFs. Ink on paper, set in Ubuntu, with orange navigation and four highlight colours.

> **Status: MVP.** The website reader works on its own with PDFs from a local `test/` folder and keeps annotations,
> notes and tags in the browser. GitHub sync, Google Drive and the Chrome capture extension are being added; this
> README grows with each part. What you need to create for them (token, OAuth client ID, …) is listed in
> [docs/credentials.md](docs/credentials.md).

**Website:** <https://bhagesh-h.github.io/staxsync/> (published from `main` by GitHub Actions once Pages is turned on).

## Try it

Everything runs in Docker; nothing is installed on your machine. From the repository root:

```sh
./dev.sh dev
```

Then open <http://localhost:5173>. Without the helper script, the same in one line:

```sh
docker build -t staxsync-dev . && docker run --rm -it -p 5173:5173 --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD":/work/repo staxsync-dev
```

Put the PDFs you want to read in a `test/` folder at the repository root (it is not committed), or set `PAPERS_DIR` for the dev server.

## What works today

**Library**
- Lists every PDF in `test/` with title, first author, journal, year, page count and DOI (linked to doi.org), read from the PDF itself.
- No sidebar: one filter line under the header with **Status**, your **tags** (click to include, again to exclude, again to clear), **Untagged**, and **Match all / Match any** when several tags are included. Counts follow the current filter.
- Any number of tags per paper; add with Enter or a comma, click a tag on a paper to remove it.
- Tick papers (or **Select all**) to **Cite**, **Export** or **Add tag** to all of them at once.
- Search across titles, authors, tags, your highlights, comments and paper notes. Sort by added, opened, title, first author or year. Reading status: unread, reading, read.

**Reader**
- Continuous pages with no scrollbar: a **page rail** down the left side lists the page numbers on the same paper as the rest of the interface (black numbers in the light theme, white in the dark theme); the current page is orange. Click a number to go there. Zoom with − and +, fit width, two pages side by side, outline, find with match count, and a distraction-free Read mode.
- **Cite** the open paper in APA, MLA, Chicago, Harvard, IEEE, Vancouver or Nature style, or as BibTeX or RIS: copy or download. Citations come from doi.org (full author lists); offline, a basic citation is built from the PDF and the panel says so.
- Tools: **Select · Highlight · Underline · Area · Note · Pen · Eraser**, with undo and redo.
- Highlights come in **red, green, blue and yellow**. Click **Highlight ▾** (in the tool strip or the selection menu) to choose a colour, or press `1`–`4` (with text selected, the key highlights it in that colour).
- Select text to get **Highlight ▾ · Underline · Comment · Copy**. Click any annotation to comment, reply, change its colour, switch highlight/underline or delete it.
- Notes appear on the page as chat bubbles; a bubble with dots has a comment.
- **Stylus** (Apple Pencil, S Pen, Surface Pen, Wacom): a pen drag with Highlight or Underline snaps to whole words, the Pen draws pressure-sensitive ink, and fingers keep scrolling. Turn on "Fingers draw" in the ⋯ menu to draw without a stylus.
- Annotations panel (filter, search, jump to any annotation), a Markdown note per paper, and **Export Markdown**.
- Remembers where you stopped reading in each paper.
- Light and dark paper themes with a subtle grain, the Ubuntu font at one size throughout (only the StaxSync wordmark is larger), orange buttons, plain-word labels, no heavy black boxes, no animations. Works on phones, tablets and desktops.
- The DOI shows next to the title in the reader (on wide screens) and links to doi.org.

**Connect (GitHub)**
- **Connect** in the library header: enter your data repository (private recommended; a public one works after a warning), a GitHub token and a passphrase ([what to create](docs/credentials.md)). The website checks the repository, then keeps the token encrypted with your passphrase (Argon2id + AES-GCM). The passphrase is never stored.
- **Lock** forgets the token on this device; **Unlock** asks for the passphrase again. **Remember this device** skips the passphrase until you lock.
- **Copy unlock link** or **Download vault.json** to unlock on another device with the same passphrase.

**Sync (GitHub)**
- Once connected, tags, reading status, highlights, comments, ink and paper notes are saved to your data repository as plain files: `tags.json`, `papers/<id>.json`, `annotations/<id>.json`, `notes/<id>.md`.
- Saves 4 seconds after your last change (at most one commit every 10 seconds), and when you switch away from the tab.
- Checks for changes from other devices every 3 seconds while the tab is in front (every 15 seconds when visible but not focused, not at all when hidden). Open papers update in place.
- Edits from two devices at once are merged: both highlights are kept, tags added on either side are kept, and if both devices edit the same note, both versions are kept.
- The header shows **Saved**, **Saving…**, **2 not saved** or **Offline**. Closing the tab with unsaved changes asks first.
- Reading position is not synced yet.

**PDFs (Google Drive)**
- Add your Google client ID when you connect (or later with **Change settings**), then **Sign in to Google Drive**. A small Google window opens; the access token comes back to the page directly (never in the address bar). No password or secret is stored. Allow pop-ups for the site if the browser asks.
- **Upload PDFs to Drive** copies the PDFs from your local folder to `StaxSync/papers/` in your Drive, named like `2022 - Uddin - Clonal hematopoiesis….pdf`. The paper record in GitHub notes the Drive file, so every device can open it. Running it again does not upload twice.
- On a device without the local folder, papers open straight from Drive. If the Google sign-in has run out (after about an hour), the reader shows a **Sign in to Google Drive** button and opens the PDF right after.
- StaxSync only sees files it created in your Drive (`drive.file` access).

**Capture (Chrome extension)**
- `apps/extension`: load it unpacked in desktop Chrome ([how](apps/extension/README.md)). Click it on a paper's page to save the title, authors, DOI and PDF; the open StaxSync tab saves them to GitHub and Drive and the paper shows up at once.
- Works with institutional logins (Uni-ID / VPN): the PDF is downloaded inside the publisher's page. If the publisher sends a login page, the popup says so and offers Retry or Save without PDF.
- Upload PDFs from your computer through the extension's **Upload PDF…** page. A paper saved twice is matched by DOI and not duplicated.

**Keyboard**: `W` `S` or `↑` `↓` scroll, `A` `D` or `←` `→` previous/next page, `H` highlight, `1`–`4` red/green/blue/yellow highlight, `U` underline, `C` comment, `V` select, `R` area, `N` note, `P` pen, `E` eraser, `Ctrl/⌘ Z` undo, `Ctrl/⌘ Shift Z` redo, `Ctrl/⌘ F` find, `F` read mode, `L` annotations, `O` outline, `+` `−` `0` zoom, `Delete` remove the selected annotation, `Esc` close. `Ctrl/⌘ K` lists every command.

## Develop and test

| Command | What it does |
|---|---|
| `./dev.sh dev` | Dev server at http://localhost:5173 |
| `./dev.sh test` | Unit tests (Vitest) |
| `./dev.sh typecheck` | TypeScript check |
| `./dev.sh build` | Production build in `apps/web/dist` (includes the example papers) |
| `./dev.sh e2e` | Browser tests in Chromium, Firefox, WebKit, an iPad and a phone, plus the extension in Chromium (Playwright) |
| `./dev.sh check` | All of the above |
| `./dev.sh lock` | Update `apps/web/package-lock.json` after changing `package.json` |
| `./dev.sh shell` | A shell inside the dev container |

The [`Dockerfile`](Dockerfile) builds one image with Node.js, the Playwright browsers and the project's dependencies.
`dev.sh` mounts the repository into it and runs every command as your own user.

## Layout

```
apps/extension/        Chrome extension for capturing papers (plain JavaScript, no build step)
apps/web/              the website (React + Vite + pdf.js)
  src/lib/             pure logic: types, library and tag filter, geometry, history, commands, storage,
                       vault (passphrase encryption), GitHub client, sync engine and merge rules,
                       Google sign-in and Drive client
  src/pdf/             pdf.js loading, metadata, text selection → PDF coordinates, annotation overlay
  src/components/      Library, Reader, annotation popover and panel, outline, command palette
  e2e/                 browser tests
docs/                  setup guides (credentials)
.github/workflows/     GitHub Pages deploy (builds in the dev container image)
test/                  your local PDFs (not committed)
Dockerfile, dev.sh     container-only development
```

## Licences

The browser tests expect the two open-access *Nature Communications* articles (CC BY 4.0) used during development in `test/`.

The Ubuntu and Ubuntu Mono fonts are bundled through Fontsource under the Ubuntu Font Licence 1.0.
