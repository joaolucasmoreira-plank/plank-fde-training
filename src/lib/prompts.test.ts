import { beforeEach, describe, expect, it } from "vitest";

import { query } from "@/lib/db";
import { asOwner } from "@/lib/test-database";

import {
  addVersion,
  InvalidSplitError,
  promptOf,
  setShares,
  versions,
} from "./prompts";

const name = "workbot/system";
const seed = "You are WorkBot.";
const people = Array.from({ length: 200 }, (_, i) => `person${i}@example.com`);

const shares = async () =>
  (await versions(name, seed)).map(({ version, share }) => [version, share]);

beforeEach(async () => {
  await asOwner("truncate prompts");
});

describe("versions", () => {
  it("saves the prompt from the code as version 1 with all the traffic, once", async () => {
    const [first] = await versions(name, seed);
    await versions(name, "Edited in the code since.");

    expect(first).toMatchObject({ version: 1, text: seed, share: 100 });
    expect(Date.parse(first.createdAt)).not.toBeNaN();
    expect(await versions(name, "Edited again.")).toEqual([first]);
  });

  it("saves it only once when two first uses arrive at once", async () => {
    const [one, two, listed] = await Promise.all([
      promptOf(name, "ana@example.com", seed),
      promptOf(name, "bruno@example.com", seed),
      versions(name, seed),
    ]);

    expect(one).toEqual({ id: "workbot/system@1", text: seed });
    expect(two).toEqual(one);
    expect(listed).toHaveLength(1);
    expect(await query("select version from prompts")).toEqual([
      { version: 1 },
    ]);
  });
});

describe("addVersion", () => {
  it("adds the next version with no traffic, listed first", async () => {
    await versions(name, seed);

    expect(await addVersion(name, "Be brief.", "Shorter")).toBe(2);

    expect((await versions(name, seed))[0]).toMatchObject({
      version: 2,
      text: "Be brief.",
      note: "Shorter",
      share: 0,
    });
    expect(await shares()).toEqual([
      [2, 0],
      [1, 100],
    ]);
  });

  it("gives two versions added at once a number each", async () => {
    await versions(name, seed);

    const added = await Promise.all([
      addVersion(name, "A", "a"),
      addVersion(name, "B", "b"),
    ]);

    expect(added.sort()).toEqual([2, 3]);
  });

  it("fails for a prompt with no version 1", async () => {
    await expect(addVersion(name, "A", "a")).rejects.toThrow();
    expect(await query("select * from prompts")).toEqual([]);
  });
});

describe("setShares", () => {
  beforeEach(async () => {
    await versions(name, seed);
    await addVersion(name, "Be brief.", "Shorter");
  });

  it("saves a split that adds up to 100", async () => {
    await setShares(name, { 1: 30, 2: 70 });

    expect(await shares()).toEqual([
      [2, 70],
      [1, 30],
    ]);
  });

  it.each([
    ["adds up to less than 100", { 1: 50, 2: 49 }, "add up to 99"],
    ["adds up to more than 100", { 1: 100, 2: 1 }, "add up to 101"],
    ["has a negative share", { 1: 110, 2: -10 }, "whole number from 0 to 100"],
    ["has a fraction", { 1: 50.5, 2: 49.5 }, "whole number from 0 to 100"],
    ["has a share that isn't a number", { 1: NaN, 2: 100 }, "whole number"],
    ["is empty", {}, "add up to 0"],
    ["leaves a version out", { 1: 100 }, "Reload"],
    ["names a version that doesn't exist", { 1: 50, 2: 50, 3: 0 }, "Reload"],
  ])("refuses a split that %s, and changes nothing", async (_, split, says) => {
    const refused = setShares(name, split as Record<number, number>);

    await expect(refused).rejects.toThrow(InvalidSplitError);
    await expect(refused).rejects.toThrow(says);
    expect(await shares()).toEqual([
      [2, 0],
      [1, 100],
    ]);
  });
});

describe("promptOf", () => {
  beforeEach(async () => {
    await versions(name, seed);
    await addVersion(name, "Be brief.", "Shorter");
  });

  const everyone = () =>
    Promise.all(people.map((person) => promptOf(name, person, seed)));

  it("gives each half of a 50/50 split more than 60 of 200 people, the same one every time", async () => {
    await setShares(name, { 1: 50, 2: 50 });

    const picked = await everyone();

    const counts = [1, 2].map(
      (n) => picked.filter(({ id }) => id === `${name}@${n}`).length,
    );
    expect(counts[0]).toBeGreaterThan(60);
    expect(counts[1]).toBeGreaterThan(60);
    expect(counts[0] + counts[1]).toBe(200);
    expect(await everyone()).toEqual(picked);
  });

  it("gives everyone version 1 while version 2 has no traffic, and again after a rollback", async () => {
    const old = { id: "workbot/system@1", text: seed };
    const isOld = (picked: unknown[]) =>
      expect(picked).toEqual(people.map(() => old));

    isOld(await everyone());
    await setShares(name, { 1: 0, 2: 100 });
    expect(await promptOf(name, people[0], seed)).toEqual({
      id: "workbot/system@2",
      text: "Be brief.",
    });
    await setShares(name, { 1: 100, 2: 0 });
    isOld(await everyone());
  });
});
