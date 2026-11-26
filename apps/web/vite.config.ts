import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Absolute base: the app has real routes (/app/demo, /app/verify, ...) and is served from a site root,
// with every unknown path rewritten to index.html (vercel.json).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: "/",
  build: { target: "es2022", sourcemap: false, chunkSizeWarningLimit: 900 },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});
