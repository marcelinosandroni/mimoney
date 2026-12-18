import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // PPR + "use cache" + cacheLife. Ver SDD/NEXT.md §6
  cacheComponents: true,
  reactCompiler: true,
  // Next 16 dev rewrites the root AGENTS.md (a symlink to SDD/AGENTS.md) with
  // its own agent rules. SDD/ is the single source of truth here — never let
  // the framework edit it.
  agentRules: false,
  images: {
    remotePatterns: [{ protocol: "https", hostname: "**" }],
  },
};

export default nextConfig;
