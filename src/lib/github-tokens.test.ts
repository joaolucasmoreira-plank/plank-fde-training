import { createSecretKey, randomBytes } from "node:crypto";

import { beforeEach, expect, it, vi } from "vitest";

import { query } from "./db";
import {
  connectedTokens,
  connectToken,
  disconnectToken,
  resealTokens,
  tokenOf,
} from "./github-tokens";
import { changeLevel, removePerson } from "./people";
import { asOwner, setPeople } from "./test-database";

const keys = vi.hoisted(() => ({
  secretsKey: undefined as unknown,
  previousSecretsKeys: [] as unknown[],
}));
vi.mock("@/lib/config", async (importOriginal) => {
  const { config } = await importOriginal<typeof import("@/lib/config")>();
  return { config: Object.assign(keys, { ...config, ...keys }) };
});
const withGitHub = vi.hoisted(() => vi.fn());
vi.mock("@/lib/github", () => ({ withGitHub }));

const newKey = () => createSecretKey(randomBytes(32));
const ana = "ana@example.com";
const bo = "bo@example.com";
const token = "github_pat_ana_1234";
const call = vi.fn(async () => "{}");

beforeEach(async () => {
  await asOwner("truncate github_tokens");
  await setPeople({ [ana]: "admin", [bo]: "admin", "cy@example.com": "agent" });
  keys.secretsKey = newKey();
  keys.previousSecretsKeys = [];
  call.mockReset().mockResolvedValue("{}");
  withGitHub.mockReset().mockImplementation((fn) => fn({ call }));
});

it("saves a token GitHub accepts, sealed, and replaces it", async () => {
  await connectToken(ana, token);
  expect(withGitHub).toHaveBeenLastCalledWith(expect.any(Function), { token });
  expect(call).toHaveBeenCalledWith(
    "list_issues",
    expect.objectContaining({ perPage: 1 }),
  );
  expect(
    JSON.stringify(await query("select * from github_tokens")),
  ).not.toMatch(/github_pat|ana_/);
  expect(await connectedTokens()).toEqual([
    { email: ana, last4: "1234", connectedAt: expect.any(Date) },
  ]);

  await connectToken(ana, "github_pat_ana_5678");
  expect(await tokenOf(ana)).toBe("github_pat_ana_5678");
  expect(await tokenOf(bo)).toBeUndefined();
  expect(await disconnectToken(ana)).toBe(true);
  expect(await tokenOf(ana)).toBeUndefined();
});

it.each([
  [
    "GitHub refuses",
    () => withGitHub.mockRejectedValue(new Error(`unauthorized ${token}`)),
    "GitHub refused this token.",
  ],
  [
    "can't be checked",
    () => withGitHub.mockRejectedValue(new Error(`fetch failed ${token}`)),
    "GitHub couldn't check this token. Try again.",
  ],
  [
    "can't read the tickets",
    () =>
      call.mockRejectedValue(
        new Error(`Could not resolve to a Repository ${token}`),
      ),
    "This token can't read the tickets in",
  ],
  [
    "GitHub is too busy to check",
    () => call.mockRejectedValue(new Error("403 API rate limit exceeded")),
    "GitHub couldn't check this token. Try again. The reason: 403 API rate",
  ],
])(
  "doesn't save a token that %s, says why, and never shows it",
  async (_, fail, why) => {
    fail();
    const error = await connectToken(ana, token).catch((error) => error);
    expect(error.name).toBe("PeopleError");
    expect(error.message).toContain(why);
    expect(error.message).not.toContain(token);
    expect(await connectedTokens()).toEqual([]);
  },
);

it("saves nothing for someone who isn't an admin, or without SECRETS_KEY", async () => {
  await expect(connectToken("cy@example.com", token)).rejects.toThrow(
    "isn't an admin",
  );
  keys.secretsKey = undefined;
  await expect(connectToken(ana, token)).rejects.toThrow("SECRETS_KEY");
  expect(await connectedTokens()).toEqual([]);
});

it("deletes the token of someone removed or no longer an admin, and keeps the others", async () => {
  // As when an older version opens the database and puts its own back.
  await asOwner(
    `create or replace function revoke_issued_keys() returns trigger
     language plpgsql as $$ begin return null; end $$`,
  );
  await connectToken(ana, token);
  await connectToken(bo, token);
  await changeLevel(ana, "admin");
  expect(await connectedTokens()).toHaveLength(2);
  await changeLevel(ana, "agent");
  expect((await connectedTokens()).map(({ email }) => email)).toEqual([bo]);
  await changeLevel(ana, "admin");
  await removePerson(bo);
  expect(await connectedTokens()).toEqual([]);
});

it("doesn't open a token copied to another person", async () => {
  await connectToken(ana, token);
  await query(
    `insert into github_tokens (email, sealed, key_id, last4)
     select $1, sealed, key_id, last4 from github_tokens`,
    [bo],
  );
  await expect(tokenOf(bo)).rejects.toThrow("can't be opened");
  expect(await tokenOf(ana)).toBe(token);
});

it("moves tokens to a new key, and names those no key opens", async () => {
  await connectToken(ana, token);
  const old = keys.secretsKey;
  keys.secretsKey = newKey();
  expect(await resealTokens()).toEqual({ resealed: 0, stuck: [ana] });
  keys.previousSecretsKeys = [old];
  expect(await tokenOf(ana)).toBe(token);
  expect(await resealTokens()).toEqual({ resealed: 1, stuck: [] });
  keys.previousSecretsKeys = [];
  expect(await tokenOf(ana)).toBe(token);
});
