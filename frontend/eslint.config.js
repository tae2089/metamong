import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import { configs as litConfigs } from "eslint-plugin-lit";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "dist/",
      "bindings/",
      "node_modules/",
      "playwright-report/",
      "test-results/",
      "src/generated/",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  litConfigs["flat/recommended"],
  {
    rules: {
      // Agent data must never reach the DOM as raw HTML (docs/security.md).
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "lit/directives/unsafe-html.js", message: "Render agent data as text." },
            { name: "lit/directives/unsafe-svg.js", message: "Render agent data as text." },
          ],
        },
      ],
      "no-restricted-properties": [
        "error",
        { property: "innerHTML", message: "Use Lit templates." },
        { property: "outerHTML", message: "Use Lit templates." },
      ],
      "no-eval": "error",
      "no-new-func": "error",
    },
  },
  {
    files: ["src/**/*.ts", "e2e/**/*.ts"],
    ignores: ["src/lib/wails.ts", "e2e/fake-wails.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@wailsio/runtime", "**/bindings/**"],
              message: "Import the runtime only in src/lib/wails.ts.",
            },
          ],
          paths: [
            { name: "lit/directives/unsafe-html.js", message: "Render agent data as text." },
            { name: "lit/directives/unsafe-svg.js", message: "Render agent data as text." },
          ],
        },
      ],
    },
  },
  prettier,
);
