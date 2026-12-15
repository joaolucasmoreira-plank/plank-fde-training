import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // PGlite loads its WebAssembly and data files from its own folder at
  // runtime, so load it from node_modules instead of bundling it.
  // Its pgvector extension loads vector.tar.gz from its folder the same way.
  serverExternalPackages: [
    "@electric-sql/pglite",
    "@electric-sql/pglite-pgvector",
  ],
  // src/lib/policies.ts reads these files at runtime, e.g. to 404 an unknown
  // /policies/<slug>, so ship them with those routes. The web chat's knowledge
  // tools (src/lib/knowledge-tools.ts) read the whole knowledge base.
  outputFileTracingIncludes: {
    "/policies": ["./content/knowledge/policies/*.md"],
    "/policies/*": ["./content/knowledge/policies/*.md"],
    "/api/chat": ["./content/knowledge/**/*.md"],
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
