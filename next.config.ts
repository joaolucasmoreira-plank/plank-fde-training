import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // src/lib/policies.ts reads these files at runtime, e.g. to 404 an unknown
  // /policies/<slug>, so ship them with those routes.
  outputFileTracingIncludes: {
    "/policies": ["./content/policies/**/*.md"],
    "/policies/*": ["./content/policies/**/*.md"],
  },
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
