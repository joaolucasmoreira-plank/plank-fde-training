import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    // pnpm installs every package of the workspace in the root node_modules,
    // so the site's dependencies are symlinks into ../node_modules. This lets
    // Turbopack follow them out of its root, set below.
    turbopackAdditionalRoots: {
      workspace: { path: "../node_modules" },
    },
  },
  // Every path answers with these, so no other site can frame the app.
  // Only frame-ancestors: a full content security policy needs its own ticket.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
  turbopack: {
    // Turbopack takes the folder with the lockfile, the repository root, as
    // its root by default, and then compiles the WorkBot app's src/proxy.ts
    // into this site. Rooting it here keeps the two apps apart.
    root: import.meta.dirname,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
