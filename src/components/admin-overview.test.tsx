import type { User } from "@/lib/auth";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AdminOverview } from "@/components/admin-overview";
import { asOwner } from "@/lib/test-database";
import { createRequest } from "@/lib/requests/store";

vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));

const requireUser = vi.hoisted(() =>
  vi.fn<(path: string, needed: string) => Promise<User>>(async () => ({
    email: "ada@example.com",
    name: "Ada",
    level: "admin",
  })),
);
vi.mock("@/lib/auth", () => ({ requireUser }));

const render = async () => renderToStaticMarkup(await AdminOverview());

/** The number on a status card. */
const count = (markup: string, status: string) =>
  markup.match(
    new RegExp(
      `data-status="${status}"[^>]*><dt[^>]*>[^<]*</dt><dd[^>]*>(\\d+)<`,
    ),
  )?.[1];

async function submit(title: string) {
  await createRequest({ title, details: "Details" });
}

beforeEach(async () => {
  await asOwner("truncate requests cascade");
});

describe("AdminOverview", () => {
  it("checks the visitor is an admin before reading any request", async () => {
    requireUser.mockRejectedValueOnce(
      new Error("NEXT_HTTP_ERROR_FALLBACK;404"),
    );
    await createRequest({ title: "Private", details: "Details" });

    await expect(render()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(requireUser).toHaveBeenLastCalledWith("/admin/overview", "admin");
  });

  it("shows 0 for every status before any request", async () => {
    const markup = await render();

    for (const [status, label] of [
      ["open", "Open"],
      ["in_progress", "In progress"],
      ["done", "Done"],
    ]) {
      expect(markup).toMatch(
        new RegExp(`data-status="${status}"[^>]*><dt[^>]*>${label}</dt>`),
      );
      expect(count(markup, status)).toBe("0");
    }
    expect(markup).toContain("No requests yet");
  });

  it("counts the requests under their status", async () => {
    for (const title of ["One", "Two", "Three"]) submit(title);

    const markup = await render();

    expect(count(markup, "open")).toBe("3");
    expect(count(markup, "in_progress")).toBe("0");
    expect(count(markup, "done")).toBe("0");
  });

  it("lists only the 5 newest requests, newest first, with plain headings", async () => {
    for (let i = 1; i <= 6; i++) submit(`Request ${i}`);

    const markup = await render();
    const titles = [
      ...markup.matchAll(/whitespace-normal"><a[^>]*>([^<]+)</g),
    ].map((match) => match[1]);

    expect(titles).toEqual([
      "Request 6",
      "Request 5",
      "Request 4",
      "Request 3",
      "Request 2",
    ]);
    expect(count(markup, "open")).toBe("6");
    expect(markup).not.toContain("?sort=");
  });

  it("links to every request", async () => {
    expect(await render()).toMatch(
      /<a[^>]*href="\/requests"[^>]*>All requests</,
    );
  });
});
