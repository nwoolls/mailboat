import { cpSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig } from "vite";
import app from "../../vite.config.ts";

/**
 * The browser tests' page, built once per run and served as files. Vite's
 * dev server sends every module on its own, over 500 requests for each test,
 * which took longer than most tests. It stays a development build
 * (`NODE_ENV`, set in playwright.config.ts), so React still checks what it
 * checks in development, StrictMode's second run of effects included.
 */
const root = fileURLToPath(new URL("../..", import.meta.url));
/** One folder per port, so two runs at once don't replace each other's. */
const outDir = `${root}node_modules/.cache/browser-tests-${process.env.BROWSER_TESTS_PORT ?? 1436}`;

export default defineConfig(
  mergeConfig(app, {
    root,
    build: {
      outDir,
      emptyOutDir: true,
      minify: false,
      chunkSizeWarningLimit: 10_000,
      rollupOptions: { input: `${root}tests/browser/harness.html` },
    },
    // Pages the tests open or read by their address, as they are: the website
    // (it has no build step), the app's own page and the What's new page.
    plugins: [
      {
        name: "pages-as-they-are",
        writeBundle: () => {
          for (const path of ["website", "index.html", "tests/browser/fixtures"])
            cpSync(`${root}${path}`, `${outDir}/${path}`, { recursive: true });
        },
      },
    ],
  }),
);
