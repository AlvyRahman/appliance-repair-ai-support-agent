import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  agentRules: false,
  allowedDevOrigins: ["127.0.0.1"],
  experimental: {
    optimizePackageImports: ["@chakra-ui/react"],
    agentUpgrade: false,
  },
};

export default nextConfig;
