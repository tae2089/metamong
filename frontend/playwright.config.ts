import { defineConfig, devices } from "@playwright/test";

const port = 9246;

export default defineConfig({
  testDir: "e2e",
  forbidOnly: !!process.env.CI,
  // Most specs check the Korean text; a spec that checks English sets its own locale.
  use: { baseURL: `http://127.0.0.1:${port}`, locale: "ko-KR" },
  // WebKit matches the macOS WKWebView that Wails uses.
  projects: [{ name: "webkit", use: { ...devices["Desktop Safari"] } }],
  webServer: {
    command: `npx vite --mode e2e --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: !process.env.CI,
  },
});
