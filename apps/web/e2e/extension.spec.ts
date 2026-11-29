import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect, test, type BrowserContext, type Page, type Worker } from "@playwright/test";
import { connect, FakeGitHub, PASSPHRASE } from "./fake-github";
import { FakeGoogle, GOOGLE_CLIENT_ID } from "./fake-google";

/** Extension APIs, available inside the extension's service worker (where these callbacks run). */
declare const chrome: {
  storage: { sync: { set(items: Record<string, unknown>): Promise<void> } };
  tabs: { query(q: object): Promise<{ id?: number; url?: string }[]> };
};

const here = path.dirname(fileURLToPath(import.meta.url));
const EXTENSION = path.resolve(here, "../../extension");
const EXTENSION_ID = "leggekjafbmnanpklohebgjelcbfbefk";
const SITE = "http://127.0.0.1:4173/";
const PDF = fs.readFileSync(path.resolve(here, "../../../test/s41467-025-59333-w.pdf"));
const DOI = "10.5555/staxsync.test.1";
const TITLE = "A test article about methylation";

/** A publisher site: one open-access article, one behind a login. */
async function publisher(context: BrowserContext) {
  const page = (pdf: string) => `<!doctype html><html><head><title>Journal of Tests</title>
    <meta name="citation_title" content="${TITLE}">
    <meta name="citation_author" content="Ada Lovelace"><meta name="citation_author" content="Alan Turing">
    <meta name="citation_doi" content="${DOI}">
    <meta name="citation_journal_title" content="Journal of Tests">
    <meta name="citation_publication_date" content="2024/05/01">
    <meta name="citation_pdf_url" content="${pdf}">
    </head><body><h1>${TITLE}</h1></body></html>`;
  await context.route("https://journal.example/**", (route) => {
    const p = new URL(route.request().url()).pathname;
    if (p === "/articles/open") return route.fulfill({ contentType: "text/html", body: page("/articles/open.pdf") });
    if (p === "/articles/open.pdf") return route.fulfill({ contentType: "application/pdf", body: PDF });
    if (p === "/articles/locked") return route.fulfill({ contentType: "text/html", body: page("/articles/locked.pdf") });
    // Like Springer: citation_pdf_url is a dead link, the page's "Download PDF" button works,
    // and a supplementary PDF must not be taken for the article.
    if (p === "/articles/stale")
      return route.fulfill({
        contentType: "text/html",
        body: page("/content/pdf/stale.pdf").replace(
          "</body>",
          `<a href="https://static.example/esm/MOESM1_ESM.pdf">Additional file 1 (PDF 986 KB)</a><a href="/content/pdf/stale_reference.pdf">Download PDF</a></body>`,
        ),
      });
    if (p === "/content/pdf/stale.pdf") return route.fulfill({ status: 404, body: "" });
    if (p === "/content/pdf/stale_reference.pdf") return route.fulfill({ contentType: "application/pdf", body: PDF });
    // Publishers often answer 200 with a login page instead of the PDF.
    if (p === "/articles/locked.pdf") return route.fulfill({ contentType: "text/html", body: "<html><body>Please log in</body></html>" });
    return route.fulfill({ status: 404, body: "" });
  });
}

async function launch() {
  const context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: true,
    args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
  });
  const worker: Worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  expect(new URL(worker.url()).host).toBe(EXTENSION_ID);
  await worker.evaluate((site) => chrome.storage.sync.set({ siteUrl: site }), SITE);
  const github = new FakeGitHub();
  const google = new FakeGoogle();
  await github.install(context);
  await google.install(context);
  await publisher(context);
  return { context, worker, github, google };
}

async function openWebsite(context: BrowserContext, github: FakeGitHub): Promise<Page> {
  const site = await context.newPage();
  await site.goto(SITE);
  await connect(site, github, { googleClientId: GOOGLE_CLIENT_ID });
  await expect(site.getByTestId("sync-status")).toHaveText(/^Saved/, { timeout: 30_000 });
  const panel = site.getByTestId("connect-panel");
  await panel.getByRole("button", { name: "Sign in to Google Drive" }).click();
  await expect(panel.getByTestId("drive-section")).toHaveText(/Google Drive: signed in/, { timeout: 30_000 });
  await panel.getByRole("button", { name: "Close" }).first().click();
  return site;
}

