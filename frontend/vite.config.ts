import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import wails from "@wailsio/runtime/plugins/vite";

// `vite --mode e2e` swaps src/wails.ts for a fake runtime so Playwright can run
// the UI without the Go app (docs/verification.md §2).
export default defineConfig(({ mode }) => ({
  server: {
    host: "127.0.0.1",
    port: Number(process.env.WAILS_VITE_PORT) || 9245,
    strictPort: true,
  },
  resolve:
    mode === "e2e"
      ? {
          alias: [
            {
              find: /^(?:\.\.\/lib\/|\.\/)wails$/,
              replacement: fileURLToPath(new URL("./e2e/fake-wails.ts", import.meta.url)),
            },
          ],
        }
      : {},
  plugins: mode === "e2e" ? [] : [wails("./bindings")],
}));
