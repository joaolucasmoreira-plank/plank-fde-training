import type { User } from "@/lib/auth";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import SettingsPage from "./page";
import { MemoryList } from "@/components/memory-list";
import { asOwner } from "@/lib/test-database";
import { remember } from "@/lib/memory";

vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/github-token-actions", () => ({}));
vi.mock("@/lib/memory-actions", () => ({
  forgetMemory: async () => {},
  forgetEverything: async () => {},
}));

const requireUser = vi.hoisted(() =>
  vi.fn<(path: string, needed: string) => Promise<User>>(async () => ({
    email: "ana@example.com",
    name: "Ana",
    level: "agent",
  })),
);
vi.mock("@/lib/auth", () => ({ requireUser }));

const memories = async () => renderToStaticMarkup(await MemoryList());

// The real store runs on the in-memory database.
beforeEach(async () => {
  await asOwner("truncate memories");
});

describe("SettingsPage", () => {
  it("is titled Settings, with a Memory section", () => {
    const markup = renderToStaticMarkup(<SettingsPage />);

    expect(markup).toContain(">Settings</h1>");
    expect(markup).toContain(">Memory</h2>");
    expect(markup).toContain("What WorkBot has learned about you");
  });
});

describe("MemoryList", () => {
  it("lists the signed-in person's memories under Preferences and Facts, newest first", async () => {
    await remember("ana@example.com", [
      { kind: "fact", text: "The person is on the Support team." },
    ]);
    await remember("ana@example.com", [
      { kind: "preference", text: "The person wants short answers." },
    ]);
    await remember("ana@example.com", [
      { kind: "fact", text: "The person works in Lisbon." },
    ]);
    await remember("bruno@example.com", [
      { kind: "fact", text: "The person runs Finance." },
    ]);

    const markup = await memories();

    expect(requireUser).toHaveBeenLastCalledWith("/settings", "viewer");
    const order = [
      ">Preferences<",
      "The person wants short answers.",
      ">Facts<",
      "The person works in Lisbon.",
      "The person is on the Support team.",
      "Forget everything",
    ].map((text) => markup.indexOf(text));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(markup.match(/>Forget</g)).toHaveLength(3);
    expect(markup).toContain(
      'aria-label="Forget “The person works in Lisbon.”"',
    );
    expect(markup).not.toContain("Finance");
  });

  it("leaves out a group with nothing in it", async () => {
    await remember("ana@example.com", [
      { kind: "fact", text: "The person is on the Support team." },
    ]);

    const markup = await memories();

    expect(markup).toContain(">Facts<");
    expect(markup).not.toContain(">Preferences<");
  });

  it("says WorkBot remembers nothing yet, with nothing to forget", async () => {
    const markup = await memories();

    expect(markup).toContain(
      "WorkBot doesn’t remember anything about you yet.",
    );
    expect(markup).not.toContain("Forget");
  });

  it("sends a signed-out visit to sign in, without reading anything", async () => {
    requireUser.mockRejectedValueOnce(
      new Error("NEXT_REDIRECT /sign-in?next=%2Fsettings"),
    );

    await expect(MemoryList()).rejects.toThrow(
      "NEXT_REDIRECT /sign-in?next=%2Fsettings",
    );
  });
});
