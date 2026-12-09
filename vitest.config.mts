import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const fromRoot = (path: string) =>
  fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  test: {
    // The public site runs its own tests, and live tests call real APIs, so
    // only `pnpm test:live` runs them.
    exclude: ["**/node_modules/**", "site/**", "**/*.live.test.ts"],
    // Each test file gets its own embedded database, held in memory.
    env: { DATABASE_URL: "memory://" },
  },
  resolve: {
    alias: {
      "@/": fromRoot("./src/"),
      // Tests render Server Components outside Next.js, so use the no-op
      // build that `server-only` ships for the server.
      "server-only": fromRoot("./node_modules/server-only/empty.js"),
    },
  },
});
