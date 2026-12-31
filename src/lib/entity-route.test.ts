import { beforeEach, describe, expect, it, vi } from "vitest";

import { currentUser, type User } from "@/lib/auth";
import { query } from "@/lib/db";
import { asOwner } from "@/lib/test-database";
import { suppliersEntity } from "@/lib/fixtures/entity";
import type { Entity } from "@/lib/entity";
import { getRecords, postRecord } from "@/lib/entity-route";
import { takeRateLimit } from "@/lib/rate-limit";

vi.mock("@/lib/auth", () => ({ currentUser: vi.fn() }));
// The database makes this entity's table, as it makes the real ones'.
vi.mock("@/lib/entities", async () => {
  const { suppliersEntity } = await import("@/lib/fixtures/entity");
  return { entities: [suppliersEntity] };
});
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: vi.fn(async () => {}),
}));
vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return { ...actual, takeRateLimit: vi.fn(actual.takeRateLimit) };
});

const admin: User = {
  email: "ana@example.com",
  name: "Ana",
  level: "admin",
};
const forAll: Entity = { ...suppliersEntity, access: "user" };

const post = (body: string, headers = { "Content-Type": "application/json" }) =>
  new Request("http://localhost/api/admin/suppliers", {
    method: "POST",
    headers,
    body,
  });
const valid = JSON.stringify({ name: "Acme" });

const listing = new Request("http://localhost/api/suppliers");

beforeEach(async () => {
  vi.mocked(takeRateLimit).mockClear();
  await asOwner("truncate suppliers, rate_limits");
  vi.mocked(currentUser).mockResolvedValue(admin);
});

describe("an entity's API", () => {
  it("saves a record and lists it", async () => {
    const response = await postRecord(suppliersEntity, post(valid));

    expect(response.status).toBe(201);
    const { record } = await response.json();
    expect(record).toEqual({
      id: expect.any(String),
      createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/),
      name: "Acme",
      email: null,
      phone: null,
      paymentTerms: "Net 30",
      notes: null,
    });
    const listed = await getRecords(suppliersEntity, listing);
    expect(listed.status).toBe(200);
    expect(listed.headers.get("cache-control")).toBe("no-store");
    expect(await listed.json()).toEqual({ records: [record] });
  });

  it.each([
    ["signed out", null, 401],
    ["not an admin", { ...admin, level: "agent" as const }, 403],
  ])("refuses someone %s, and saves nothing", async (_, user, status) => {
    vi.mocked(currentUser).mockResolvedValue(user);
    for (const response of [
      await getRecords(suppliersEntity, listing),
      await postRecord(suppliersEntity, post(valid)),
    ]) {
      expect(response.status).toBe(status);
    }
    expect(await query("select from suppliers")).toEqual([]);
  });

  it("is read by viewers and added to by agents when its access is user", async () => {
    vi.mocked(currentUser).mockResolvedValue({ ...admin, level: "viewer" });
    expect((await getRecords(forAll, listing)).status).toBe(200);
    expect((await postRecord(forAll, post(valid))).status).toBe(403);
    vi.mocked(currentUser).mockResolvedValue({ ...admin, level: "agent" });
    expect((await postRecord(forAll, post(valid))).status).toBe(201);
    vi.mocked(currentUser).mockResolvedValue(null);
    expect((await postRecord(forAll, post(valid))).status).toBe(401);
  });

  it.each([
    ["{}", "name", "Enter the name."],
    ['{"name":"A","email":"x"}', "email", "Enter a valid email address."],
    [
      '{"name":"A","paymentTerms":"Net 45"}',
      "paymentTerms",
      "Choose the payment terms.",
    ],
  ])("answers 400 to %s and names the field", async (body, field, message) => {
    const response = await postRecord(suppliersEntity, post(body));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Invalid request",
      issues: [{ path: [field], message }],
    });
    expect(takeRateLimit).not.toHaveBeenCalled();
  });

  it("answers 400, 413 and 415 to a body it can't read, and takes the largest valid one", async () => {
    const statusOf = async (request: Request) =>
      (await postRecord(suppliersEntity, request)).status;
    expect(await statusOf(post("{"))).toBe(400);
    expect(await statusOf(post(valid, { "Content-Type": "text/plain" }))).toBe(
      415,
    );
    expect(await statusOf(post(`${" ".repeat(20_000)}${valid}`))).toBe(413);
    const notes = "\\u00e9".repeat(2_000);
    expect(await statusOf(post(`{"name":"A","notes":"${notes}"}`))).toBe(201);
  });

  it("answers 429 over the limit, and 503 when the database doesn't answer", async () => {
    vi.mocked(takeRateLimit).mockResolvedValueOnce({
      allowed: false,
      retryAfter: 90,
    });
    const limited = await postRecord(suppliersEntity, post(valid));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("90");

    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    vi.mocked(takeRateLimit).mockRejectedValueOnce(
      Object.assign(new Error("secret host"), { code: "ECONNREFUSED" }),
    );
    const down = await postRecord(suppliersEntity, post(valid));
    expect(down.status).toBe(503);
    expect(await down.json()).toEqual({ error: "The database didn't answer" });
    expect(await query("select from suppliers")).toEqual([]);
  });
});
