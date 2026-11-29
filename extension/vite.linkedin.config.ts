import { resolve } from "path";
import { defineConfig } from "vite";

// Build 4/4: the LinkedIn capture content script → single self-contained IIFE (linkedin.js).
export default defineConfig({
  publicDir: false,
  build: {
    outDir: "dist",
    emptyOutDir: false,
    target: "es2022",
    minify: false,
    lib: { entry: resolve(__dirname, "src/content/linkedin.ts"), formats: ["iife"], name: "XsHuntLinkedIn", fileName: () => "linkedin.js" },
  },
});
