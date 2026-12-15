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
});
