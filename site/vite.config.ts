import { defineConfig } from "vite";

// Absolute URL of the deployed page, used only for the link-preview tags
// (og:image needs an absolute URL). Set SITE_URL when building for another host,
// e.g. SITE_URL=https://leo-zh9.github.io/datum/ npm run build
const SITE_URL = (process.env.SITE_URL ?? "https://datum-diff.vercel.app/").replace(/\/?$/, "/");

// Relative base so the same build works under /datum/ on GitHub Pages, at the root
// of another static host, or anywhere else.
export default defineConfig({
  base: "./",
  build: { target: "es2022", chunkSizeWarningLimit: 800 },
  plugins: [
    {
      name: "site-url",
      transformIndexHtml: (html) => html.replaceAll("%SITE_URL%", SITE_URL),
    },
  ],
});
