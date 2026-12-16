import { defineConfig } from "vite";

// Relative base so the same build works at a user page, a project page
// (https://<user>.github.io/<repo>/) or any other static host.
export default defineConfig({
  base: "./",
  build: { target: "es2022", chunkSizeWarningLimit: 800 },
});
