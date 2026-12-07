import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { config, proxy } from "./proxy";
import { policySlugs } from "@/lib/policy-slugs";

const visit = (path: string) =>
  proxy(new NextRequest(new URL(path, "http://localhost")));

describe("proxy", () => {
  it("only runs on policy pages", () => {
    expect(config.matcher).toBe("/policies/:slug");
  });

  it("lets every policy through", () => {
    for (const slug of policySlugs) {
      const response = visit(`/policies/${slug}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("x-middleware-rewrite")).toBeNull();
    }
  });

  it("answers an unknown policy with a 404", () => {
    for (const path of [
      "/policies/nope",
      "/policies/..%2Fpackage",
      "/policies/%E0%A4%A",
    ]) {
      const response = visit(path);
      expect(response.status).toBe(404);
      expect(response.headers.get("x-middleware-rewrite")).toContain(
        "/_not-found",
      );
    }
  });
});
