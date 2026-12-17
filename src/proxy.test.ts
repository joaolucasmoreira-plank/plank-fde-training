import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";

import { policySlugs } from "@/lib/policy-slugs";
import { isVisitorId } from "@/lib/visitor-cookie";

import { config, proxy } from "./proxy";

const visitorId = "0b9c5f0e-4c1a-4f3e-9a51-6f2d8e7b1c2d";

const visit = (path: string, headers?: HeadersInit) =>
  proxy(new NextRequest(new URL(path, "http://localhost"), { headers }));

/** The visitor id the proxy hands the page, from the rewritten request. */
const forwardedVisitor = (response: Response) =>
  /visitor=([^;]+)/.exec(
    response.headers.get("x-middleware-request-cookie") ?? "",
  )?.[1];

describe("proxy", () => {
  it.each(["/", "/requests", "/requests/new", "/policies/leave", "/admin"])(
    "runs on %s",
    (url) => {
      expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
    },
  );

  it.each([
    "/api/health",
    "/api/requests",
    "/_next/static/chunk.js",
    "/_next/image",
    "/favicon.ico",
    "/icon.svg",
    "/robots.txt",
  ])("skips %s", (url) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false);
  });

  describe("the visitor cookie", () => {
    it("gives a new visitor a random id, for a year", () => {
      const response = visit("/policies");
      const cookie = response.cookies.get("visitor");

      expect(isVisitorId(cookie?.value)).toBe(true);
      expect(cookie).toMatchObject({
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge: 60 * 60 * 24 * 365,
      });
      // The page this request renders already sees the same id.
      expect(forwardedVisitor(response)).toBe(cookie?.value);
    });

    it("gives each new visitor a different id", () => {
      const first = visit("/").cookies.get("visitor")?.value;
      const second = visit("/").cookies.get("visitor")?.value;

      expect(first).not.toBe(second);
    });

    it("keeps the id a visitor already has", () => {
      const response = visit("/policies", { cookie: `visitor=${visitorId}` });

      expect(response.cookies.get("visitor")).toBeUndefined();
      expect(response.status).toBe(200);
    });

    it("replaces a cookie that isn't a random id", () => {
      const response = visit("/policies", {
        cookie: "visitor=jane@example.com",
      });

      expect(isVisitorId(response.cookies.get("visitor")?.value)).toBe(true);
    });

    it("is secure over https", () => {
      const response = proxy(
        new NextRequest(new URL("https://workbot.example/requests")),
      );

      expect(response.cookies.get("visitor")?.secure).toBe(true);
    });
  });

  describe("signing in", () => {
    const session = { cookie: "__Secure-neon-auth.session_token=abc" };

    it.each([
      ["/requests", "/requests"],
      ["/requests/new", "/requests/new"],
      ["/requests/1/edit?x=1", "/requests/1/edit?x=1"],
      ["/admin", "/admin"],
      ["/admin/settings", "/admin/settings"],
      ["/settings", "/settings"],
      ["/knowledge", "/knowledge"],
      ["/knowledge/it/laptop-setup", "/knowledge/it/laptop-setup"],
    ])("sends %s to sign in first, then back", (path, next) => {
      const response = visit(path);

      expect(response.status).toBe(307);
      const location = new URL(response.headers.get("location") ?? "");
      expect(location.pathname).toBe("/sign-in");
      expect(location.searchParams.get("next")).toBe(next);
    });

    it("still gives a new visitor their cookie on the way", () => {
      const response = visit("/requests");

      expect(isVisitorId(response.cookies.get("visitor")?.value)).toBe(true);
    });

    it("lets a visit with a session cookie through, for the page to check", () => {
      const response = visit("/requests", session);

      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
    });

    it("leaves pages anyone may see, and look-alike paths, alone", () => {
      for (const path of [
        "/",
        "/policies",
        "/sign-in",
        "/requestsx",
        "/administer",
      ]) {
        expect(visit(path).status).toBe(200);
      }
    });

    it("lets a Server Action's POST through, for the action to check", () => {
      const response = proxy(
        new NextRequest(new URL("/requests/new", "http://localhost"), {
          method: "POST",
        }),
      );

      expect(response.status).toBe(200);
    });
  });

  describe("policy pages", () => {
    it("lets every policy through", () => {
      for (const slug of policySlugs) {
        const response = visit(`/policies/${slug}`);
        expect(response.status).toBe(200);
        expect(response.headers.get("x-middleware-rewrite")).toBeNull();
      }
    });

    it("answers an unknown policy with a 404, and still sets the cookie", () => {
      for (const path of [
        "/policies/nope",
        "/policies/laptop-setup",
        "/policies/..%2Fpackage",
        "/policies/%E0%A4%A",
      ]) {
        const response = visit(path);
        expect(response.status).toBe(404);
        expect(response.headers.get("x-middleware-rewrite")).toContain(
          "/_not-found",
        );
        expect(isVisitorId(response.cookies.get("visitor")?.value)).toBe(true);
      }
    });

    it("leaves the policy list and deeper paths alone", () => {
      expect(visit("/policies").status).toBe(200);
      expect(visit("/policies/leave/extra").status).toBe(200);
    });
  });
});
