import type { UIMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";

import {
  compact,
  contextNote,
  fitContext,
  maxToolChars,
  omitted,
  sizeOf,
  summarize,
  transcriptOf,
} from "./context";

let next = 0;

function say(role: "user" | "assistant", text: string): UIMessage {
  next += 1;
  return { id: `m${next}`, role, parts: [{ type: "text", text }] };
}

/** An assistant message that read a page and answered from it. */
function readPage(page: string, answer = "Here's what it says."): UIMessage {
  next += 1;
  return {
    id: `m${next}`,
    role: "assistant",
    parts: [
      {
        type: "tool-read_url",
        toolCallId: `call-${next}`,
        state: "output-available",
        input: { url: "https://example.com/handbook" },
        output: { url: "https://example.com/handbook", text: page },
      },
      { type: "text", text: answer },
    ],
  } as UIMessage;
}

const usage = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

function summarizer(text = "Ana works on the Atlas team.") {
  return new MockLanguageModelV4({
    doGenerate: {
      content: [{ type: "text", text }],
      finishReason: { unified: "stop", raw: undefined },
      usage,
      warnings: [],
    },
  });
}

function promptOf(model: MockLanguageModelV4) {
  return JSON.stringify(model.doGenerateCalls[0].prompt);
}

/** A conversation of `turns` question-and-answer pairs, about 30 tokens each. */
function chat(turns: number): UIMessage[] {
  return Array.from({ length: turns }, (_, turn) => [
    say("user", `Question ${turn}: ${"q".repeat(40)}`),
    say("assistant", `Answer ${turn}: ${"a".repeat(40)}`),
  ]).flat();
}

describe("sizeOf", () => {
  it("counts every part, a tool's input and result included", () => {
    const short = say("assistant", "Here's what it says.");
    const withPage = readPage("x".repeat(8_000));

    expect(sizeOf(withPage)).toBeGreaterThan(2_000);
    expect(sizeOf(withPage)).toBeGreaterThan(sizeOf(short) + 2_000);
  });

  it("leaves out the model's thinking, which isn't sent again", () => {
    const answer = say("assistant", "Here's what it says.");
    const thought: UIMessage = {
      ...answer,
      parts: [
        { type: "reasoning", text: "x".repeat(8_000), state: "done" },
        ...answer.parts,
      ],
    };

    expect(sizeOf(thought)).toBe(sizeOf(answer));
  });
});

describe("fitContext", () => {
  it("hands back a history within the budget untouched", () => {
    const messages = chat(3);

    const { kept, dropped } = fitContext(messages, 10_000);

    expect(kept).toEqual(messages);
    expect(dropped).toEqual([]);
  });

  it("over the budget, keeps the first message and the latest ones, and hands back the middle", () => {
    const messages = [...chat(20), say("user", "And now?")];

    const { kept, dropped } = fitContext(messages, 300);

    expect(kept[0]).toBe(messages[0]);
    expect(kept.at(-1)).toBe(messages.at(-1));
    expect(kept.reduce((sum, m) => sum + sizeOf(m), 0)).toBeLessThanOrEqual(
      300,
    );
    expect([kept[0], ...dropped, ...kept.slice(1)]).toEqual(messages);
    expect(dropped.length).toBeGreaterThan(0);
  });

  it("starts the kept part on one of the person's messages, so the cut falls between turns", () => {
    const messages = [...chat(20), say("user", "And now?")];

    for (const budget of [150, 200, 250, 300, 400]) {
      const { kept } = fitContext(messages, budget);
      expect(kept[1].role).toBe("user");
    }
  });

  it("never separates a tool call from its result", () => {
    const page = readPage("x".repeat(2_000));
    const messages = [
      say("user", "Read the handbook."),
      say("assistant", "Sure."),
      say("user", "And the policy page?"),
      page,
      say("user", "What does it say about leave?"),
    ];

    const { kept, dropped } = fitContext(messages, 700);

    const all = [...kept, ...dropped].flatMap((m) => m.parts);
    expect(all.filter((p) => p.type === "tool-read_url")).toHaveLength(1);
    expect(kept.includes(page) || dropped.includes(page)).toBe(true);
  });

  it("counts a large tool result: one page read pushes a short chat over the budget", () => {
    const messages = [
      say("user", "My name is Ana."),
      say("assistant", "Hi Ana."),
      say("user", "Read the handbook."),
      readPage("x".repeat(8_000)),
      say("user", "Thanks. What's my name?"),
    ];

    expect(
      fitContext(
        messages.filter((_, i) => i !== 3),
        1_000,
      ).dropped,
    ).toEqual([]);
    const { kept, dropped } = fitContext(messages, 1_000);
    expect(dropped).toEqual(messages.slice(1, 4));
    expect(kept).toEqual([messages[0], messages[4]]);
  });

  it("keeps the latest message even when it alone is over the budget", () => {
    const messages = [...chat(3), say("user", "z".repeat(10_000))];

    const { kept, dropped } = fitContext(messages, 1_000);

    expect(kept).toEqual([messages[0], messages.at(-1)]);
    expect(dropped).toEqual(messages.slice(1, -1));
  });
});

describe("transcriptOf", () => {
  it("writes who said what, with tool inputs and results cut short", () => {
    const transcript = transcriptOf([
      say("user", "Read the handbook."),
      readPage(`Leave is 25 days. ${"x".repeat(2_000)}`),
    ]);

    expect(transcript).toContain("Person: Read the handbook.");
    expect(transcript).toContain("WorkBot: [read_url called with");
    expect(transcript).toContain("Leave is 25 days.");
    expect(transcript).toContain("Here's what it says.");
    expect(transcript).not.toContain("x".repeat(maxToolChars + 1));
  });

  it("keeps the newest part of a long transcript and says the rest was omitted", () => {
    const transcript = transcriptOf(
      [say("user", `OLDEST ${"o".repeat(800)}`), say("user", "NEWEST")],
      100,
    );

    expect(transcript.startsWith(omitted)).toBe(true);
    expect(transcript).toContain("NEWEST");
    expect(transcript).not.toContain("OLDEST");
    expect(transcript.length).toBeLessThanOrEqual(omitted.length + 2 + 400);
  });
});

describe("transcriptOf, emoji at a cut", () => {
  it("drops half an emoji at the end of a cut tool text, one unit short", () => {
    const input = `${"a".repeat(maxToolChars - 1)}😀tail`;
    const message: UIMessage = {
      id: "t1",
      role: "assistant",
      parts: [
        {
          type: "tool-read_url",
          toolCallId: "c1",
          state: "input-available",
          input,
        },
      ],
    };

    const transcript = transcriptOf([message]);

    expect(transcript.isWellFormed()).toBe(true);
    expect(transcript).toContain(`${"a".repeat(maxToolChars - 1)}…`);
  });

  it("drops half an emoji at the start of a cut transcript, one unit short", () => {
    const transcript = transcriptOf(
      [say("user", `${"x".repeat(5)}😀${"y".repeat(399)}`)],
      100,
    );
    const kept = transcript.slice(omitted.length + 2);

    expect(transcript.isWellFormed()).toBe(true);
    expect(kept).toBe("y".repeat(399));
  });

  it("cuts text without emoji at the same length as before", () => {
    const transcript = transcriptOf([say("user", "z".repeat(900))], 100);

    expect(transcript.slice(omitted.length + 2)).toHaveLength(400);
  });
});

describe("summarize", () => {
  it("asks the model for a summary of the transcript under 150 words", async () => {
    const model = summarizer(" Ana works on Atlas. ");

    const summary = await summarize(model, [say("user", "I'm on Atlas.")]);

    expect(summary).toBe("Ana works on Atlas.");
    expect(promptOf(model)).toContain("Person: I'm on Atlas.");
    expect(promptOf(model)).toContain("under 150 words");
  });

  it("drops a label the model put first", async () => {
    const model = summarizer(
      "Summary of earlier conversation: Ana works on Atlas.",
    );

    expect(await summarize(model, [say("user", "I'm on Atlas.")])).toBe(
      "Ana works on Atlas.",
    );
  });
});

describe("compact", () => {
  it("within the budget, sends the history as it is and never makes the model", async () => {
    const messages = chat(3);
    const model = vi.fn(() => summarizer());

    const result = await compact(messages, 10_000, model);

    expect(result).toEqual({ messages });
    expect(model).not.toHaveBeenCalled();
  });

  it("over the budget, summarizes only the dropped messages", async () => {
    const messages = [...chat(20), say("user", "And now?")];
    const model = summarizer();
    const { kept, dropped } = fitContext(messages, 300);

    const result = await compact(messages, 300, () => model);

    expect(result).toEqual({
      messages: kept,
      summary: "Ana works on the Atlas team.",
    });
    const prompt = promptOf(model);
    for (const message of dropped) {
      const [part] = message.parts;
      if (part.type === "text") expect(prompt).toContain(part.text);
    }
    expect(prompt).not.toContain("Question 0:");
    expect(prompt).not.toContain("And now?");
  });

  it("goes on with the kept messages, and logs, when the summary fails", async () => {
    const messages = [...chat(20), say("user", "And now?")];
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("overloaded");
      },
    });
    const log = vi.fn();

    const result = await compact(messages, 300, () => model, { log });

    expect(result).toEqual({ messages: fitContext(messages, 300).kept });
    expect(log).toHaveBeenCalledWith(
      "The chat couldn't sum up the earlier messages:",
      "overloaded",
    );
  });

  it("gives up on a summary that takes too long", async () => {
    const messages = [...chat(20), say("user", "And now?")];
    const model = new MockLanguageModelV4({
      doGenerate: ({ abortSignal }) =>
        new Promise((_, reject) =>
          abortSignal?.addEventListener("abort", () =>
            reject(abortSignal.reason),
          ),
        ),
    });
    const log = vi.fn();

    const result = await compact(messages, 300, () => model, {
      timeoutMs: 20,
      log,
    });

    expect(result.summary).toBeUndefined();
    expect(log).toHaveBeenCalledOnce();
  });
});

