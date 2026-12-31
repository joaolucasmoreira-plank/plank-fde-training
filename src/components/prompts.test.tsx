import type { User } from "@/lib/auth";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Prompts } from "@/components/prompts";
import { query } from "@/lib/db";
import { asOwner } from "@/lib/test-database";
import { addVersion, setShares, versions } from "@/lib/prompts";
import { systemName, systemPrompt } from "@/lib/system-prompt";

vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));

const requireUser = vi.hoisted(() =>
  vi.fn<(path: string, needed: string) => Promise<User>>(async () => ({
    email: "ada@example.com",
    name: "Ada",
    level: "admin",
  })),
);
vi.mock("@/lib/auth", () => ({ requireUser }));

const render = async () => renderToStaticMarkup(await Prompts());

beforeEach(async () => {
  await asOwner("truncate prompts");
});

describe("Prompts", () => {
  it("checks the visitor is an admin before it reads or saves anything", async () => {
    requireUser.mockRejectedValueOnce(
      new Error("NEXT_HTTP_ERROR_FALLBACK;404"),
    );

    await expect(render()).rejects.toThrow("404");
    expect(requireUser).toHaveBeenLastCalledWith("/admin/prompts", "admin");
    expect(await query("select * from prompts")).toEqual([]);
  });

  it("saves and shows the prompt from the code on the first visit", async () => {
    const markup = await render();

    expect(markup).toContain("Version 1");
    expect(markup).toContain("The prompt from the code");
    expect(markup).toMatch(/name="share-1"[^>]*value="100"/);
  });

  it("shows each version's number, note, date, share and text, newest first", async () => {
    await versions(systemName, systemPrompt);
    await addVersion(systemName, "Be brief.", "Shorter answers");
    await setShares(systemName, { 1: 70, 2: 30 });
    await query("update prompts set created_at = '2026-12-18T10:00:00Z'");

    const markup = await render();

    expect(markup.indexOf("Version 2")).toBeLessThan(
      markup.indexOf("Version 1"),
    );
    expect(markup).toContain("Shorter answers");
    expect(markup).toContain("18 Dec 2026");
    expect(markup).toMatch(/name="share-2"[^>]*value="30"/);
    expect(markup).toMatch(/name="share-1"[^>]*value="70"/);
    expect(markup).toMatch(/<pre[^>]*>Be brief\.<\/pre>/);
    // The form starts with the newest version's text.
    expect(markup).toMatch(/<textarea[^>]*>Be brief\.<\/textarea>/);
  });
});
