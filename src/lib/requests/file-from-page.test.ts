import { describe, expect, it, vi } from "vitest";

import { fileFromPage, filing } from "./file-from-page";

const valid = {
  title: " Onboard Northwind Supplies ",
  details: "Bank details and tax ID attached.",
  team: "finance",
  priority: "normal",
};

const id = "5b1f6a52-8c1e-4d3c-9d1c-2f1c6c4b7a10";

function answer(status: number, body: unknown, headers?: HeadersInit) {
  return vi.fn<typeof fetch>(async () =>
    Response.json(body, { status, headers }),
  );
}

describe("fileFromPage", () => {
  it("starts as filing, in the Alert's info tone", () => {
    expect(filing).toEqual({
      status: "filing",
      tone: "info",
      message: "Filing the request…",
      link: null,
      errors: {},
    });
  });

  it("posts the parsed values to /api/requests as JSON", async () => {
    const post = answer(201, {
      request: {
        ...valid,
        title: "Onboard Northwind Supplies",
        id,
        status: "open",
        createdAt: "2026-12-11T17:00:00.000Z",
      },
    });

    await fileFromPage(
      { ...valid, status: "done", id: "forged" },
      "WorkBot",
      post,
    );

    expect(post).toHaveBeenCalledWith("/api/requests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Onboard Northwind Supplies",
        details: valid.details,
        team: "finance",
        priority: "normal",
      }),
    });
  });

  it("says it's filed, with the new request's title and page", async () => {
    const post = answer(201, {
      request: {
        ...valid,
        title: "Onboard Northwind Supplies",
        id,
        status: "open",
        createdAt: "2026-12-11T17:00:00.000Z",
      },
    });

    expect(await fileFromPage(valid, "WorkBot", post)).toEqual({
      status: "filed",
      tone: "success",
      message: "Filed: Onboard Northwind Supplies",
      link: `/requests/${id}`,
      errors: {},
    });
  });

  it("gives each invalid field its error, without calling the API", async () => {
    const post = answer(201, {});

    expect(
      await fileFromPage({ title: " ", details: 42, team: 7 }, "WorkBot", post),
    ).toEqual({
      status: "failed",
      tone: "danger",
      message:
        "The request wasn't filed. Enter a title. Describe what you need. Choose a team.",
      link: null,
      errors: {
        title: "Enter a title.",
        details: "Describe what you need.",
        team: "Choose a team.",
      },
    });
    expect(post).not.toHaveBeenCalled();
  });

  it.each([null, "a form", 7])(
    "refuses params that aren't an object (%j), without calling the API",
    async (params) => {
      const post = answer(201, {});

      expect(await fileFromPage(params, "WorkBot", post)).toMatchObject({
        status: "failed",
      });
      expect(post).not.toHaveBeenCalled();
    },
  );

  it("shows the API's own field errors from a 400", async () => {
    const post = answer(400, {
      error: "Invalid request",
      issues: [{ path: ["title"], message: "Remove the null character." }],
    });

    expect(await fileFromPage(valid, "WorkBot", post)).toMatchObject({
      status: "failed",
      errors: { title: "Remove the null character." },
    });
  });

  it("says the request wasn't filed when a 400 names no field", async () => {
    const post = answer(400, { error: "Invalid JSON" });

    expect(await fileFromPage(valid, "WorkBot", post)).toMatchObject({
      status: "failed",
      message: "The request wasn't filed. Check the values and try again.",
      errors: {},
    });
  });

  it("asks to sign in again on a 401", async () => {
    const post = answer(401, { error: "Sign in first" });

    expect(await fileFromPage(valid, "WorkBot", post)).toEqual({
      status: "failed",
      tone: "danger",
      message: "Your session ended. Sign in again to file requests.",
      link: null,
      errors: {},
    });
  });

  it("says how long to wait on a 429, from Retry-After", async () => {
    const post = answer(
      429,
      { error: "Too many requests" },
      { "Retry-After": "240" },
    );

    expect(await fileFromPage(valid, "WorkBot", post)).toMatchObject({
      status: "failed",
      message: "You've filed too many requests. Try again in 4 minutes.",
    });
  });

  it("says it can't save on a 503", async () => {
    const post = answer(503, { error: "The database didn't answer" });

    expect(await fileFromPage(valid, "WorkBot", post)).toMatchObject({
      status: "failed",
      message: "WorkBot can't save right now. Try again.",
    });
  });

  it("says WorkBot couldn't be reached when the request never gets an answer", async () => {
    const post = vi.fn<typeof fetch>(async () => {
      throw new TypeError("Failed to fetch");
    });

    expect(await fileFromPage(valid, "WorkBot", post)).toMatchObject({
      status: "failed",
      message:
        "WorkBot couldn't be reached. Check your connection and try again.",
    });
  });

  it.each([
    [500, { error: "Internal" }],
    [201, { request: { id: "not-a-uuid" } }],
  ])(
    "says it couldn't file on an answer it doesn't expect (%i)",
    async (status, body) => {
      expect(
        await fileFromPage(valid, "WorkBot", answer(status, body)),
      ).toMatchObject({
        status: "failed",
        link: null,
        message: "WorkBot couldn't file the request. Try again.",
      });
    },
  );

  it("says it couldn't file when the answer isn't JSON", async () => {
    const post = vi.fn<typeof fetch>(
      async () => new Response("<html>", { status: 502 }),
    );

    expect(await fileFromPage(valid, "WorkBot", post)).toMatchObject({
      message: "WorkBot couldn't file the request. Try again.",
    });
  });
});
