import { expect, test, type Page } from "@playwright/test";
import { connect, FakeGitHub } from "./fake-github";

const CHIP_PAPER = /Clonal hematopoiesis of indeterminate potential/;
const CHIP_ID = "p_s41467-022-33093-3";
const overlay = (page: Page, kind: string) => page.locator(`.page[data-page-number="1"] .sx-overlay [data-kind="${kind}"]`);

async function openLibraryConnected(page: Page, fake: FakeGitHub) {
  await fake.install(page);
  await page.goto("/");
  await expect(page.getByRole("link", { name: CHIP_PAPER })).toBeVisible();
  await connect(page, fake);
  await expect(page.getByTestId("sync-status")).toHaveText(/^Saved/, { timeout: 30_000 });
  await page.getByTestId("connect-panel").getByRole("button", { name: "Close" }).first().click();
}

async function openChip(page: Page) {
  await page.getByRole("link", { name: CHIP_PAPER }).click();
  await expect(page.locator('.page[data-page-number="1"] .textLayer span').first()).toBeAttached();
}

async function highlightFirstLine(page: Page) {
  await page.evaluate(() => {
    const spans = Array.from(document.querySelectorAll<HTMLElement>('.page[data-page-number="1"] .textLayer span'));
    const span = spans.find((s) => (s.textContent ?? "").trim().length >= 30 && s.firstChild?.nodeType === Node.TEXT_NODE);
    if (!span?.firstChild) throw new Error("no text span");
    const range = document.createRange();
    range.selectNodeContents(span);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  });
  await page.keyboard.press("h");
}

const annotationIds = (fake: FakeGitHub) => {
  const file = fake.files()[`annotations/${CHIP_ID}.json`];
  return file ? (JSON.parse(file).annotations as { id: string }[]).map((a) => a.id) : [];
};

test.describe("GitHub sync", () => {
  test("tags and highlights reach GitHub and a second device; remote edits appear without reloading", async ({ page, browser }) => {
    test.setTimeout(120_000);
    const fake = new FakeGitHub();
    fake.commitFiles({ "README.md": "data repository\n" }, "Initial commit");

    // Device A: connect, tag a paper, highlight.
    await openLibraryConnected(page, fake);
    const files = fake.files();
    expect(Object.keys(files)).toEqual(expect.arrayContaining(["README.md", "tags.json", `papers/${CHIP_ID}.json`]));
    const row = page.getByTestId("paper-row").filter({ has: page.getByRole("link", { name: CHIP_PAPER }) });
    const input = row.getByRole("combobox", { name: /Add tag/ });
    await input.fill("cardio");
    await input.press("Enter");
    await expect.poll(() => fake.files()["tags.json"] ?? "", { timeout: 30_000 }).toContain('"cardio"');
    await expect.poll(() => JSON.parse(fake.files()[`papers/${CHIP_ID}.json`]!).tags.length, { timeout: 30_000 }).toBe(1);

    await openChip(page);
    await highlightFirstLine(page);
    await expect(overlay(page, "highlight")).toHaveCount(1);
    await expect.poll(() => annotationIds(fake).length, { timeout: 30_000 }).toBe(1);

    // Device B: a fresh browser connects to the same repository and sees everything.
    const other = await browser.newContext();
    const pageB = await other.newPage();
    await openLibraryConnected(pageB, fake);
    const rowB = pageB.getByTestId("paper-row").filter({ has: pageB.getByRole("link", { name: CHIP_PAPER }) });
    await expect(rowB.getByRole("button", { name: "Remove tag cardio" })).toBeVisible();
    await openChip(pageB);
    await expect(overlay(pageB, "highlight")).toHaveCount(1);

    // Another device adds a highlight with a comment: B shows it without a reload.
    const doc = JSON.parse(fake.files()[`annotations/${CHIP_ID}.json`]!);
    const copy = { ...doc.annotations[0], id: "a_from_elsewhere", comment: "Seen on the iPad", updatedAt: new Date().toISOString() };
    fake.commitFiles({ [`annotations/${CHIP_ID}.json`]: `${JSON.stringify({ ...doc, annotations: [...doc.annotations, copy] }, null, 2)}\n` });
    await expect(overlay(pageB, "highlight")).toHaveCount(2, { timeout: 30_000 });

    // Every commit was a fast-forward; nothing was forced.
    expect(fake.apiCommits).toBeGreaterThanOrEqual(3);
    await other.close();
  });

  test("an edit made while another device saves is merged, not lost", async ({ page }) => {
    test.setTimeout(90_000);
    const fake = new FakeGitHub();
    await openLibraryConnected(page, fake);
    await openChip(page);

    // Another device saves a note for this paper while we highlight.
    fake.commitFiles({ [`notes/${CHIP_ID}.md`]: "Written on the phone\n" });
    await highlightFirstLine(page);
    await expect.poll(() => annotationIds(fake).length, { timeout: 30_000 }).toBe(1);
    expect(fake.files()[`notes/${CHIP_ID}.md`]).toBe("Written on the phone\n");
    await page.getByRole("button", { name: /^Notes/ }).click();
    await page.getByRole("tab", { name: "Note" }).click();
    await expect(page.locator("#paper-note")).toHaveValue(/Written on the phone/, { timeout: 30_000 });
  });
});
