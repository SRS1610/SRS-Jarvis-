import type { NextConfig } from "next";

const config: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  reactStrictMode: true,
  devIndicators: false,
  // Next can write an AGENTS.md into the project on every `next dev`; this repository documents itself.
  agentRules: false,
  experimental: { agentUpgrade: false },
  // Security headers, including the per-request Content-Security-Policy, are set in src/proxy.ts.
};

export default config;
