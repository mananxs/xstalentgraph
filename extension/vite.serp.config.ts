import { resolve } from "path";
import { defineConfig } from "vite";

// Build 5/5: the search-engine capture content script → single self-contained IIFE (serp.js).
export default defineConfig({
  publicDir: false,
  build: {
    outDir: "dist",
    emptyOutDir: false,
    target: "es2022",
    minify: false,
    lib: { entry: resolve(__dirname, "src/content/serp.ts"), formats: ["iife"], name: "XsHuntSerp", fileName: () => "serp.js" },
  },
});
