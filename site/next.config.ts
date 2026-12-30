import type { NextConfig } from "next";

// Static export only: every page is an HTML file in out/. The one function, api/used.ts, is not part of it.
// GitHub Pages serves the site under /compair/, so its workflow sets
// NEXT_PUBLIC_BASE_PATH=/compair; Vercel serves it at the root and leaves it unset.
const basePath = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").replace(/\/$/, "");

const config: NextConfig = {
  output: "export",
  basePath,
  assetPrefix: basePath || undefined,
  // /compare/ is written as compare/index.html, which every static host serves
  trailingSlash: true,
  images: { unoptimized: true },
  reactStrictMode: true,
  poweredByHeader: false,
  agentRules: false, // the dev server writes no extra files into the repository
  experimental: { agentUpgrade: false },
};

export default config;
