import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { asOwner } from "./test-database";
import { listRequests } from "./requests/store";
import { voiceTurn } from "./voice";
import type { Turn } from "./voice-model";

const report: Turn = {
  speaker: "caller",
  text: "The badge printer at reception is out of labels.",
};
const question: Turn = {
  speaker: "workbot",
  text: "Are visitors waiting for badges right now?",
};
const answer: Turn = {
  speaker: "caller",
  text: "Yes, there's a queue, we need it sorted today.",
};

const triaged = {
  title: "Restock labels for the reception badge printer",
  details:
    "The badge printer at reception is out of labels and visitors are queueing for badges. It needs sorting today.",
  team: "operations",
  priority: "high",
} as const;

/** A model that answers each call with the next of `replies`, as JSON. */
function scriptedModel(...replies: unknown[]) {
  const queue = [...replies];
  return new MockLanguageModelV4({
    doGenerate: async () => {
      if (!queue.length) throw new Error("The script has no more replies.");
      return {
        content: [{ type: "text", text: JSON.stringify(queue.shift()) }],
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
      };
    },
  });
}

/** A model whose call fails, as when Anthropic doesn't answer. */
function downModel() {
  return new MockLanguageModelV4({
    doGenerate: async () => {
      throw new Error("Overloaded");
    },
  });
}

beforeEach(async () => {
  await asOwner("truncate requests cascade");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("voiceTurn", () => {
  it("asks a question, then files the caller's words and names where they went", async () => {
    const model = scriptedModel(
      { say: question.text, done: false },
      { say: "Thanks, I'll get that restocked for you.", done: true },
      triaged,
    );

    const first = await voiceTurn([report], model);
    expect(first).toEqual({ ok: true, say: question.text, request: null });
    expect(await listRequests()).toEqual([]);

    const second = await voiceTurn([report, question, answer], model);
    const [filed] = await listRequests();
    expect(second).toEqual({
      ok: true,
      say: `Thanks, I'll get that restocked for you. It's with the Operations team as "${triaged.title}".`,
      request: filed,
    });
    expect(filed).toMatchObject({ ...triaged, status: "open" });

    // The model saw the call as a conversation, then triage saw only the
    // caller's words.
    const [, line, triage] = model.doGenerateCalls;
    expect(line.prompt.filter((m) => m.role !== "system")).toHaveLength(3);
    const triagePrompt = JSON.stringify(triage.prompt);
    expect(triagePrompt).toContain(report.text);
    expect(triagePrompt).toContain(answer.text);
    expect(triagePrompt).not.toContain(question.text);
  });

  it("files without asking the model once WorkBot has asked 2 questions", async () => {
    const model = scriptedModel(triaged);
    const turns: Turn[] = [report, question, answer, question, answer];

    const result = await voiceTurn(turns, model);

    expect(result).toMatchObject({
      ok: true,
      say: `Thanks, that's everything I need. It's with the Operations team as "${triaged.title}".`,
    });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(await listRequests()).toHaveLength(1);
  });

  it.each([
    ["it", "the IT team"],
    ["finance", "the Finance team"],
  ] as const)(
    "names the %s team as %s in its last line",
    async (team, name) => {
      const model = scriptedModel(
        { say: "Thanks.", done: true },
        { ...triaged, team },
      );

      const result = await voiceTurn([report], model);

      expect(result).toMatchObject({
        ok: true,
        say: `Thanks. It's with ${name} as "${triaged.title}".`,
        request: { team },
      });
      expect((await listRequests())[0]).toMatchObject({ team });
    },
  );

  it("files nothing when the filing limit refuses", async () => {
    const model = scriptedModel({ say: "Thanks.", done: true }, triaged);
    const canFile = vi.fn(async () => ({ allowed: false, retryAfter: 42 }));

    const result = await voiceTurn([report], model, { canFile });

    expect(result).toEqual({ ok: false, reason: "limited", retryAfter: 42 });
    expect(canFile).toHaveBeenCalledOnce();
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(await listRequests()).toEqual([]);
  });

  it("doesn't take the filing limit for a question", async () => {
    const canFile = vi.fn(async () => ({ allowed: true, retryAfter: 1 }));

    await voiceTurn([report], scriptedModel({ say: "Where?", done: false }), {
      canFile,
    });

    expect(canFile).not.toHaveBeenCalled();
  });

  it.each([
    ["too long", "a".repeat(301)],
    ["blank", "   "],
  ])("is rejected when the model's line is %s", async (_, say) => {
    const line = { say, done: false };

    expect(await voiceTurn([report], scriptedModel(line))).toEqual({
      ok: false,
      reason: "rejected",
    });
  });

  it("is rejected, filing nothing, when the triage isn't a valid request", async () => {
    const model = scriptedModel(
      { say: "Thanks.", done: true },
      { ...triaged, team: "marketing" },
    );

    expect(await voiceTurn([report], model)).toEqual({
      ok: false,
      reason: "rejected",
    });
    expect(await listRequests()).toEqual([]);
  });

  it("is unavailable when the model doesn't answer", async () => {
    expect(await voiceTurn([report], downModel())).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });

  it("refuses a call whose last turn isn't the caller's", async () => {
    await expect(
      voiceTurn([report, question], scriptedModel()),
    ).rejects.toThrow(/last turn/);
  });
});
