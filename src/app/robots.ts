import type { MetadataRoute } from "next";

import { config } from "@/lib/config";

// Only production is open to crawlers. robots.txt only stops crawling, not
// listing: preview URLs stay out of search results because Vercel serves them
// behind its login with an `X-Robots-Tag: noindex` header.
export default function robots(): MetadataRoute.Robots {
  if (config.environment !== "production") {
    return { rules: { userAgent: "*", disallow: "/" } };
  }
  return { rules: { userAgent: "*", allow: "/", disallow: "/api/" } };
}
