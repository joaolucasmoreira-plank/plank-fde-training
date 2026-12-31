import { createSecretKey, randomBytes } from "node:crypto";

import { beforeEach, expect, it, vi } from "vitest";

import { query } from "../src/lib/db.ts";
import { asOwner } from "../src/lib/test-database.ts";
import { runUsers as run } from "./people.ts";

const env = vi.hoisted(() => ({
  secretsKey: undefined as unknown,
  previousSecretsKeys: [] as unknown[],
}));
vi.mock("../src/lib/config.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/config.ts")>();
  Object.assign(env, { ...actual.config, ...env });
  return { config: env };
});
vi.mock("../src/lib/github.ts", () => ({ withGitHub: vi.fn() }));

const askHidden = vi.fn(async () => "github_pat_new");
const runUsers = (args: string[]) => run(args, askHidden);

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

it("adds a service, shows its keys once, and ends them", async () => {
  await asOwner("truncate services cascade");
  await runUsers(["add", "ana@example.com", "admin", "Ana Lima"]);
  const added = await runUsers(["service", "Intake", "viewer"]);
  expect(added).toMatch(
    /^Added Intake as viewer\.\nThe key for Intake, shown this once:\nwb_[\w-]{43}$/,
  );
  const last4 = added.slice(-4);
  const inDays = (days: number) =>
    new Date(Date.now() + days * 24 * 60 * 60_000).toISOString().slice(0, 10);
  expect(await runUsers([])).toContain(`…${last4}  expires ${inDays(7)}`);
  const second = await runUsers(["key", "intake", "never"]);
  expect(await runUsers(["level", "Intake", "agent"])).toBe(
    "Intake is now agent.",
  );

  expect(await runUsers(["revoke", "Intake", last4])).toBe(
    `Revoked the key ending in ${last4}.`,
  );
  await expect(runUsers(["revoke", "Intake", last4])).rejects.toThrow(
    `Intake has no working key ending in ${last4}.`,
  );
  const listed = await runUsers([]);
  expect(listed).toContain("agent   Intake (service)");
  expect(listed).toContain(
    `…${second.slice(-4)}  never expires, never used, by terminal`,
  );
  expect(listed).toMatch(new RegExp(`…${last4}  revoked \\d{4}-`));
  expect(listed).not.toContain("wb_");

  expect(await runUsers(["remove", "Intake"])).toBe("Removed Intake.");
  await expect(runUsers(["service", "Intake", "agent", "0"])).rejects.toThrow(
    "Choose from 1 to 365 days, or never.",
  );
});

it("connects an admin's GitHub token, reseals it with a new key, and deletes it", async () => {
  const key = () => createSecretKey(randomBytes(32));
  env.secretsKey = key();
  await runUsers(["add", "ana@example.com", "admin", "Ana Lima"]);

  expect(await runUsers(["connect", "Ana@example.com"])).toBe(
    "Connected the GitHub token of ana@example.com.",
  );
  expect(askHidden).toHaveBeenLastCalledWith(
    "GitHub token of ana@example.com: ",
  );
  askHidden.mockResolvedValueOnce("ghp_classic");
  await expect(runUsers(["connect", "ana@example.com"])).rejects.toThrow(
    "Paste a fine-grained token",
  );
  await expect(
    runUsers(["connect", "ana@example.com", "github_pat_typed"]),
  ).rejects.toThrow("Usage:");

  const old = env.secretsKey;
  env.secretsKey = key();
  await expect(runUsers(["reseal"])).rejects.toThrow(
    "Resealed 0 tokens. No key here opens the tokens of ana@example.com",
  );
  env.previousSecretsKeys = [old];
  expect(await runUsers(["reseal"])).toBe("Resealed 1 token.");
  expect(await runUsers(["reseal"])).toBe("Resealed 0 tokens.");

  expect(await runUsers(["disconnect", "ana@example.com"])).toBe(
    "Deleted the GitHub token of ana@example.com.",
  );
  expect(await runUsers(["disconnect", "ana@example.com"])).toBe(
    "ana@example.com has no GitHub token connected.",
  );
  expect(await query("select * from github_tokens")).toEqual([]);
});
