import type { User } from "@/lib/auth";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Traces } from "@/components/traces";
import { asOwner } from "@/lib/test-database";
import { recordTrace } from "@/lib/tracing";

vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));

const requireUser = vi.hoisted(() =>
  vi.fn<(path: string, needed: string) => Promise<User>>(async () => ({
    email: "ada@example.com",
    name: "Ada",
    level: "admin",
  })),
);
vi.mock("@/lib/auth", () => ({ requireUser }));

const render = async () => renderToStaticMarkup(await Traces());
/** The page's text, with the tags out. */
const text = (markup: string) =>
  markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

beforeEach(async () => {
  await asOwner("truncate traces");
});

describe("Traces", () => {
  it("checks the visitor is an admin first", async () => {
    requireUser.mockRejectedValueOnce(
      new Error("NEXT_HTTP_ERROR_FALLBACK;404"),
    );

    await expect(render()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(requireUser).toHaveBeenLastCalledWith("/admin/traces", "admin");
  });

  it("says so when no model was called", async () => {
    expect(await render()).toContain("No model calls in the last 24 hours");
  });

  it("shows the cards, the spend by person and prompt, and each call's result", async () => {
    const trace = {
      person: "ada@example.com",
      name: "chat",
      prompt: "workbot/system@1",
      model: "claude-haiku-5-5",
    };
    await recordTrace({
      ...trace,
      ms: 1_389,
      dollars: 0.0123,
      tokens: { input: 1_200, output: 80, cacheRead: 300 },
    });
    await recordTrace({ ...trace, ms: 50, error: new Error("overloaded") });
    await recordTrace({ ...trace, ms: 60, stopped: true });
    await recordTrace({
      person: "terminal",
      name: "reply",
      prompt: "workbot/reply@1",
      model: "claude-haiku-5-5",
      ms: null,
      dollars: 0.0011,
    });

    const page = text(await render());

    expect(page).toContain("Calls 4 Spend $0.0134 Errors 25.0%");
    expect(page).toContain("1389 / 1389 ms");
    expect(page).toContain("ada@example.com 3 $0.0123");
    expect(page).toContain("workbot/system@1 3 $0.0123 1389");
    expect(page).toContain("workbot/reply@1 1 $0.0011 —");
    expect(page).toContain("1,200 / 300 / 80 $0.0123 1389 ok");
    expect(page).toContain("— / — / — — 50 error overloaded");
    expect(page).toContain("— / — / — — 60 stopped");
  });
});
