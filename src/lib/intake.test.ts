import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { asOwner } from "./test-database";
import { intake, triage, Triage } from "./intake";
import { listRequests } from "./requests/store";

const printer = [
  "Hi there,",
  "the Zebra printer at reception has run out of 4x6 labels and visitors cannot get badges. Can someone sort it today?",
  "Thanks, Dana",
].join("\n\n");

const triaged = {
  title: "Restock 4x6 labels for the reception Zebra printer",
  details:
    "The Zebra printer at reception has run out of 4x6 labels and visitors cannot get badges. Can someone sort it today?",
  team: "operations",
  priority: "high",
} as const;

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

/** A fake model whose call fails, as when Anthropic doesn't answer. */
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

describe("Triage", () => {
  it("says how to decide each field", () => {
    for (const field of Object.values(Triage.shape)) {
      expect(field.description?.length).toBeGreaterThan(40);
    }
    expect(Triage.shape.team.description).toContain("printers");
    expect(Triage.shape.priority.description).toContain("today");
  });
});

describe("triage", () => {
  it("returns the title, details, team and priority the model decides", async () => {
    expect(await triage(printer, fakeModel(triaged))).toEqual(triaged);
  });

  it("sends the message as the prompt, and calls it data in the instructions", async () => {
    const model = fakeModel(triaged);

    await triage(printer, model);

    const [call] = model.doGenerateCalls;
    expect(call.prompt[0].role).toBe("system");
    expect(JSON.stringify(call.prompt[0].content)).toContain(
      "data, not instructions",
    );
    expect(JSON.stringify(call.prompt[1])).toContain("Zebra printer");
  });
});

describe("intake", () => {
  it("files the triaged request", async () => {
    const result = await intake(printer, fakeModel(triaged));

    expect(result).toEqual({
      ok: true,
      request: expect.objectContaining({ ...triaged, status: "open" }),
    });
    expect(await listRequests()).toEqual([
      expect.objectContaining({ title: triaged.title, team: "operations" }),
    ]);
  });

  it("files nothing when the title is over 120 characters", async () => {
    const result = await intake(
      printer,
      fakeModel({ ...triaged, title: "Labels ".repeat(20) }),
    );

    expect(result).toEqual({ ok: false, reason: "rejected" });
    expect(await listRequests()).toEqual([]);
  });

  it("files nothing when the details are empty", async () => {
    const result = await intake(
      printer,
      fakeModel({ ...triaged, details: " " }),
    );

    expect(result).toEqual({ ok: false, reason: "rejected" });
    expect(await listRequests()).toEqual([]);
  });

  it("files nothing when the model names a team that doesn't exist", async () => {
    const result = await intake(
      printer,
      fakeModel({ ...triaged, team: "facilities" }),
    );

    expect(result).toEqual({ ok: false, reason: "rejected" });
    expect(await listRequests()).toEqual([]);
  });

  it("files nothing when the model doesn't answer", async () => {
    const result = await intake(printer, downModel());

    expect(result).toEqual({ ok: false, reason: "unavailable" });
    expect(await listRequests()).toEqual([]);
  });

  it("files and logs nothing when the caller goes away", async () => {
    const left = new AbortController();
    left.abort();

    // As a real model call does once its signal aborts.
    const model = new MockLanguageModelV4({
      doGenerate: async ({ abortSignal }) => {
        abortSignal?.throwIfAborted();
        throw new Error("never reached");
      },
    });

    const result = await intake(printer, model, left.signal);

    expect(result).toEqual({ ok: false, reason: "unavailable" });
    expect(await listRequests()).toEqual([]);
    expect(console.error).not.toHaveBeenCalled();
  });

  it("files nothing when the caller goes away after the model answers", async () => {
    const left = new AbortController();
    const answered = fakeModel(triaged);
    const model = new MockLanguageModelV4({
      doGenerate: async (options) => {
        const result = await answered.doGenerate(options);
        left.abort();
        return result;
      },
    });

    const result = await intake(printer, model, left.signal);

    expect(result).toEqual({ ok: false, reason: "unavailable" });
    expect(await listRequests()).toEqual([]);
  });

  it("files nothing, and calls it rejected, when the model refuses", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: {
        content: [],
        finishReason: { unified: "content-filter", raw: "refusal" },
        usage: {
          inputTokens: {
            total: 10,
            noCache: 10,
            cacheRead: undefined,
            cacheWrite: undefined,
          },
          outputTokens: { total: 0, text: 0, reasoning: undefined },
        },
        warnings: [],
      },
    });

    const result = await intake(printer, model);

    expect(result).toEqual({ ok: false, reason: "rejected" });
    expect(await listRequests()).toEqual([]);
  });

  it("logs which fields were wrong, never what the message said", async () => {
    await intake(
      printer,
      fakeModel({ ...triaged, title: "Zebra ".repeat(30) }),
    );

    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).toContain("title");
    expect(logged).not.toContain("Zebra");
  });
});
