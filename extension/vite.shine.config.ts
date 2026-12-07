import { resolve } from "path";
import { defineConfig } from "vite";

// The Shine Recruiter page agent → single self-contained IIFE (shine.js).
export default defineConfig({
  publicDir: false,
  build: {
    outDir: "dist",
    emptyOutDir: false,
    target: "es2022",
    minify: false,
    lib: { entry: resolve(__dirname, "src/content/shine-content.ts"), formats: ["iife"], name: "XsHuntShineContent", fileName: () => "shine.js" },
  },
});
