import { beforeEach, describe, expect, it, vi } from "vitest";

import { visitorId } from "./visitor";
import { isVisitorId, VISITOR_COOKIE } from "./visitor-cookie";

const cookie = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "visitor" && cookie.value !== undefined
        ? { name, value: cookie.value }
        : undefined,
  }),
}));

const id = "0b9c5f0e-4c1a-4f3e-9a51-6f2d8e7b1c2d";

beforeEach(() => {
  cookie.value = undefined;
});

describe("visitorId", () => {
  it("returns the visitor cookie's id", async () => {
    cookie.value = id;
    expect(await visitorId()).toBe(id);
  });

  it("returns undefined without the cookie, as for an API call", async () => {
    expect(await visitorId()).toBeUndefined();
  });

  it.each(["", "anonymous", `${id}x`, id.toUpperCase()])(
    "returns undefined when the cookie holds %j, not an id",
    async (value) => {
      cookie.value = value;
      expect(await visitorId()).toBeUndefined();
    },
  );
});

describe("isVisitorId", () => {
  it("accepts a lowercase UUID only", () => {
    expect(VISITOR_COOKIE).toBe("visitor");
    expect(isVisitorId(id)).toBe(true);
    expect(isVisitorId(undefined)).toBe(false);
    expect(isVisitorId("not-an-id")).toBe(false);
  });
});
