import type { NextConfig } from "next";

const config: NextConfig = {
  // The container image is built with NEXT_OUTPUT=standalone; `npm run build && npm start` use the default.
  output: process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
  poweredByHeader: false,
  reactStrictMode: true,
  devIndicators: false,
  // Next can write an AGENTS.md into the project on every `next dev`; this repository documents itself.
  agentRules: false,
  experimental: { agentUpgrade: false },
  // Security headers, including the per-request Content-Security-Policy, are set in src/proxy.ts.
};

export default config;
