import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";

import { GET, POST } from "./route";
import {
  GetRequestsResponse,
  InvalidRequestResponse,
  PostRequestsResponse,
  RejectedRequestResponse,
} from "./types";

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: vi.fn(async () => {}),
}));

const url = "http://localhost/api/requests";

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

const valid = {
  title: " Badge printer out of labels ",
  details: "The printer at reception reports a feed error.",
  team: "it",
  priority: "high",
};

beforeEach(async () => {
  await query("truncate requests");
});

describe("/api/requests", () => {
  it("POST saves a valid request and answers 201 with it", async () => {
    const response = await post(valid);

    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { request } = PostRequestsResponse.parse(await response.json());
    expect(request).toMatchObject({
      title: "Badge printer out of labels",
      details: valid.details,
      team: "it",
      priority: "high",
      status: "open",
    });
  });

  it("POST defaults the team and priority and ignores extra fields", async () => {
    const response = await post({
      title: "Refund for order 4411",
      details: "Charged twice.",
      status: "done",
      id: "forged",
    });

    expect(response.status).toBe(201);
    const { request } = PostRequestsResponse.parse(await response.json());
    expect(request).toMatchObject({
      team: "operations",
      priority: "normal",
      status: "open",
    });
    expect(request.id).not.toBe("forged");
  });

  it("GET returns every request, newest first", async () => {
    await post({ ...valid, title: "First" });
    await post({ ...valid, title: "Second" });

    const response = await GET(new Request(`${url}?page=2`));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { requests } = GetRequestsResponse.parse(await response.json());
    expect(requests.map((request) => request.title)).toEqual([
      "Second",
      "First",
    ]);
  });

  it("GET returns an empty list when there are no requests", async () => {
    const response = await GET(new Request(url));

    expect(GetRequestsResponse.parse(await response.json())).toEqual({
      requests: [],
    });
  });

  it("POST answers 400 naming each bad field, and saves nothing", async () => {
    const response = await post({ title: "  ", team: "marketing" });

    expect(response.status).toBe(400);
    const body = InvalidRequestResponse.parse(await response.json());
    expect(body.error).toBe("Invalid request");
    expect(body.issues).toEqual([
      { path: ["title"], message: "Enter a title." },
      { path: ["details"], message: "Describe what you need." },
      { path: ["team"], message: "Choose a team." },
    ]);
    expect(Object.keys(body.issues[0])).toEqual(["path", "message"]);

    const list = await GET(new Request(url));
    expect(GetRequestsResponse.parse(await list.json()).requests).toEqual([]);
  });

  it("POST answers 400 to a null character, which Postgres can't store, and saves nothing", async () => {
    const response = await post({ ...valid, title: "Badge\u0000printer" });

    expect(response.status).toBe(400);
    const body = InvalidRequestResponse.parse(await response.json());
    expect(body.issues).toEqual([
      { path: ["title"], message: "Remove the null character." },
    ]);

    const list = await GET(new Request(url));
    expect(GetRequestsResponse.parse(await list.json()).requests).toEqual([]);
  });

  it("POST answers 400 to malformed JSON", async () => {
    const response = await post("{");

    expect(response.status).toBe(400);
    const body = InvalidRequestResponse.parse(await response.json());
    expect(body.issues).toEqual([
      { path: [], message: "Body must be valid JSON" },
    ]);
  });

  it("POST answers 400 to a body that isn't an object", async () => {
    const response = await post("null");

    expect(response.status).toBe(400);
    InvalidRequestResponse.parse(await response.json());
  });

  it("POST answers 415 unless the body is sent as JSON", async () => {
    const response = await post(valid, { "Content-Type": "text/plain" });

    expect(response.status).toBe(415);
    expect(RejectedRequestResponse.parse(await response.json())).toEqual({
      error: "Content-Type must be application/json",
    });
  });

  it("POST accepts a JSON content type with a charset", async () => {
    const response = await post(valid, {
      "Content-Type": "application/json; charset=utf-8",
    });

    expect(response.status).toBe(201);
  });

  it("POST answers 413 to a body over 16 KB", async () => {
    const response = await post({ ...valid, details: "a".repeat(17_000) });

    expect(response.status).toBe(413);
    expect(RejectedRequestResponse.parse(await response.json())).toEqual({
      error: "Body is too large",
    });
  });
});
