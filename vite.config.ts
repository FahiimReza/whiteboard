import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { resolve } from "path";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  envPrefix: ["VITE_", "TAURI_"],
  build: { target: ["es2021"], minify: !process.env.TAURI_DEBUG, sourcemap: !!process.env.TAURI_DEBUG },
  resolve: { alias: { "@": resolve(__dirname, "src") } },
  // mathjax-full's components/version.js falls back to eval('require') when
  // PACKAGE_VERSION is undefined — blocked by the app CSP ('unsafe-eval').
  // Defining it selects the constant branch (keep in sync with the
  // mathjax-full version in package.json).
  define: { PACKAGE_VERSION: '"3.2.1"' },
});
