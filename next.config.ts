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
  // Applied to EVERY route, including `/api/*` (which the proxy matcher skips).
  // The proxy sets the same headers on page routes; keeping them here too means
  // an API response can never ship without the hardening baseline.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
    ];
  },
};

export default nextConfig;