async function popupFor(context: BrowserContext, worker: Worker, url: string): Promise<Page> {
  const tab = await context.newPage();
  await tab.goto(url);
  const tabId = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, url);
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${EXTENSION_ID}/popup.html?tab=${tabId}`);
  return popup;
}

const paperFiles = (github: FakeGitHub) =>
  Object.entries(github.files())
    .filter(([p]) => p.startsWith("papers/"))
    .map(([, text]) => JSON.parse(text) as { id: string; tags: string[]; meta?: { doi?: string; title?: string; authors?: string[] }; pdf?: { driveFileId: string } });

test.describe("Chrome extension", () => {
  test.setTimeout(150_000);

  test("captures a paper with its PDF: saved to GitHub, PDF in Drive, shown in the open website", async () => {
    const { context, worker, github, google } = await launch();
    const site = await openWebsite(context, github);

    const popup = await popupFor(context, worker, "https://journal.example/articles/open");
    await expect(popup.getByTestId("found-title")).toHaveText(TITLE);
    await expect(popup.getByTestId("found-doi")).toHaveText(`doi:${DOI}`);
    await expect(popup.getByTestId("found-pdf")).toHaveText("PDF found");
    await popup.getByLabel("Tags (comma-separated)").fill("methods, to read");
    await popup.getByRole("button", { name: "Save", exact: true }).click();
    await expect(popup.getByTestId("capture-status")).toHaveText("Saved to library. PDF in Google Drive.", { timeout: 60_000 });

    // The website shows it at once; GitHub has the record; Drive has the PDF.
    await expect(site.getByRole("link", { name: TITLE })).toBeVisible();
    await expect.poll(() => paperFiles(github).find((p) => p.meta?.doi === DOI)?.pdf?.driveFileId ?? null, { timeout: 30_000 }).not.toBeNull();
    const saved = paperFiles(github).find((p) => p.meta?.doi === DOI)!;
    expect(saved.meta!.authors).toEqual(["Ada Lovelace", "Alan Turing"]);
    expect(saved.tags).toHaveLength(2);
    expect(github.files()["tags.json"]).toContain('"to read"');
    const pdf = google.pdfs().find((f) => f.appProperties.doi === DOI)!;
    expect(pdf.bytes!.equals(PDF)).toBe(true);
    expect(pdf.name).toBe(`2024 - Lovelace - ${TITLE}.pdf`);

    // Saving the same paper again doesn't duplicate it.
    const again = await popupFor(context, worker, "https://journal.example/articles/open");
    await again.getByRole("button", { name: "Save", exact: true }).click();
    await expect(again.getByTestId("capture-status")).toHaveText("Saved to library. PDF in Google Drive.", { timeout: 60_000 });
    await expect(again.getByText("This paper already had a PDF; kept it.")).toBeVisible();
    expect(paperFiles(github).filter((p) => p.meta?.doi === DOI)).toHaveLength(1);
    expect(google.pdfs().filter((f) => f.appProperties.doi === DOI)).toHaveLength(1);
    await context.close();
  });

  test("a dead citation_pdf_url falls back to the page's Download PDF link (Springer)", async () => {
    const { context, worker, github, google } = await launch();
    await openWebsite(context, github);
    const popup = await popupFor(context, worker, "https://journal.example/articles/stale");
    await expect(popup.getByTestId("found-pdf")).toHaveText("PDF found");
    await popup.getByRole("button", { name: "Save", exact: true }).click();
    await expect(popup.getByTestId("capture-status")).toHaveText("Saved to library. PDF in Google Drive.", { timeout: 60_000 });
    expect(google.pdfs().find((f) => f.appProperties.doi === DOI)!.bytes!.equals(PDF)).toBe(true);
    await context.close();
  });

  test("a login page instead of a PDF is explained, and the paper can be saved without it", async () => {
    const { context, worker, github } = await launch();
    await openWebsite(context, github);
    const popup = await popupFor(context, worker, "https://journal.example/articles/locked");
    await popup.getByRole("button", { name: "Save", exact: true }).click();
    await expect(popup.getByRole("alert")).toContainText("login page");
    await expect(popup.getByRole("alert")).toContainText("Uni-ID");
    await popup.getByRole("button", { name: "Save without PDF" }).click();
    await expect(popup.getByTestId("capture-status")).toHaveText("Saved to library (without a PDF).", { timeout: 60_000 });
    await expect.poll(() => paperFiles(github).some((p) => p.meta?.doi === DOI && !p.pdf), { timeout: 30_000 }).toBe(true);
    await context.close();
  });

  test("with no website tab open, the capture waits, opens StaxSync, and finishes after unlocking", async () => {
    const { context, worker, github } = await launch();
    const site = await openWebsite(context, github);
    await site.close();

    const popup = await popupFor(context, worker, "https://journal.example/articles/open");
    await popup.getByRole("button", { name: "Save", exact: true }).click();
    // The extension opened the website in a background tab; it's locked there (new tab, no session).
    await expect(popup.getByTestId("capture-status")).toHaveText("Unlock StaxSync in its tab to finish saving.", { timeout: 60_000 });
    const opened = context.pages().find((p) => p.url().startsWith(SITE))!;
    await opened.getByRole("banner").getByRole("button", { name: "Unlock" }).click();
    const panel = opened.getByTestId("connect-panel");
    await panel.getByLabel("Passphrase").fill(PASSPHRASE);
    await panel.getByRole("button", { name: "Unlock", exact: true }).click();
    await expect(popup.getByTestId("capture-status")).toHaveText("Sign in to Google Drive in the StaxSync tab to finish saving the PDF.", { timeout: 60_000 });
    await panel.getByRole("button", { name: "Sign in to Google Drive" }).click();
    await expect(popup.getByTestId("capture-status")).toHaveText("Saved to library. PDF in Google Drive.", { timeout: 60_000 });
    await context.close();
  });
});

test.describe("page detectors", () => {
  // detectPaper runs inside pages; evaluate its own source against fixture pages.
  const source = fs.readFileSync(path.join(EXTENSION, "detect.js"), "utf8").replace(/^export /gm, "");
  const detect = (page: Page) => page.evaluate(`(() => { ${source}; return detectPaper(); })()`) as Promise<Record<string, unknown>>;

  test("Dublin Core, JSON-LD, arXiv and a bare DOI", async ({ page }) => {
    await page.route("https://fixtures.example/**", (route) => {
      const p = new URL(route.request().url()).pathname;
      const bodies: Record<string, string> = {
        "/dc": `<head><title>x</title><meta name="DC.title" content="Dublin title"><meta name="DC.creator" content="A. Author"><meta name="DC.identifier" content="doi:10.1234/dc.5"><meta name="DC.date" content="2019-03-02"></head>`,
        "/ld": `<head><title>x</title><script type="application/ld+json">{"@context":"https://schema.org","@type":"ScholarlyArticle","headline":"LD title","author":[{"@type":"Person","name":"B. Writer"}],"identifier":"https://doi.org/10.5678/ld.9"}</script></head>`,
        "/text": `<head><title>Some page</title></head><body><p>Cite as: https://doi.org/10.1111/abc.123.</p><a href="/files/paper.pdf">Download PDF</a></body>`,
      };
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><html>${bodies[p] ?? ""}</html>` });
    });
    await page.route("https://arxiv.org/**", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>arXiv</title>" }));

    await page.goto("https://fixtures.example/dc");
    expect(await detect(page)).toMatchObject({ title: "Dublin title", authors: ["A. Author"], doi: "10.1234/dc.5", year: 2019 });
    await page.goto("https://fixtures.example/ld");
    expect(await detect(page)).toMatchObject({ title: "LD title", authors: ["B. Writer"], doi: "10.5678/ld.9" });
    await page.goto("https://fixtures.example/text");
    expect(await detect(page)).toMatchObject({ doi: "10.1111/abc.123", pdfUrl: "https://fixtures.example/files/paper.pdf" });
    await page.goto("https://arxiv.org/abs/2401.01234");
    expect(await detect(page)).toMatchObject({ doi: "10.48550/arXiv.2401.01234", pdfUrl: "https://arxiv.org/pdf/2401.01234" });
  });
});
