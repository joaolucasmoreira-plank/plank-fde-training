import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const url = "http://localhost:3000/api/inngest";
const context = { params: Promise.resolve({}) };

// Loads the route afresh, so the client reads the settings a test stubs.
async function loadRoute() {
  vi.resetModules();
  return import("./route");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("GET /api/inngest", () => {
  it("describes the app in development mode, with every function it serves", async () => {
    vi.stubEnv("VERCEL_ENV", "");
    const { GET } = await loadRoute();
    const { functions } = await import("@/inngest/functions");

    const response = await GET(new NextRequest(url), context);

    expect(response.status).toBe(200);
    const body = await response.json();
    // delete-old-data, document-approval, its onFailure handler, which runs
    // as its own function, reconcile-tickets, reminders, sync-tickets and watch.
    expect(functions.map((fn) => fn.id())).toEqual([
      "delete-old-data",
      "document-approval",
      "reconcile-tickets",
      "reminders",
      "sync-tickets",
      "watch",
    ]);
    expect(body).toMatchObject({ mode: "dev", function_count: 7 });
  });
});

describe("POST /api/inngest on Vercel", () => {
  it("refuses every call without a signing key", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("INNGEST_SIGNING_KEY", "");
    const { POST } = await loadRoute();

    const response = await POST(
      new NextRequest(`${url}?fnId=workbot-any&stepId=step`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ event: {}, events: [], steps: {}, ctx: {} }),
      }),
      context,
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ code: "internal_server_error" });
  });

  it("refuses a call with a wrong signature", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv(
      "INNGEST_SIGNING_KEY",
      "signkey-test-00112233445566778899aabbccddeeff",
    );
    const { POST } = await loadRoute();

    const response = await POST(
      new NextRequest(`${url}?fnId=workbot-any&stepId=step`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-inngest-signature": `t=${Math.floor(Date.now() / 1000)}&s=forged`,
        },
        body: JSON.stringify({ event: {}, events: [], steps: {}, ctx: {} }),
      }),
      context,
    );

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ message: "Unauthorized" });
  });
});

describe("PUT /api/inngest on Vercel", () => {
  it("refuses an unsigned sync, without calling Inngest", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv(
      "INNGEST_SIGNING_KEY",
      "signkey-test-00112233445566778899aabbccddeeff",
    );
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const { PUT } = await loadRoute();

    const response = await PUT(
      new NextRequest(url, { method: "PUT" }),
      context,
    );

    expect(response.status).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
  });
});
