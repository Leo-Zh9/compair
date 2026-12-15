import path from "node:path";
import type { NextConfig } from "next";

const root = path.join(import.meta.dirname, "../..");

const config: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: root,
  turbopack: { root },
  transpilePackages: ["@datum/db"],
  serverExternalPackages: ["pg", "minio"],
  poweredByHeader: false,
  devIndicators: false,
  // Keep next dev from writing extra markdown files into the app directory.
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default config;
