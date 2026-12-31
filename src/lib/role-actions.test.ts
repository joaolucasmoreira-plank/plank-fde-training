import { beforeEach, expect, it, vi } from "vitest";

import type { User } from "@/lib/auth";
import { query } from "@/lib/db";
import { asOwner, setPeople } from "@/lib/test-database";

import { changeRole } from "./role-actions";
import { heldRoles } from "./roles";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ refresh }));

const requireUser = vi.hoisted(() =>
  vi.fn<(path: string, needed: string) => Promise<User>>(async () => ({
    email: "ada@example.com",
    name: "Ada",
    level: "admin",
  })),
);
vi.mock("@/lib/auth", () => ({ requireUser }));

beforeEach(async () => {
  await asOwner("truncate roles");
  await setPeople({ "ada@example.com": "admin", "grace@example.com": "admin" });
  refresh.mockClear();
});

const change = (fields: Record<string, string> = {}) => {
  const form = new FormData();
  const all = {
    email: "grace@example.com",
    role: "finance-lead",
    change: "give",
    ...fields,
  };
  for (const [name, value] of Object.entries(all)) form.set(name, value);
  return changeRole(form);
};

it("gives a role in the admin's name, and removes it", async () => {
  await change();
  expect(await heldRoles(["grace@example.com"])).toMatchObject([
    {
      email: "grace@example.com",
      role: "finance-lead",
      givenBy: "ada@example.com",
    },
  ]);

  await change({ change: "remove" });
  expect(await heldRoles(["grace@example.com"])).toEqual([]);
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("takes the extra fields React adds to a form", async () => {
  await change({ $ACTION_ID_0: "" });
  expect(await heldRoles(["grace@example.com"])).toHaveLength(1);
});

it.each([
  ["someone who isn't an admin", { email: "ana@example.com" }],
  ["a role that doesn't exist", { role: "ceo" }],
  ["another change", { change: "steal" }],
])("refuses %s", async (_, fields) => {
  await expect(change(fields)).rejects.toThrow();
  expect(await query("select * from roles")).toEqual([]);
});

it("needs an admin before it changes anything", async () => {
  requireUser.mockRejectedValueOnce(new Error("NEXT_HTTP_ERROR_FALLBACK;404"));
  await expect(change()).rejects.toThrow("404");
  expect(await query("select * from roles")).toEqual([]);
});
