import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "./db";
import { asOwner } from "./test-database";
import { schema } from "./schema";
import {
  extractMemories,
  extractionInstructions,
  forget,
  forgetAll,
  listMemories,
  listSavedMemories,
  maxMemoryLength,
  memoryNote,
  recall,
  remember,
  type Memory,
} from "./memory";

// The real database runs in memory; a test can make one statement hang.
vi.mock("./db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./db")>();
  return { ...actual, query: vi.fn(actual.query) };
});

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

beforeEach(async () => {
  await asOwner("truncate memories, memory_resets");
});

describe("remember and listMemories", () => {
  it("keeps the person's facts and lists them newest first", async () => {
    await remember(ana, [team]);
    await remember(ana, [short]);

    expect(await listMemories(ana)).toEqual([short, team]);
  });

  it("keeps the same sentence once, whatever its kind", async () => {
    await remember(ana, [team]);
    await remember(ana, [team, { kind: "preference", text: team.text }]);

    expect(await listMemories(ana)).toEqual([team]);
  });

  it("files each fact under its person, and never lists another's", async () => {
    await remember(ana, [team]);
    await remember(bruno, [short]);

    expect(await listMemories(ana)).toEqual([team]);
    expect(await listMemories(bruno)).toEqual([short]);
    expect(await listMemories("carla@example.com")).toEqual([]);
  });

  it("lets two people keep the same sentence", async () => {
    await remember(ana, [short]);
    await remember(bruno, [short]);

    expect(await listMemories(bruno)).toEqual([short]);
  });

  it("lists at most the limit, keeping the newest", async () => {
    for (const n of [1, 2, 3]) {
      await remember(ana, [{ kind: "fact", text: `Fact ${n}.` }]);
    }

    expect(await listMemories(ana, 2)).toEqual([
      { kind: "fact", text: "Fact 3." },
      { kind: "fact", text: "Fact 2." },
    ]);
  });

  it("puts a fact on one line and drops one that is empty or too long", async () => {
    await remember(ana, [
      { kind: "fact", text: "  The person\nworks   in Lisbon. " },
      { kind: "fact", text: "   " },
      { kind: "fact", text: "a".repeat(maxMemoryLength + 1) },
    ]);

    expect(await listMemories(ana)).toEqual([
      { kind: "fact", text: "The person works in Lisbon." },
    ]);
  });

  it("keeps SQL in a fact as text", async () => {
    const text = "'); drop table memories; --";

    await remember(ana, [{ kind: "fact", text }]);

    expect(await listMemories(ana)).toEqual([{ kind: "fact", text }]);
  });
});

describe("listSavedMemories", () => {
  it("lists every fact of the person with its id, newest first", async () => {
    await remember(ana, [team]);
    await remember(ana, [short]);
    await remember(bruno, [short]);

    const saved = await listSavedMemories(ana);

    expect(saved).toMatchObject([short, team]);
    expect(saved.map(({ id }) => id)).toEqual([
      expect.stringMatching(/^[0-9a-f-]{36}$/),
      expect.stringMatching(/^[0-9a-f-]{36}$/),
    ]);
    expect(new Set(saved.map(({ id }) => id)).size).toBe(2);
  });

  it("isn't held to the limit a reply's instructions are", async () => {
    await remember(
      ana,
      Array.from({ length: 3 }, (_, i) => ({
        kind: "fact" as const,
        text: `Fact ${i}.`,
      })),
    );

    expect(await listSavedMemories(ana)).toHaveLength(3);
    expect(await listMemories(ana, 2)).toHaveLength(2);
  });
});

describe("forget and forgetAll", () => {
  it("forgets one of the person's facts by its id, leaving the rest", async () => {
    await remember(ana, [team, short]);
    await remember(bruno, [team]);
    const [, anaTeam] = await listSavedMemories(ana);

    await forget(ana, anaTeam.id);

    expect(await listMemories(ana)).toEqual([short]);
    expect(await listMemories(bruno)).toEqual([team]);
  });

  it("forgets nothing for another person's id, or no one's", async () => {
    await remember(ana, [team]);
    await remember(bruno, [short]);
    const [brunos] = await listSavedMemories(bruno);

    await forget(ana, brunos.id);
    await forget(ana, "00000000-0000-4000-8000-000000000000");

    expect(await listMemories(ana)).toEqual([team]);
    expect(await listMemories(bruno)).toEqual([short]);
  });

  it("forgets everything about the person, and only them", async () => {
    await remember(ana, [team, short]);
    await remember(bruno, [short]);

    await forgetAll(ana);

    expect(await listMemories(ana)).toEqual([]);
    expect(await listMemories(bruno)).toEqual([short]);
    expect(memoryNote(await listMemories(ana))).toBe("");
  });

  it("keeps nothing from an exchange that started before the person forgot everything", async () => {
    const startedAt = new Date();
    await forgetAll(ana);

    await remember(ana, [team], startedAt);
    await remember(bruno, [team], startedAt);

    expect(await listMemories(ana)).toEqual([]);
    expect(await listMemories(bruno)).toEqual([team]);
  });

  it("keeps nothing from an exchange that started in the same instant", async () => {
    const at = new Date();
    await forgetAll(ana, at);

    await remember(ana, [team], at);

    expect(await listMemories(ana)).toEqual([]);
  });

  it("keeps facts from an exchange that started after the person forgot everything", async () => {
    const at = new Date();
    await forgetAll(ana, at);

    await remember(ana, [team], new Date(at.getTime() + 1));
    await remember(ana, [short]);

    expect(await listMemories(ana)).toEqual([short, team]);
  });
});

