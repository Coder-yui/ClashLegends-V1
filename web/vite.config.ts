import { defineConfig } from "vite";
export default defineConfig({
  base: "/play/",
  // Keep stable vendor code and the shared card catalog cacheable across gameplay edits.
  build: {
    rollupOptions: {
      output: {
        onlyExplicitManualChunks: true,
        manualChunks(id) {
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return "react";
          if (id.endsWith("/three/build/three.core.js")) return "three-core";
          if (id.endsWith("/three/build/three.module.js")) return "three-webgl";
          if (id.endsWith("/preparation-data.json") || id.endsWith("/card_art.json") ||
              id.endsWith("/unit-bar-styles.json")) return "card-data";
        },
      },
    },
  },
  server: { proxy: { "/api": { target: "http://127.0.0.1:4317", ws: true } } },
});
