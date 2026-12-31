import type { User } from "@/lib/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { asOwner } from "@/lib/test-database";
import {
  listMemories,
  listSavedMemories,
  memoryNote,
  recall,
  remember,
  type Memory,
} from "@/lib/memory";

import { forgetEverything, forgetMemory } from "./memory-actions";

const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
);

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ refresh }));

// Signed in as Ana unless a test says otherwise; src/lib/auth.test.ts tests
// the check.
const requireUser = vi.hoisted(() =>
  vi.fn<(path: string, needed: string) => Promise<User>>(async () => ({
    email: "ana@example.com",
    name: "Ana",
    level: "agent",
  })),
);
vi.mock("@/lib/auth", () => ({ requireUser }));

const signedOut = () =>
  requireUser.mockImplementationOnce(async (path) =>
    redirect(`/sign-in?next=${encodeURIComponent(path)}`),
  );

const ana = "ana@example.com";
const bruno = "bruno@example.com";

const team: Memory = {
  kind: "fact",
  text: "The person is on the Support team.",
};
const short: Memory = {
  kind: "preference",
  text: "The person wants short answers.",
};

/** The id of `asker`'s memory that says `text`. */
async function idOf(asker: string, text: string): Promise<string> {
  const memory = (await listSavedMemories(asker)).find(
    (saved) => saved.text === text,
  );
  if (!memory) throw new Error(`${asker} has no memory "${text}"`);
  return memory.id;
}

// The real store runs on the in-memory database.
beforeEach(async () => {
  await asOwner("truncate memories, memory_resets");
  await remember(ana, [team, short]);
  await remember(bruno, [team, short]);
  refresh.mockClear();
  requireUser.mockClear();
});

describe("forgetMemory", () => {
  it("forgets that one memory of the signed-in person and refreshes the page", async () => {
    await forgetMemory(await idOf(ana, team.text));

    expect(requireUser).toHaveBeenCalledWith("/settings", "viewer");
    expect(await listMemories(ana)).toEqual([short]);
    expect(await listMemories(bruno)).toHaveLength(2);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("leaves a forgotten memory out of the chat's instructions", async () => {
    await forgetMemory(await idOf(ana, team.text));

    const note = memoryNote(await recall(ana));
    expect(note).toContain(short.text);
    expect(note).not.toContain(team.text);
  });

  it("forgets nothing for another person's id", async () => {
    await forgetMemory(await idOf(bruno, team.text));

    expect(await listMemories(ana)).toHaveLength(2);
    expect(await listMemories(bruno)).toHaveLength(2);
  });

  it.each(["not-a-uuid", "", "1' or '1'='1"])(
    "forgets nothing, and doesn't fail, for the malformed id %j",
    async (id) => {
      await expect(forgetMemory(id)).resolves.toBeUndefined();

      expect(await listMemories(ana)).toHaveLength(2);
      expect(await listMemories(bruno)).toHaveLength(2);
    },
  );

  it("sends a signed-out caller to sign in and forgets nothing", async () => {
    const id = await idOf(ana, team.text);
    signedOut();

    await expect(forgetMemory(id)).rejects.toThrow(
      "NEXT_REDIRECT /sign-in?next=%2Fsettings",
    );

    expect(await listMemories(ana)).toHaveLength(2);
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("forgetEverything", () => {
  it("forgets everything about the signed-in person, and nobody else", async () => {
    await forgetEverything();

    expect(requireUser).toHaveBeenCalledWith("/settings", "viewer");
    expect(await listMemories(ana)).toEqual([]);
    expect(memoryNote(await recall(ana))).toBe("");
    expect(await listMemories(bruno)).toHaveLength(2);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("sends a signed-out caller to sign in and forgets nothing", async () => {
    signedOut();

    await expect(forgetEverything()).rejects.toThrow(
      "NEXT_REDIRECT /sign-in?next=%2Fsettings",
    );

    expect(await listMemories(ana)).toHaveLength(2);
    expect(await listMemories(bruno)).toHaveLength(2);
  });
});
