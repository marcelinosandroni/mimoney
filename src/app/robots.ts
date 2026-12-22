import type { MetadataRoute } from "next";

/**
 * MiMoney is a private finance app: every page requires a signed-in session
 * and shows one person's money. Nothing here should be indexed or crawled.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", disallow: "/" },
  };
}
