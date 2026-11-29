import { expect, test, type Page } from "@playwright/test";
import { connect, FakeGitHub } from "./fake-github";
import { FakeGoogle, GOOGLE_CLIENT_ID } from "./fake-google";

const CHIP_PAPER = /Clonal hematopoiesis of indeterminate potential/;
const CHIP_ID = "p_s41467-022-33093-3";

async function connectWithDrive(page: Page, github: FakeGitHub) {
  await connect(page, github, { googleClientId: GOOGLE_CLIENT_ID });
  const panel = page.getByTestId("connect-panel");
  await expect(page.getByTestId("sync-status")).toHaveText(/^Saved/, { timeout: 30_000 });
  await expect(panel.getByTestId("drive-section")).toContainText("not signed in");
  await panel.getByRole("button", { name: "Sign in to Google Drive" }).click();
  // Signed in without leaving the page; the token never appears in the address.
  await expect(panel.getByTestId("drive-section")).toHaveText(/Google Drive: signed in/, { timeout: 30_000 });
  expect(page.url()).not.toContain("token");
}

test.describe("Google Drive", () => {
  test("PDFs go to Drive once, and a device without the files reads them from Drive", async ({ page, browser }) => {
    test.setTimeout(120_000);
    const github = new FakeGitHub();
    const google = new FakeGoogle();
    await github.install(page);
    await google.install(page);
    await page.goto("/");
    await expect(page.getByRole("link", { name: CHIP_PAPER })).toBeVisible();
    await connectWithDrive(page, github);

    const panel = page.getByTestId("connect-panel");
    await panel.getByRole("button", { name: "Upload PDFs to Drive" }).click();
    await expect(panel.getByTestId("drive-note")).toHaveText("Uploaded 2 PDFs to Google Drive.", { timeout: 30_000 });

    const pdfs = google.pdfs();
    expect(pdfs).toHaveLength(2);
    const chip = pdfs.find((f) => f.appProperties.paperId === CHIP_ID)!;
    expect(chip.bytes!.subarray(0, 5).toString()).toBe("%PDF-");
    expect(chip.name).toMatch(/^2022 - .+ - Clonal hematopoiesis/);
    expect(chip.appProperties.doi).toBe("10.1038/s41467-022-33093-3");
    const papersFolder = google.files.get(chip.parents[0]!)!;
    expect(papersFolder.name).toBe("papers");
    expect(google.files.get(papersFolder.parents[0]!)!.name).toBe("StaxSync");
    await expect.poll(() => JSON.parse(github.files()[`papers/${CHIP_ID}.json`] ?? "{}").pdf?.driveFileId, { timeout: 30_000 }).toBe(chip.id);

    // Repeating is harmless.
    await panel.getByRole("button", { name: "Upload PDFs to Drive" }).click();
    await expect(panel.getByTestId("drive-note")).toHaveText("Every PDF is already in Google Drive.");
    expect(google.pdfs()).toHaveLength(2);

    // Device B has no local papers folder: the library comes from GitHub, the PDF from Drive.
    const other = await browser.newContext();
    const pageB = await other.newPage();
    await github.install(pageB);
    await google.install(pageB);
    await pageB.route("**/papers/index.json", (r) => r.fulfill({ json: { version: 1, papers: [] } }));
    await pageB.route("**/papers/*.pdf", (r) => r.fulfill({ status: 404, body: "" }));
    await pageB.goto("/");
    await connect(pageB, github, { googleClientId: GOOGLE_CLIENT_ID });
    await expect(pageB.getByTestId("sync-status")).toHaveText(/^Saved/, { timeout: 30_000 });
    await pageB.getByTestId("connect-panel").getByRole("button", { name: "Close" }).first().click();
    await pageB.getByRole("link", { name: CHIP_PAPER }).click();
    await expect(pageB.getByText("sign in to Google Drive to open it")).toBeVisible({ timeout: 30_000 });
    await pageB.getByRole("button", { name: "Sign in to Google Drive" }).click();
    await expect(pageB.getByTestId("page-rail").getByRole("button")).toHaveCount(16, { timeout: 30_000 });
    expect(pageB.url()).toContain(`#/paper/${CHIP_ID}`);
    await other.close();
  });
});

test("a blocked Google sign-in window is explained", async ({ page }) => {
  const github = new FakeGitHub();
  await github.install(page);
  await page.route("https://accounts.google.com/gsi/client", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `window.google = { accounts: { oauth2: { initTokenClient(cfg) { return { requestAccessToken() { setTimeout(() => cfg.error_callback({ type: "popup_failed_to_open" }), 20); } }; } } } };`,
    }),
  );
  await page.goto("/");
  await connect(page, github, { googleClientId: GOOGLE_CLIENT_ID });
  const panel = page.getByTestId("connect-panel");
  await expect(page.getByTestId("sync-status")).toHaveText(/^Saved/, { timeout: 30_000 });
  await panel.getByRole("button", { name: "Sign in to Google Drive" }).click();
  await expect(panel.getByTestId("drive-note")).toHaveText(/blocked the Google sign-in window/);
  await expect(panel.getByTestId("drive-section")).toContainText("not signed in");
});
