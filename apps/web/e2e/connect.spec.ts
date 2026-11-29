import { expect, test } from "@playwright/test";
import { connect, FakeGitHub, PASSPHRASE } from "./fake-github";

test.describe("connect and unlock", () => {
  test("connect, lock, unlock with the passphrase", async ({ page }) => {
    const fake = new FakeGitHub();
    await fake.install(page);
    await page.goto("/");
    await connect(page, fake);
    const panel = page.getByTestId("connect-panel");
    await expect(panel).toContainText(`Library: ${fake.repo}`, { timeout: 30_000 });
    await expect(page.getByRole("banner").getByRole("button", { name: /^(Saved|Saving…|Connected)$/ })).toBeVisible();

    // Neither the token nor the passphrase is stored in readable form.
    const stored = await page.evaluate(() => localStorage.getItem("staxsync.vault") ?? "");
    expect(stored).not.toContain(fake.token);
    expect(stored).not.toContain(PASSPHRASE);
    expect(await page.evaluate(() => localStorage.getItem("staxsync.device-secrets"))).toBeNull();

    // Survives a reload in the same tab.
    await page.reload();
    await expect(page.getByRole("banner").getByRole("button", { name: /^(Saved|Saving…|Connected)$/ })).toBeVisible();

    await page.getByRole("banner").getByRole("button", { name: /^(Saved|Saving…|Connected)$/ }).click();
    await panel.getByRole("button", { name: "Lock", exact: true }).click();
    await expect(panel.getByRole("button", { name: "Unlock", exact: true })).toBeVisible();
    await expect(page.getByRole("banner").getByRole("button", { name: "Unlock" })).toBeVisible();

    await panel.getByLabel("Passphrase").fill("not the passphrase at all");
    await panel.getByRole("button", { name: "Unlock", exact: true }).click();
    await expect(panel.getByRole("alert")).toHaveText("Wrong passphrase.", { timeout: 30_000 });

    await panel.getByLabel("Passphrase").fill(PASSPHRASE);
    await panel.getByRole("button", { name: "Unlock", exact: true }).click();
    await expect(panel).toContainText(`Library: ${fake.repo}`, { timeout: 30_000 });
  });

  test("an unlock link opens the library on another device", async ({ page, browser }) => {
    const fake = new FakeGitHub();
    await fake.install(page);
    await page.goto("/");
    await connect(page, fake);
    await expect(page.getByTestId("connect-panel")).toContainText(`Library: ${fake.repo}`, { timeout: 30_000 });
    const vault = await page.evaluate(() => localStorage.getItem("staxsync.vault") ?? "");
    const param = Buffer.from(vault, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

    const other = await browser.newContext();
    const page2 = await other.newPage();
    await fake.install(page2);
    await page2.goto(`/#/connect?vault=${param}`);
    const panel2 = page2.getByTestId("connect-panel");
    await expect(panel2.getByRole("button", { name: "Unlock", exact: true })).toBeVisible();
    // The vault is not left in the address bar.
    expect(page2.url()).not.toContain("vault=");
    await panel2.getByLabel("Passphrase").fill(PASSPHRASE);
    await panel2.getByRole("button", { name: "Unlock", exact: true }).click();
    await expect(panel2).toContainText(`Library: ${fake.repo}`, { timeout: 30_000 });
    await other.close();
  });

  test("explains a bad token; a public repository works after a clear warning", async ({ page }) => {
    const fake = new FakeGitHub();
    await fake.install(page);
    await page.goto("/");
    await connect(page, fake, { token: "github_pat_wrong" });
    const panel = page.getByTestId("connect-panel");
    await expect(panel.getByRole("alert")).toContainText("didn't accept the token");
    await expect(page.getByRole("banner").getByRole("button", { name: "Connect", exact: true })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("staxsync.vault"))).toBeNull();

    const publicRepo = new FakeGitHub("someone/open", "github_pat_fake_token", false);
    await page.unrouteAll();
    await publicRepo.install(page);
    await panel.getByLabel("Repository").fill(publicRepo.repo);
    await panel.getByLabel("GitHub token").fill(publicRepo.token);
    await panel.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(panel.getByRole("alert")).toContainText("anyone can read");
    expect(await page.evaluate(() => localStorage.getItem("staxsync.vault"))).toBeNull();
    await panel.getByLabel(`Use the public repository ${publicRepo.repo}`).check();
    await panel.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(panel).toContainText(`Library: ${publicRepo.repo}`, { timeout: 30_000 });
  });
});
