import { beforeEach, describe, expect, it } from "vitest";

import { query } from "@/lib/db";

import { listNotifications, notify } from "./notify";

beforeEach(async () => {
  await query("truncate notifications");
});

describe("notify", () => {
  it("writes the message to the outbox, for one recipient, oldest first", async () => {
    await notify("ana@example.com", "  Filed.\0 ", "/requests/1");
    await notify("ada@example.com", "Review this.", "/inbox/2");
    await notify("ana@example.com", "Filed again.", "/requests/3");

    expect(await listNotifications()).toHaveLength(3);
    expect(await listNotifications("ana@example.com")).toEqual([
      expect.objectContaining({ message: "Filed.", link: "/requests/1" }),
      expect.objectContaining({ message: "Filed again.", link: "/requests/3" }),
    ]);
    expect(await listNotifications("nobody@example.com")).toEqual([]);
  });

  it("writes a message only once under one key, and returns the first", async () => {
    const first = await notify(
      "ana@example.com",
      "Filed.",
      "/requests/1",
      "item:filed",
    );
    const again = await notify(
      "ana@example.com",
      "Filed!",
      "/requests/1",
      "item:filed",
    );
    await notify("ana@example.com", "Rejected.", "/inbox/1", "item:rejected");

    expect(again).toEqual(first);
    expect((await listNotifications()).map((n) => n.message)).toEqual([
      "Filed.",
      "Rejected.",
    ]);
  });

  it.each([
    ["a recipient that isn't an email", "ana", "Hi", "/"],
    ["a blank message", "ana@example.com", " \0 ", "/"],
    [
      "a message over 1,000 characters",
      "ana@example.com",
      "a".repeat(1001),
      "/",
    ],
    ["a link to another site", "ana@example.com", "Hi", "https://evil.example"],
    ["a protocol-relative link", "ana@example.com", "Hi", "//evil.example"],
    ["a link with a space", "ana@example.com", "Hi", "/a b"],
  ])("refuses %s", async (_, recipient, message, link) => {
    await expect(notify(recipient, message, link)).rejects.toThrow();
    expect(await listNotifications()).toEqual([]);
  });
});
