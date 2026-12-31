import { beforeEach, expect, it, vi } from "vitest";

import { apiUser } from "./api-user";
import { currentUser, type User } from "./auth";
import * as db from "./db";
import { addService } from "./services";
import { asOwner } from "./test-database";

// src/lib/access.test.tsx checks the levels on every route.
vi.mock("./auth", () => ({ currentUser: vi.fn() }));

const ana: User = { email: "ana@example.com", name: "Ana", level: "admin" };

beforeEach(async () => {
  await asOwner("truncate services cascade");
  vi.mocked(currentUser).mockReset().mockResolvedValue(ana);
});

const call = (headers: Record<string, string> = {}) =>
  apiUser(new Request("http://localhost/api/x", { headers }), "agent");

const answer = async (headers: Record<string, string>) => {
  const called = await call(headers);
  if (called.ok) throw new Error("It was let in.");
  const { status } = called.response;
  return [status, await called.response.json()];
};

it("gives a signed-in person's email, and ignores the person header", async () => {
  expect(await call({ "X-WorkBot-User": "bo@example.com" })).toEqual({
    ok: true,
    caller: {
      id: ana.email,
      person: ana.email,
      asker: ana.email,
      level: "admin",
    },
  });
});

it("gives a service's name, with the person it says it calls for", async () => {
  const key = await addService(
    { name: "Intake", level: "agent" },
    7,
    "terminal",
  );
  const Authorization = `Bearer ${key}`;
  const service = { id: "service:Intake", level: "agent" };

  expect(await call({ Authorization })).toEqual({
    ok: true,
    caller: { ...service, person: "service:Intake" },
  });
  expect(
    await call({ Authorization, "X-WorkBot-User": "Bo@Example.com" }),
  ).toEqual({
    ok: true,
    caller: { ...service, person: "service:Intake - bo@example.com" },
  });
  expect(await answer({ Authorization, "X-WorkBot-User": "bo" })).toEqual([
    400,
    {
      error: "Invalid request",
      issues: [{ path: ["X-WorkBot-User"], message: "Write a valid email." }],
    },
  ]);
  expect(currentUser).not.toHaveBeenCalled();
});

it("refuses a key that doesn't work, even from a signed-in browser", async () => {
  const invalid = [401, { error: "This key isn't valid" }];
  expect(await answer({ Authorization: "Bearer wb_wrong" })).toEqual(invalid);
  expect(await answer({ Authorization: "bearer" })).toEqual(invalid);

  const key = await addService({ name: "Old", level: "agent" }, 7, "terminal");
  await db.query("update service_keys set expires_at = now()");
  expect(await answer({ Authorization: `Bearer ${key}` })).toEqual([
    401,
    { error: "This key has expired" },
  ]);
});

it("answers 503, not 401, when the database can't check a key", async () => {
  const down = Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
  vi.spyOn(db, "query").mockRejectedValueOnce(down);
  vi.spyOn(console, "error").mockImplementation(() => {});

  expect(await answer({ Authorization: "Bearer wb_secret" })).toEqual([
    503,
    { error: "The database didn't answer" },
  ]);
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
    "wb_secret",
  );
});
