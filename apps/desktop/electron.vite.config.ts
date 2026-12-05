import { resolve } from "node:path";
import { defineConfig } from "electron-vite";
import react from "@vitejs/plugin-react";

const here = import.meta.dirname;
export default defineConfig({
  main: {
    resolve: {
      alias: {
        "@omi/artifact-store": resolve(
          here,
          "../../packages/artifact-store/src/index.ts",
        ),
        "@omi/contracts": resolve(
          here,
          "../../packages/contracts/src/index.ts",
        ),
        "@omi/model-runtime": resolve(
          here,
          "../../packages/model-runtime/src/hardware-profiler.ts",
        ),
        "@omi/visual-engine": resolve(
          here,
          "../../packages/visual-engine/src/index.ts",
        ),
      },
    },
    build: {
      rollupOptions: { input: resolve(here, "main/index.ts") },
      outDir: resolve(here, "dist/main"),
    },
  },
  preload: {
    build: {
      lib: { entry: resolve(here, "preload/index.ts"), formats: ["cjs"] },
      outDir: resolve(here, "dist/preload"),
    },
  },
  renderer: {
    root: resolve(here, "../frontend"),
    plugins: [react()],
    resolve: {
      alias: {
        "@omi/contracts": resolve(
          here,
          "../../packages/contracts/src/index.ts",
        ),
      },
    },
    build: {
      outDir: resolve(here, "dist/renderer"),
      emptyOutDir: true,
      rollupOptions: { input: resolve(here, "../frontend/index.html") },
    },
  },
});
