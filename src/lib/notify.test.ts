import { beforeEach, describe, expect, it } from "vitest";

import { asOwner } from "@/lib/test-database";

import { latestNotifications, listNotifications, notify } from "./notify";

beforeEach(async () => {
  await asOwner("truncate notifications");
});

describe("notify", () => {
  it("writes the message to the outbox, for one recipient, oldest first", async () => {
    await notify("ana@example.com", "  Filed.\0 ", "/requests/1");
    await notify("ada@example.com", "Review this.", "/admin/inbox");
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
      "bo@example.com",
      "Filed!",
      "/requests/2",
      "item:filed",
    );
    await notify(
      "ana@example.com",
      "Rejected.",
      "/admin/inbox",
      "item:rejected",
    );

    expect(again).toEqual(first);
    expect(again).toMatchObject({
      recipient: "ana@example.com",
      message: "Filed.",
      link: "/requests/1",
    });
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
    [
      "a link a browser reads as another site",
      "ana@example.com",
      "Hi",
      "/\\evil.example",
    ],
  ])("refuses %s", async (_, recipient, message, link) => {
    await expect(notify(recipient, message, link)).rejects.toThrow();
    expect(await listNotifications()).toEqual([]);
  });

  it("writes to a team, but refuses a team that doesn't exist", async () => {
    await notify("team:finance", "Still needed?", "/requests/1");

    expect(await listNotifications("team:finance")).toEqual([
      expect.objectContaining({ message: "Still needed?" }),
    ]);
    await expect(
      notify("team:marketing", "Still needed?", "/requests/1"),
    ).rejects.toThrow();
    await expect(
      notify("finance", "Still needed?", "/requests/1"),
    ).rejects.toThrow();
  });
});

describe("latestNotifications", () => {
  it("lists the newest messages first, at most `limit`", async () => {
    for (const message of ["One.", "Two.", "Three."]) {
      await notify("ana@example.com", message, "/requests/1");
    }

    expect((await latestNotifications()).map((note) => note.message)).toEqual([
      "Three.",
      "Two.",
      "One.",
    ]);
    expect((await latestNotifications(2)).map((note) => note.message)).toEqual([
      "Three.",
      "Two.",
    ]);
  });
});
