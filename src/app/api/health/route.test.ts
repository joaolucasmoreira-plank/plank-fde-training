import { describe, expect, it, vi } from "vitest";

import { config } from "@/lib/config";
import { databaseReachable } from "@/lib/db";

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

describe("/api/health", () => {
  it("answers 200 with the commit when the database answers", async () => {
    const response = await GET();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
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
    expect(UnavailableHealthResponse.parse(await response.json())).toEqual({
      status: "error",
      commit: config.commit,
      database: "unreachable",
    });
  });
});
