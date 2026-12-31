// End-to-end tests: `*.e2e.ts` files build and start the app from a temporary
// copy of the repository. `pnpm test:e2e` runs them; `pnpm test` leaves them out.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["e2e/**/*.e2e.ts"] },
});
