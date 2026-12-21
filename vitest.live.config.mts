// Live tests: `*.live.test.ts` files call real APIs, so they cost money and
// need keys. `pnpm test:live` runs them; `pnpm test` leaves them out.
import { defineConfig } from "vitest/config";

import unit from "./vitest.config.mts";

export default defineConfig({
  // The same `@/` and `server-only` aliases as the unit tests. Only these:
  // merging the whole config would bring along its exclude of live files.
  resolve: unit.resolve,
  test: {
    include: ["src/**/*.live.test.ts"],
    testTimeout: 3 * 60 * 1000,
    // Show what each live call cost, even when the test passes.
    silent: false,
    // Never the real database, whatever .env.local says.
    // `pnpm test:live` loads .env.local with Node's --env-file flag.
    env: { DATABASE_URL: "memory://" },
  },
});
