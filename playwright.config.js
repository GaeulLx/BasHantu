// Bas Hantu — Playwright config: mobile viewport browser tests against
// the local dev server or the deployed site.
import { defineConfig } from "@playwright/test";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:8787";

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  retries: 0,
  use: {
    baseURL: BASE_URL,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  },
  webServer: process.env.BASE_URL
    ? undefined // test against an already-running server (or deployed site)
    : {
        command: "npx wrangler dev --port 8787",
        port: 8787,
        reuseExistingServer: true,
        timeout: 60_000,
      },
});
