import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:3417";

export default defineConfig({
  testDir: "./tests/browser",
  use: { baseURL },
  webServer: {
    command: "node tests/browser/start-server.mjs",
    env: { HOSTNAME: "127.0.0.1", PORT: "3417", NEXT_PUBLIC_BACKEND_URL: "/__browser_api", NEXT_PUBLIC_SEASONAL_THEME: "false" },
    url: baseURL,
  },
});
