import { defineConfig } from "@playwright/test";
export default defineConfig({ testDir: "tests", testMatch: "assistant-ui.spec.ts", use: { baseURL: "http://127.0.0.1:8877", headless: true },
  webServer: { command: "node tests/serve-ui.mjs", url: "http://127.0.0.1:8877", reuseExistingServer: false }, reporter: "list" });
