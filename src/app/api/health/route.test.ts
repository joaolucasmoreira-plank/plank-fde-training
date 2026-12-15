import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { currentUser } from "@/lib/auth";
import { config } from "@/lib/config";
import { databaseReachable, query } from "@/lib/db";

import { GET } from "./route";
import { GetHealthResponse, UnavailableHealthResponse } from "./types";

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: vi.fn(async () => {}),
}));

// The real check runs on the in-memory database; a test can make it fail.
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return { ...actual, databaseReachable: vi.fn(actual.databaseReachable) };
});

vi.mock("@/lib/auth", () => ({ currentUser: vi.fn() }));
const ana = { email: "ana@example.com", name: "Ana", admin: false };

// Open the in-memory database before the first check: opening it can take
// longer than the check's 3 seconds while the whole suite runs at once.
beforeAll(() => query("select 1"));

beforeEach(() => {
  vi.mocked(currentUser).mockResolvedValue(null);
});

describe("/api/health", () => {
  it("answers 200 without the commit when no one is signed in", async () => {
    const response = await GET();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(GetHealthResponse.parse(await response.json())).toStrictEqual({
      status: "ok",
      database: "ok",
    });
  });

  it("answers 200 with the commit to a signed-in person", async () => {
    vi.mocked(currentUser).mockResolvedValue(ana);

    const response = await GET();

    expect(GetHealthResponse.parse(await response.json())).toEqual({
      status: "ok",
      commit: config.commit,
      database: "ok",
    });
  });

  it("answers 503 when the database doesn't answer", async () => {
    vi.mocked(databaseReachable).mockResolvedValueOnce(false);

    const response = await GET();

    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(
      UnavailableHealthResponse.parse(await response.json()),
    ).toStrictEqual({ status: "error", database: "unreachable" });
  });

  it("answers 503 with the commit to a signed-in person", async () => {
    vi.mocked(currentUser).mockResolvedValue(ana);
    vi.mocked(databaseReachable).mockResolvedValueOnce(false);

    const response = await GET();

    expect(response.status).toBe(503);
    expect(UnavailableHealthResponse.parse(await response.json())).toEqual({
      status: "error",
      commit: config.commit,
      database: "unreachable",
    });
  });
});
