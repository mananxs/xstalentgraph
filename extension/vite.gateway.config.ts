import { resolve } from "path";
import { defineConfig } from "vite";

// Build: gateway → single self-contained IIFE (gateway.js).
export default defineConfig({
  publicDir: false,
  build: {
    outDir: "dist",
    emptyOutDir: false,
    target: "es2022",
    minify: false,
    lib: { entry: resolve(__dirname, "src/content/gateway.ts"), formats: ["iife"], name: "XsHuntGateway", fileName: () => "gateway.js" },
  },
});
