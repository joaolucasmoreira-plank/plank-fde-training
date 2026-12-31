import { beforeEach, expect, it } from "vitest";

import { asOwner } from "../src/lib/test-database.ts";
import { runUsers } from "./people.ts";

beforeEach(() => asOwner("truncate people"));

it("adds the first admin to an empty list, then lists and changes people", async () => {
  expect(await runUsers([])).toMatch(/^Nobody can sign in yet\.\nUsage:/);
  expect(await runUsers(["add", "Ana@Example.com", "admin", "Ana Lima"])).toBe(
    "Added ana@example.com as admin.",
  );
  await runUsers(["add", "bo@example.com", "viewer", "Bo"]);
  expect(await runUsers(["level", "BO@example.com", "agent"])).toBe(
    "bo@example.com is now agent.",
  );
  expect(await runUsers([])).toBe(
    "admin   ana@example.com  Ana Lima\nagent   bo@example.com  Bo",
  );
  expect(await runUsers(["remove", "bo@example.com"])).toBe(
    "Removed bo@example.com.",
  );
  await expect(runUsers(["remove", "ana@example.com"])).rejects.toThrow(
    "The last admin",
  );
});

it.each([
  [["add", "ana@example.com", "admin"], "Usage:"],
  [["remove"], "Usage:"],
  [["promote", "ana@example.com"], "Usage:"],
  [["add", "ana", "owner", "Ana"], "Write a valid email. Choose a level"],
])("refuses %j", async (args, message) => {
  await expect(runUsers(args)).rejects.toThrow(message);
});
