// vite.config.ts — build 1 file HTML duy nhất (vite-plugin-singlefile:
// mọi JS/CSS inline, không CDN, không fetch ngoài) — theo ke-hoach-app.md §4.1.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig({
  plugins: [react(), viteSingleFile()],
  build: { target: "es2020" },
  server: {
    // Cho phép Vite đọc shared/ (ngoài root apps/vision-ui) ở chế độ dev.
    fs: { allow: ["..", "../.."] },
  },
});
