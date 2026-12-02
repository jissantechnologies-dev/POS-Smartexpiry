import { defineConfig, defaultClientConditions } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    // Use workspace packages' TypeScript source directly (no build step for @smartexpiry/shared).
    conditions: ["source", ...defaultClientConditions],
  },
  server: {
    // Same origin as the API in development, so the SameSite=Strict refresh cookie is sent.
    proxy: { "/api": { target: process.env.API_PROXY ?? "http://127.0.0.1:3000", changeOrigin: false } },
  },
});
