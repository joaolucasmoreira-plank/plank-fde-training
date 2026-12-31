import { beforeEach, expect, it, vi } from "vitest";

import { changeService, makeKey } from "./service-actions";
import { listServices, serviceOf } from "./services";
import { asOwner, setPeople } from "./test-database";

// src/lib/access.test.tsx checks who may call them.
vi.mock("@/lib/auth", () => ({
  requireUser: async () => ({ email: "ana@example.com" }),
}));
vi.mock("next/cache", () => ({ refresh: () => {} }));

beforeEach(async () => {
  await asOwner("truncate services cascade");
  await setPeople({ "ana@example.com": "admin" });
});

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};
const add = { name: "Intake", level: "agent", expiry: "7" };

it("adds a service, gives it another key, and revokes, changes and removes", async () => {
  const added = await makeKey({}, form(add));
  expect(added).toEqual({
    issued: { service: "Intake", key: expect.stringMatching(/^wb_/) },
    added: 1,
  });
  const more = await makeKey(
    added,
    form({ service: "Intake", expiry: "custom", days: " 90 " }),
  );
  expect(more).toMatchObject({ issued: { service: "Intake" }, added: 1 });
  const [{ keys }] = await listServices();
  expect(keys.map(({ issuedBy }) => issuedBy)).toEqual([
    "ana@example.com",
    "ana@example.com",
  ]);

  for (const { id } of keys) {
    await changeService({}, form({ change: "revoke", key: id }));
  }
  expect(await serviceOf(more.issued!.key)).toBe("unknown");

  const service = "Intake";
  await changeService({}, form({ change: "level", service, level: "admin" }));
  expect(await listServices()).toMatchObject([{ level: "admin" }]);
  const remove = { change: "remove", service, level: "admin" };
  expect(await changeService({}, form(remove))).toEqual({});
  expect(await listServices()).toEqual([]);
  expect(await changeService({}, form(remove))).toEqual({
    error: "There is no service called Intake.",
  });
});

it("says what's wrong and where, and makes no key", async () => {
  const values = { name: "a@b", level: "agent" };
  expect(await makeKey({ added: 2 }, form({ ...add, ...values }))).toEqual({
    error: expect.stringContaining("Use only letters"),
    values,
    added: 2,
  });
  const custom = { expiry: "custom", days: "400" };
  expect(await makeKey({}, form({ ...add, ...custom }))).toMatchObject({
    error: "Choose from 1 to 365 days, or never.",
  });
  expect(await makeKey({}, form({ service: "Gone", expiry: "7" }))).toEqual({
    error: "There is no service called Gone.",
    service: "Gone",
    added: 0,
  });
  expect(await listServices()).toEqual([]);
});
