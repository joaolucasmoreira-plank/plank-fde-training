import { describe, expect, it } from "vitest";

import workbot from "../next.config";
import site from "../site/next.config";

const expected = [
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

describe.each([
  ["the WorkBot app", workbot],
  ["the public site", site],
])("%s", (_name, config) => {
  it("sends the 3 security headers on every path", async () => {
    expect(await config.headers?.()).toEqual([
      { source: "/:path*", headers: expected },
    ]);
  });
});
