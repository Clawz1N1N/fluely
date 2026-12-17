import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import { writeFileSync } from "node:fs";
import tailwindcss from "@tailwindcss/vite";
import {pdfResources} from './scripts/pdf-resources';

const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react(), tailwindcss(), pdfResources(), {
    name: "local-dev-process",
    configureServer() {
      writeFileSync(new URL("./_research/logs/vite-process.json", import.meta.url), JSON.stringify({ pid: process.pid, started: new Date().toISOString() }));
    },
  }],
  resolve: {
    preserveSymlinks: true,
    alias: [
      {find:"@",replacement:path.resolve(process.cwd(), "./src")},
      // Keep Streamdown's subpath imports, but avoid shipping the entire
      // TextMate language and theme collections in every installer.
      {find:/^shiki$/,replacement:path.resolve(process.cwd(),"./src/lib/highlighter.ts")},
    ],
  },
  optimizeDeps: { esbuildOptions: { preserveSymlinks: true } },
  worker: {format:'es'},
  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**", "**/_research/**", "**/.superpowers/**"],
    },
  },
}));
