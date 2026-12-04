import type { MetadataRoute } from "next";

import { config } from "@/lib/config";

// Only production is open to search engines; previews and local builds
// are blocked so their URLs don't end up in search results.
export default function robots(): MetadataRoute.Robots {
  if (config.environment !== "production") {
    return { rules: { userAgent: "*", disallow: "/" } };
  }
  return { rules: { userAgent: "*", allow: "/", disallow: "/api/" } };
}
