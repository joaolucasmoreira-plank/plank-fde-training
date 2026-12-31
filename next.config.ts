import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // Written into the code, so `next start` serves the customer that was built,
  // whatever CUSTOMER says by then. Empty is the default in src/lib/config.ts.
  env: { CUSTOMER: process.env.CUSTOMER ?? "" },
  partialPrefetching: true,
  // `next dev` prints what each Server Action gets, which can be a GitHub token.
  logging: { serverFunctions: false },
  // PGlite loads its WebAssembly and data files from its own folder at
  // runtime, so load it from node_modules instead of bundling it.
  // Its pgvector extension loads vector.tar.gz from its folder the same way.
  // ffmpeg-static's binary sits next to its index.js, which finds it by its
  // own folder, so it too loads from node_modules.
  serverExternalPackages: [
    "@electric-sql/pglite",
    "@electric-sql/pglite-pgvector",
    "ffmpeg-static",
  ],
  // A request's page reads recordings of up to 4 MB (src/lib/recording-size.ts)
  // through a Server Action, which takes 1 MB by default. 5 MB leaves room for
  // the form's other bytes; Vercel refuses any body over 4.5 MB anyway.
  experimental: {
    serverActions: { bodySizeLimit: "5mb" },
  },
  // src/lib/policies.ts reads these files at runtime, e.g. to 404 an unknown
  // /policies/<slug>, so ship them with those routes. The web chat's knowledge
  // tools (src/lib/knowledge-tools.ts) and the /knowledge pages read the
  // whole knowledge base.
  outputFileTracingIncludes: {
    // src/lib/customer.ts and src/lib/rules.ts read these.
    "/*": ["./content/customers/*", "./content/rules.rules"],
    "/policies": ["./content/knowledge/policies/*.md"],
    "/policies/*": ["./content/knowledge/policies/*.md"],
    "/api/chat": ["./content/knowledge/**/*.md"],
    "/knowledge": ["./content/knowledge/**/*.md"],
    "/knowledge/**": ["./content/knowledge/**/*.md"],
    // The files src/lib/scoreboard.ts reads.
    "/admin/evals": [
      "./content/eval/scoreboard.jsonl",
      "./content/eval/fleet.json",
      "./docs/frameworks.md",
    ],
    // Attaching a recording runs ffmpeg, which tracing can't see.
    "/requests/*": ["./node_modules/ffmpeg-static/ffmpeg"],
    // So does transcribing a voice line clip.
    "/api/transcribe": ["./node_modules/ffmpeg-static/ffmpeg"],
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
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
