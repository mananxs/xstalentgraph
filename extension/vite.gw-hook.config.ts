import { resolve } from "path";
import { defineConfig } from "vite";

// Build: gw-hook → single self-contained IIFE (gw-hook.js).
export default defineConfig({
  publicDir: false,
  build: {
    outDir: "dist",
    emptyOutDir: false,
    target: "es2022",
    minify: false,
    lib: { entry: resolve(__dirname, "src/content/gw-hook.ts"), formats: ["iife"], name: "XsHuntGwhook", fileName: () => "gw-hook.js" },
  },
});