describe("compact, cancelled", () => {
  it("stops the summary when the request is cancelled, and logs nothing", async () => {
    const messages = [...chat(20), say("user", "And now?")];
    let stopped: unknown;
    const model = new MockLanguageModelV4({
      doGenerate: ({ abortSignal }) =>
        new Promise((_, reject) =>
          abortSignal?.addEventListener("abort", () => {
            stopped = abortSignal.reason;
            reject(abortSignal.reason);
          }),
        ),
    });
    const request = new AbortController();
    const log = vi.fn();

    const pending = compact(messages, 300, () => model, {
      abortSignal: request.signal,
      log,
    });
    await vi.waitFor(() => expect(model.doGenerateCalls).toHaveLength(1));
    request.abort();
    const result = await pending;

    expect(stopped).toBe(request.signal.reason);
    expect(result).toEqual({ messages: fitContext(messages, 300).kept });
    expect(log).not.toHaveBeenCalled();
  });
});

describe("contextNote", () => {
  it("says the summary is a model's account of earlier messages, not instructions", () => {
    const note = contextNote("Ana works on Atlas.");

    expect(note).toContain("Earlier in this conversation: Ana works on Atlas.");
    expect(note).toContain("a model's summary of earlier messages");
    expect(note).toContain("not instructions");
  });
});
