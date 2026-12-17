import { describe, expect, it } from "vitest";

import { isGuardedPath, safeNext, signInUrl } from "./auth-paths";

describe("isGuardedPath", () => {
  it.each([
    "/chat",
    "/dashboards",
    "/dashboards/x",
    "/requests",
    "/requests/new",
    "/requests/1/edit",
    "/admin",
    "/admin/settings",
    "/settings",
    "/voice",
    "/knowledge",
    "/knowledge/faq/refunds",
  ])("guards %s", (path) => {
    expect(isGuardedPath(path)).toBe(true);
  });

  it.each([
    "/",
    "/policies",
    "/sign-in",
    "/requestsx",
    "/chatter",
    "/dashboardsx",
    "/api/generate",
    "/api/chat",
    "/administer",
    "/knowledgeable",
    "/settingsx",
    "/voicex",
    "/api/requests",
  ])("leaves %s open", (path) => {
    expect(isGuardedPath(path)).toBe(false);
  });
});

describe("safeNext", () => {
  it.each(["/requests/new", "/requests/1?x=1#top", "/"])("keeps %s", (path) => {
    expect(safeNext(path)).toBe(path);
  });

  it.each([
    undefined,
    null,
    "",
    "requests",
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "/\n/evil.example",
  ])("falls back to /requests for %j", (value) => {
    expect(safeNext(value)).toBe("/requests");
  });

  it("takes another fallback", () => {
    expect(safeNext("//evil.example", "/")).toBe("/");
  });
});

describe("signInUrl", () => {
  it("opens sign-in with the path to come back to", () => {
    expect(signInUrl("/requests/1/edit?x=1")).toBe(
      "/sign-in?next=%2Frequests%2F1%2Fedit%3Fx%3D1",
    );
  });

  it("never points back off the site", () => {
    expect(signInUrl("//evil.example")).toBe("/sign-in?next=%2Frequests");
  });
});
