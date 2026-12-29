import path from "node:path";
import type { NextConfig } from "next";

const root = path.join(import.meta.dirname, "../..");

const config: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: root,
  turbopack: { root },
  transpilePackages: ["@compair/db"],
  serverExternalPackages: ["pg", "minio"],
  poweredByHeader: false,
  devIndicators: false,
  // Stop next dev from writing extra files into the app.
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default config;
