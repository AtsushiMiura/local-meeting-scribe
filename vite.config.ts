import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";

/**
 * Copies ONNX Runtime Web WASM/MJS binaries into `dist/ort/` with fixed names
 * so MV3 CSP never attempts to load external CDN WASM files.
 */
function copyOrtAssetsPlugin(): Plugin {
  return {
    name: "copy-ort-wasm-assets",
    closeBundle() {
      const require = createRequire(import.meta.url);
      const transformersRequire = createRequire(require.resolve("@huggingface/transformers"));
      for (const [loader, folder] of [[require, "ort"], [transformersRequire, "ort/transformers"]] as const) {
        const ortDist = dirname(loader.resolve("onnxruntime-web"));
        const destination = resolve(__dirname, "dist", folder);
        mkdirSync(destination, { recursive: true });
        for (const file of readdirSync(ortDist)) {
          if (/^ort-wasm-simd-threaded.*\.(wasm|mjs)$/.test(file)) {
            copyFileSync(resolve(ortDist, file), resolve(destination, file));
          }
        }
      }
    }
  };
}

export default defineConfig({
  base: "./",
  resolve: {
    alias: {
      "@": resolve(__dirname, "./src")
    }
  },
  plugins: [react(), copyOrtAssetsPlugin()],
  worker: {
    format: "es"
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    rollupOptions: {
      input: {
        sidepanel: resolve(__dirname, "sidepanel.html"),
        background: resolve(__dirname, "src/background.ts")
      },
      output: {
        entryFileNames: (chunkInfo) => {
          if (chunkInfo.name === "background") return "background.js";
          return "assets/[name]-[hash].js";
        },
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash].[ext]"
      }
    }
  }
});
