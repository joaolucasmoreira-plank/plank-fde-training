import type { NextConfig } from "next";

// Proxy PostHog to the region in NEXT_PUBLIC_POSTHOG_HOST (us or eu).
const posthogApiHost = new URL(
  process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com",
).hostname;
const posthogAssetHost = posthogApiHost.replace(
  ".i.posthog.com",
  "-assets.i.posthog.com",
);

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // PGlite loads its WebAssembly and data files from its own folder at
  // runtime, so load it from node_modules instead of bundling it.
  serverExternalPackages: ["@electric-sql/pglite"],
  // src/lib/policies.ts reads these files at runtime, e.g. to 404 an unknown
  // /policies/<slug>, so ship them with those routes.
  outputFileTracingIncludes: {
    "/policies": ["./content/policies/**/*.md"],
    "/policies/*": ["./content/policies/**/*.md"],
  },
  async rewrites() {
    return [
      {
        source: "/ingest/static/:path*",
        destination: `https://${posthogAssetHost}/static/:path*`,
      },
      {
        source: "/ingest/array/:path*",
        destination: `https://${posthogAssetHost}/array/:path*`,
      },
      {
        source: "/ingest/:path*",
        destination: `https://${posthogApiHost}/:path*`,
      },
    ];
  },
  // PostHog's API paths end in a slash; don't let Next.js redirect them.
  skipTrailingSlashRedirect: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