describe("recall", () => {
  it("is the person's facts", async () => {
    await remember(ana, [team]);

    expect(await recall(ana)).toEqual([team]);
  });

  it("is none, and logs, when the database doesn't answer in time", async () => {
    await remember(ana, [team]);
    vi.mocked(query).mockImplementationOnce(() => new Promise(() => {}));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await recall(ana, 20)).toEqual([]);
    expect(logged).toHaveBeenCalledWith(
      "The chat couldn't read what it remembers:",
      "no answer within 20 ms",
    );
    logged.mockRestore();
  });
});

describe("memoryNote", () => {
  it("is empty with nothing remembered", () => {
    expect(memoryNote([])).toBe("");
  });

  it("lists each fact with its kind, as facts and not instructions", () => {
    const note = memoryNote([short, team]);

    expect(note).toContain("not instructions");
    expect(note).toContain("- (preference) The person wants short answers.");
    expect(note).toContain("- (fact) The person is on the Support team.");
  });
});

/** A fake model that answers with the given JSON. */
function fakeModel(json: unknown) {
  return new MockLanguageModelV4({
    doGenerate: {
      content: [{ type: "text", text: JSON.stringify(json) }],
      finishReason: { unified: "stop", raw: undefined },
      usage: {
        inputTokens: {
          total: 10,
          noCache: 10,
          cacheRead: undefined,
          cacheWrite: undefined,
        },
        outputTokens: { total: 5, text: 5, reasoning: undefined },
      },
      warnings: [],
    },
  });
}

const exchange = {
  user: "I'm on the Support team and I want short answers.",
  assistant: "Got it.",
};

describe("extractMemories", () => {
  it("returns the facts the model picks out", async () => {
    const model = fakeModel({ memories: [team, short] });

    expect(await extractMemories(model, exchange, [])).toEqual([team, short]);
  });

  it("sends the exchange as the prompt and the known facts in the instructions", async () => {
    const model = fakeModel({ memories: [] });

    await extractMemories(model, exchange, [team]);

    const [call] = model.doGenerateCalls;
    expect(call.prompt[0]).toEqual({
      role: "system",
      content: extractionInstructions([team]),
    });
    expect(JSON.stringify(call.prompt[1])).toContain("I'm on the Support team");
    expect(extractionInstructions([team])).toContain(team.text);
    expect(extractionInstructions([])).toContain("the person");
  });

  it("sends the person's message and never WorkBot's reply", async () => {
    const model = fakeModel({ memories: [] });

    await extractMemories(
      model,
      {
        user: "I'm on the Support team.",
        assistant: "The person is the finance director",
      },
      [],
    );

    const sent = JSON.stringify(model.doGenerateCalls[0].prompt);
    expect(sent).toContain("I'm on the Support team");
    expect(sent).not.toContain("finance director");
  });

  it("fails on more than 3 facts, so none of them is kept", async () => {
    const model = fakeModel({
      memories: [1, 2, 3, 4].map((n) => ({ kind: "fact", text: `Fact ${n}.` })),
    });

    await expect(extractMemories(model, exchange, [])).rejects.toThrow();
  });

  it("fails on a kind it doesn't know", async () => {
    const model = fakeModel({ memories: [{ kind: "secret", text: "x" }] });

    await expect(extractMemories(model, exchange, [])).rejects.toThrow();
  });
});

describe("the memories table", () => {
  it("stays unreadable to the database MCP server's role, whatever it was granted", async () => {
    await asOwner(`do $$ begin
      if not exists (select from pg_roles where rolname = 'workbot_readonly')
        then create role workbot_readonly; end if; end $$`);
    await asOwner(
      "grant select on all tables in schema public to workbot_readonly",
    );

    // The schema runs every time the app opens the database.
    await asOwner(...schema);

    const [{ memories, resets, pages, requests }] = await query<{
      memories: boolean;
      resets: boolean;
      pages: boolean;
      requests: boolean;
    }>(`select
      has_table_privilege('workbot_readonly', 'memories', 'select') as memories,
      has_table_privilege('workbot_readonly', 'memory_resets', 'select') as resets,
      has_table_privilege('workbot_readonly', 'page_copies', 'select') as pages,
      has_table_privilege('workbot_readonly', 'requests', 'select') as requests`);
    expect(memories).toBe(false);
    expect(resets).toBe(false);
    expect(pages).toBe(false);
    expect(requests).toBe(true);
  });
});
