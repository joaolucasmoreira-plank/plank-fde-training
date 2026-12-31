import { beforeEach, expect, it, vi } from "vitest";

import { setPeople } from "@/lib/test-database";

import { listPeople, personOf } from "./people";
import { changePerson, submitPerson } from "./people-actions";

// src/lib/access.test.tsx checks who may call them.
vi.mock("@/lib/auth", () => ({ requireUser: async () => {} }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ refresh }));

const ada = "ada@example.com";
const bo = { name: "Bo", email: "bo@example.com", level: "viewer" };

beforeEach(async () => {
  await setPeople({ [ada]: "admin" });
  refresh.mockClear();
});

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};

it("adds someone, changes their level and removes them", async () => {
  expect(await submitPerson({}, form(bo))).toEqual({ added: 1 });
  expect(await personOf(bo.email)).toEqual(bo);

  const { email } = bo;
  await changePerson({}, form({ change: "level", email, level: "agent" }));
  expect(await personOf(email)).toMatchObject({ level: "agent" });

  // The row's level select is sent with Remove too.
  await changePerson({}, form({ change: "remove", email, level: "agent" }));
  expect(await personOf(email)).toBeNull();
  expect(refresh).toHaveBeenCalledTimes(3);
});

it("says what's wrong, and keeps what was typed", async () => {
  const wrong = { name: "", email: "bo", level: "viewer" };
  expect(await submitPerson({ added: 1 }, form(wrong))).toEqual({
    error: "Write a valid email. Write a name.",
    values: wrong,
    added: 1,
  });
  const twice = { ...bo, email: ada };
  expect(await submitPerson({}, form(twice))).toEqual({
    error: `${ada} is already on the list.`,
    values: twice,
    added: 0,
  });
  expect(await listPeople()).toHaveLength(1);
  expect(refresh).not.toHaveBeenCalled();
});

it("says why the last admin stays, and throws on a change no row sends", async () => {
  expect(
    await changePerson({}, form({ change: "remove", email: ada })),
  ).toEqual({ error: expect.stringContaining("The last admin") });
  await expect(
    changePerson({}, form({ change: "level", email: ada, level: "owner" })),
  ).rejects.toThrow();
  expect(await listPeople()).toHaveLength(1);
});
