// Live tests: `*.live.test.ts` files call real APIs, so they cost money and
// need keys. `pnpm test:live` runs them; `pnpm test` leaves them out.
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

import { defineConfig } from "vitest/config";

import unit from "./vitest.config.mts";

const envFile = new URL(".env.local", import.meta.url);
const fromFile = existsSync(envFile)
  ? parseEnv(readFileSync(envFile, "utf8"))
  : {};
// As with `node --env-file`, a variable already set in the shell wins, so
// `ANTHROPIC_API_KEY= pnpm test:live` runs without the key.
const env = Object.fromEntries(
  Object.entries(fromFile).filter(([key]) => process.env[key] === undefined),
);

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
    env: { ...env, DATABASE_URL: "memory://" },
  },
});
