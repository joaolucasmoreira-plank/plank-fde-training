// Rehearses the chat's outages on the real APIs: run with `pnpm test:live`,
// never `pnpm test`. The Gemini one is skipped without its key.
import { expect, it, vi } from "vitest";
import { readingTools } from "./tools";

const settings = vi.hoisted(() => ({ outage: "", routes: "" }));
vi.mock("./config", async (importOriginal) => {
  const { config } = await importOriginal<typeof import("./config")>();
  return {
    config: new Proxy(config, {
      get: (target, key) =>
        Reflect.get(key in settings ? settings : target, key),
    }),
  };
});

/** Asks the chat with OUTAGE set: what it streams, and the calls it traced. */
async function chatWith(outage: string) {
  settings.outage = outage;
  vi.resetModules();
  const { chatTools, streamReply } = await import("./chat");
  const { query } = await import("./db");
  const { asOwner } = await import("./test-database");
  const { withTrace } = await import("./tracing");
  await asOwner("truncate traces");
  const response = await withTrace({ person: "test" }, () =>
    streamReply({
      messages: [
        {
          id: "m1",
          role: "user",
          parts: [{ type: "text", text: "What is 1234 * 5678?" }],
        },
      ],
      tools: chatTools(readingTools(), "agent"),
      system: { id: "workbot/system@test", text: "Use the calculator." },
      log: () => {},
    }),
  );
  const text = await response.text();
  const traces = await query<{ model: string; error: string | null }>(
    "select model, error from traces order by seq",
  );
  return { text, traces };
}
const { config } = await import("./config");
const down = (model: string) => ({
  model,
  error: `Simulated outage of ${model}`,
});

it("answers from Sonnet when Haiku is down", async () => {
  const { text, traces } = await chatWith("claude-haiku-5-5");

  expect(text).toMatch(/7,?006,?652/);
  expect(traces.slice(0, 2)).toEqual([
    down("claude-haiku-5-5"),
    { model: "claude-sonnet-5-5", error: null },
  ]);
});

it.skipIf(config.geminiApiKey === undefined)(
  "answers from Gemini when Anthropic is down",
  async () => {
    const { text, traces } = await chatWith("anthropic");

    expect(text).toMatch(/7,?006,?652/);
    expect(traces.slice(0, 3)).toEqual([
      down("claude-haiku-5-5"),
      down("claude-sonnet-5-5"),
      { model: "gemini-3.5-flash-lite", error: null },
    ]);
  },
);

it("says it can't reach a model when all are down", async () => {
  const { text } = await chatWith("anthropic,google");

  expect(text).toContain("WorkBot cannot reach its model right now.");
  expect(text).not.toContain("Simulated outage");
});
