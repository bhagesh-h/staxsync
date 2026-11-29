import { defineConfig, devices } from "@playwright/test";

/** Browser tests in all three engines. Runs inside the dev container (./dev.sh e2e). */
export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:4173",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "vite --host 127.0.0.1 --port 4173 --strictPort",
    url: "http://127.0.0.1:4173/papers/index.json",
    reuseExistingServer: false,
    timeout: 120_000,
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] }, testIgnore: /extension\.spec/ },
    { name: "firefox", use: { ...devices["Desktop Firefox"] }, testIgnore: /extension\.spec/ },
    { name: "webkit", use: { ...devices["Desktop Safari"] }, testIgnore: /extension\.spec/ },
    { name: "ipad", use: { ...devices["iPad Pro 11"] }, testIgnore: /extension\.spec/ },
    { name: "phone", use: { ...devices["Pixel 7"] }, testIgnore: /extension\.spec/ },
    // The Chrome extension, loaded unpacked into Chromium (extensions are desktop Chrome only).
    { name: "extension", testMatch: /extension\.spec/ },
  ],
});
