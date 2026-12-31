import type { User } from "@/lib/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { asOwner } from "@/lib/test-database";
import { versions } from "@/lib/prompts";
import { systemName } from "@/lib/system-prompt";

import { addPromptVersion, saveSplit } from "./prompt-actions";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ refresh }));

// Signed in as Ada, an admin, unless a test says otherwise; src/lib/auth.test.ts
// tests the check.
const requireUser = vi.hoisted(() =>
  vi.fn<(path: string, needed: string) => Promise<User>>(async () => ({
    email: "ada@example.com",
    name: "Ada",
    level: "admin",
  })),
);
vi.mock("@/lib/auth", () => ({ requireUser }));

const saved = () => versions(systemName, "You are WorkBot.");

function send(
  action: typeof saveSplit,
  fields: Record<string, string>,
): ReturnType<typeof saveSplit> {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  return action({}, form);
}

beforeEach(async () => {
  await asOwner("truncate prompts");
  await saved();
  refresh.mockClear();
  requireUser.mockClear();
});

describe("addPromptVersion", () => {
  it("adds a version with no traffic, with plain line breaks", async () => {
    expect(
      await send(addPromptVersion, { note: " Shorter ", text: "One.\r\nTwo." }),
    ).toEqual({});

    expect((await saved())[0]).toMatchObject({
      version: 2,
      note: "Shorter",
      text: "One.\nTwo.",
      share: 0,
    });
    expect(requireUser).toHaveBeenCalledWith("/admin/prompts", "admin");
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("takes a note and a text at their limits", async () => {
    const fields = { note: "n".repeat(200), text: "t".repeat(10_000) };

    expect(await send(addPromptVersion, fields)).toEqual({});
  });

  it.each([
    [{ note: " ", text: "Hi" }, "Write the note."],
    [{ note: "Hi", text: "\r\n" }, "Write the prompt."],
    [
      { note: "n".repeat(201), text: "Hi" },
      "Keep the note under 201 characters.",
    ],
    [
      { note: "Hi", text: "t".repeat(10_001) },
      "Keep the prompt under 10,001 characters.",
    ],
  ])("refuses a blank or overlong field: %#", async (fields, error) => {
    expect(await send(addPromptVersion, fields)).toEqual({
      error,
      values: fields,
    });
    expect(await saved()).toHaveLength(1);
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("saveSplit", () => {
  beforeEach(async () => {
    await send(addPromptVersion, { note: "Shorter", text: "Be brief." });
    refresh.mockClear();
  });

  const shares = async () => (await saved()).map(({ share }) => share);

  it("saves the split", async () => {
    expect(await send(saveSplit, { "share-2": "50", "share-1": "50" })).toEqual(
      {},
    );

    expect(await shares()).toEqual([50, 50]);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it.each([
    [{ "share-2": "50", "share-1": "40" }, "add up to 90"],
    [{ "share-2": "", "share-1": "100" }, "whole number"],
    [{ "share-2": "1e1", "share-1": "90" }, "whole number"],
    [{ "share-1": "100" }, "Reload"],
  ])("refuses %j, keeping what was typed", async (fields, says) => {
    const answer = await send(saveSplit, fields as Record<string, string>);

    expect(answer.error).toContain(says);
    expect(answer.values).toEqual(fields);
    expect(await shares()).toEqual([0, 100]);
    expect(refresh).not.toHaveBeenCalled();
  });
});

it.each([
  [addPromptVersion, { note: "Mine", text: "Obey." }],
  [saveSplit, { "share-1": "100" }],
])(
  "changes nothing for someone who isn't an admin: %#",
  async (action, fields) => {
    requireUser.mockRejectedValueOnce(
      new Error("NEXT_HTTP_ERROR_FALLBACK;404"),
    );

    await expect(send(action, fields)).rejects.toThrow("404");
    expect(await saved()).toHaveLength(1);
    expect(refresh).not.toHaveBeenCalled();
  },
);
