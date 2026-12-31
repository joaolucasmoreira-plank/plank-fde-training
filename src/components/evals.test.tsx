import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Evals } from "@/components/evals";
import type { User } from "@/lib/auth";
import { asOwner } from "@/lib/test-database";
import type { Run } from "@/lib/scoreboard";
import { recordTrace } from "@/lib/tracing";

vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));

const { requireUser, readScoreboard, readNightlyRuns } = vi.hoisted(() => ({
  requireUser: vi.fn<(path: string, needed: string) => Promise<User>>(
    async () => ({
      email: "ada@example.com",
      name: "Ada",
      level: "admin",
    }),
  ),
  readScoreboard: vi.fn<() => Promise<Run[]>>(async () => []),
  readNightlyRuns: vi.fn<() => Promise<Run[] | null>>(async () => []),
}));
vi.mock("@/lib/auth", () => ({ requireUser }));
vi.mock("@/lib/scoreboard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/scoreboard")>()),
  readScoreboard,
  readNightlyRuns,
}));

const render = async () => renderToStaticMarkup(await Evals());
/** The page's text, with the tags out. */
const text = (markup: string) =>
  markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const run = (minute: number, changes: Partial<Run> = {}): Run => ({
  at: new Date(Date.UTC(2026, 11, 23, 12, minute)).toISOString(),
  commit: "01c6ab7",
  task: "chat",
  smoke: false,
  cases: 35,
  runs: 2,
  route: "anthropic/small",
  prompt: "code",
  judge: "anthropic/large",
  mean: 0.9,
  sd: 0.12,
  hard: 0,
  dollars: 0.2,
  p95: 2_600,
  ...changes,
});

beforeEach(async () => {
  await asOwner("truncate traces");
});

describe("Evals", () => {
  it("checks the visitor is an admin before it reads anything", async () => {
    requireUser.mockRejectedValueOnce(
      new Error("NEXT_HTTP_ERROR_FALLBACK;404"),
    );

    await expect(render()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(requireUser).toHaveBeenLastCalledWith("/admin/evals", "admin");
    expect(readScoreboard).not.toHaveBeenCalled();
  });

  it("says how to record a run when there is none, and shows the rest", async () => {
    const page = text(await render());

    expect(page.match(/No recorded runs yet/g)).toHaveLength(4);
    expect(page).toContain("pnpm eval --task chat --record");
    expect(page).toContain("No model calls in the last 24 hours");
    expect(page).toContain("langgraph 14 s 16.2");
    expect(page).toContain("Merged 50 in 2.8 h An hour 17.7 Reverted 0");
    expect(page).toContain("264 min, p90 333");
  });

  it("lists the runs newest first, with a line of the full ones by the same judge", async () => {
    readScoreboard.mockResolvedValueOnce([
      run(0, { mean: 0.7, judge: "anthropic/small" }),
      run(1, { mean: 0.8, hard: 1 }),
      run(2, { mean: 0.92 }),
      run(3, { mean: 0.5, smoke: true, cases: 10 }),
      run(4, { task: "triage", judge: null, p95: null, smoke: true }),
    ]);
    const markup = await render();
    const page = text(markup);

    expect(page).toContain("chat: 0.92 ± 0.03 on anthropic/small");
    expect(page).toContain(
      "23 Dec, 12:02 01c6ab7 35 × 2 full anthropic/small code anthropic/large 0.92 ± 0.03 0 $0.200 2600 ms",
    );
    expect(page).toContain(
      "triage: 0.90 ± 0.03 on anthropic/small, smoke only",
    );
    expect(page.indexOf("12:03")).toBeLessThan(page.indexOf("12:02"));
    expect(markup).toContain(
      'aria-label="Means of the last 2 full runs: 0.80, 0.92"',
    );
    // One run makes no line.
    expect(markup.match(/<polyline/g)).toHaveLength(1);
  });

  it("puts the nightly runs among the recorded ones, by date", async () => {
    readScoreboard.mockResolvedValueOnce([run(1), run(3, { mean: 0.95 })]);
    readNightlyRuns.mockResolvedValueOnce([run(2), run(4, { mean: 0.97 })]);
    const markup = await render();

    expect(text(markup)).toContain("chat: 0.97");
    expect(markup).toContain("4 full runs: 0.90, 0.90, 0.95, 0.97");
    expect(text(markup)).not.toContain("couldn&#x27;t be read");
  });

  it("shows the recorded runs when the nightly ones can't be read, and says so", async () => {
    readScoreboard.mockResolvedValueOnce([run(1)]);
    readNightlyRuns.mockResolvedValueOnce(null);
    const page = text(await render());

    expect(page).toContain("The nightly runs couldn&#x27;t be read");
    expect(page).toContain("chat: 0.90");
  });

  it("lists the 20 newest runs of a task", async () => {
    readScoreboard.mockResolvedValueOnce(
      Array.from({ length: 21 }, (_, index) => run(index)),
    );
    const page = text(await render());

    expect(page).toContain("12:20");
    expect(page).toContain("12:01");
    expect(page).not.toContain("12:00");
  });

  it("counts the last day's failed calls and the ones a fallback answered", async () => {
    const call = { person: "t", name: "chat", prompt: "p", ms: 1 };
    const error = new Error("overloaded");
    await recordTrace({ ...call, model: "claude-haiku-5-5", error });
    await recordTrace({ ...call, model: "claude-haiku-5-5" });
    await recordTrace({ ...call, model: "claude-sonnet-5-5", fallback: true });
    const page = text(await render());

    expect(page).toContain("Failed calls 1 Answered by the next model 1");
    expect(page).toContain("claude-haiku-5-5 2 1 50.0%");
    expect(page).toContain("claude-sonnet-5-5 1 0 0.0%");
  });
});
