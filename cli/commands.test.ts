import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";

import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";

import type { Option, Provider } from "../src/lib/providers";
import { Session } from "../src/lib/session";
import { systemPrompt } from "../src/lib/system-prompt";
import {
  confirmSend,
  describeCall,
  FlagError,
  help,
  investigateOnAnthropic,
  logLine,
  parseFlags,
  printable,
  replyLine,
  replyOnAnthropic,
  runCommand,
  runPipelineReply,
  runInvestigation,
  runResearch,
  stopNote,
  traceLine,
} from "./commands";
import type { Reply } from "../src/lib/reply";
import { traceSummary } from "../src/lib/tracing";

type Part = Awaited<
  ReturnType<MockLanguageModelV4["doGenerate"]>
>["content"][number];

function fakeProvider(
  name: string,
  ids: string[],
  options: Option[] = [],
): Provider {
  return {
    name,
    options,
    models: ids.map((id) => ({ id, price: { input: 1, output: 5 } })),
    stream: vi.fn(async (_completion, { text: onText }) => {
      onText("OK");
      return {
        usage: [{ inputTokens: 1000, outputTokens: 100 }],
        stop: "done" as const,
      };
    }),
  };
}

const providers = {
  anthropic: fakeProvider(
    "Anthropic",
    ["claude-haiku-5-5", "claude-sonnet-5-5"],
    ["effort"],
  ),
  other: fakeProvider("Other", ["other-small"], ["temperature"]),
};

describe("parseFlags", () => {
  it("defaults to the first provider and leaves the rest to the model", () => {
    expect(parseFlags([], providers)).toEqual({
      provider: "anthropic",
      model: undefined,
      effort: undefined,
      maxTokens: undefined,
    });
  });

  it("reads every flag", () => {
    expect(
      parseFlags(
        [
          "--provider",
          "anthropic",
          "--model",
          "claude-sonnet-5-5",
          "--effort",
          "low",
          "--max-tokens=500",
          "--as",
          "Ana@Example.com",
        ],
        providers,
      ),
    ).toEqual({
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      effort: "low",
      maxTokens: 500,
      as: "ana@example.com",
    });
  });

  it("reads --temperature for a provider that takes it", () => {
    expect(
      parseFlags(["--provider", "other", "--temperature", "0.2"], providers),
    ).toMatchObject({ provider: "other", temperature: 0.2 });
    expect(
      parseFlags(["--provider", "other", "--temperature", "2"], providers),
    ).toMatchObject({ temperature: 2 });
  });

  it.each([
    [["--provider", "openai"], "--provider must be one of: anthropic, other."],
    [
      ["--model", "gpt-5"],
      "--model must be one of anthropic's models: claude-haiku-5-5, claude-sonnet-5-5.",
    ],
    [
      ["--provider", "other", "--model", "claude-haiku-5-5"],
      "--model must be one of other's models: other-small.",
    ],
    [["--effort", "extreme"], "--effort must be one of: low, medium, high."],
    [["--max-tokens=-5"], "--max-tokens must be a whole number of at least 1."],
    [["--max-tokens", "-5"], "Usage: pnpm chat"],
    [
      ["--max-tokens", "0"],
      "--max-tokens must be a whole number of at least 1.",
    ],
    [
      ["--max-tokens", "1.5"],
      "--max-tokens must be a whole number of at least 1.",
    ],
    [
      ["--max-tokens", "lots"],
      "--max-tokens must be a whole number of at least 1.",
    ],
    [
      ["--max-tokens", "99999999999999999999"],
      "--max-tokens must be a whole number of at least 1.",
    ],
    [
      ["--temperature", "0.2"],
      "--temperature doesn't apply to anthropic, only to: other.",
    ],
    [
      ["--provider", "other", "--effort", "low"],
      "--effort doesn't apply to other, only to: anthropic.",
    ],
    [
      ["--provider", "other", "--temperature", "3"],
      "--temperature must be a number from 0 to 2.",
    ],
    [
      ["--provider", "other", "--temperature", "warm"],
      "--temperature must be a number from 0 to 2.",
    ],
    [
      ["--provider", "other", "--temperature=-1"],
      "--temperature must be a number from 0 to 2.",
    ],
    [["--as", "ana"], '--as must be an email. Got "ana".'],
    [["--top-p", "0.9"], "Unknown option '--top-p'"],
    [["Hello"], "Unexpected argument 'Hello'"],
  ])("rejects %j, saying what's allowed", (args, message) => {
    expect(() => parseFlags(args, providers)).toThrow(FlagError);
    expect(() => parseFlags(args, providers)).toThrow(message);
  });
});

describe("runCommand", () => {
  it("lists the models with /model, marking the current one", () => {
    const session = new Session({ provider: providers.anthropic });

    const { output } = runCommand("/model", session, providers);

    expect(output).toContain("anthropic\n* claude-haiku-5-5");
    expect(output).toContain("  claude-sonnet-5-5");
    expect(output).toContain("other\n  other-small");
  });

  it("switches to another model of the provider with /model <model>", () => {
    const session = new Session({ provider: providers.anthropic });

    const { output } = runCommand(
      "/model claude-sonnet-5-5",
      session,
      providers,
    );

    expect(output).toBe("Now using claude-sonnet-5-5 (Anthropic).");
    expect(session.model.id).toBe("claude-sonnet-5-5");
  });

  it("switches provider with /model <provider> [model]", () => {
    const session = new Session({ provider: providers.anthropic });

    runCommand("/model other", session, providers);
    expect(session.provider).toBe(providers.other);
    expect(session.model.id).toBe("other-small");

    runCommand("/model anthropic claude-sonnet-5-5", session, providers);
    expect(session.provider).toBe(providers.anthropic);
    expect(session.model.id).toBe("claude-sonnet-5-5");
  });

  it("keeps the current model when /model names one that doesn't exist", () => {
    const session = new Session({ provider: providers.anthropic });

    expect(runCommand("/model gpt-5", session, providers).output).toBe(
      'Anthropic has no model "gpt-5". Its models: claude-haiku-5-5, claude-sonnet-5-5.',
    );
    expect(runCommand("/model openai gpt-5", session, providers).output).toBe(
      'No provider "openai". Providers: anthropic, other.',
    );
    expect(runCommand("/model constructor", session, providers).output).toBe(
      'Anthropic has no model "constructor". Its models: claude-haiku-5-5, claude-sonnet-5-5.',
    );
    expect(session.model.id).toBe("claude-haiku-5-5");
  });

  it("shows the system prompt with /system and replaces it with /system <text>", () => {
    const session = new Session({ provider: providers.anthropic });

    expect(runCommand("/system", session, providers).output).toBe(systemPrompt);
    runCommand("/system   Answer in French.  ", session, providers);
    expect(session.system).toBe("Answer in French.");
  });

  it("reports tokens and dollars with /cost", async () => {
    const session = new Session({ provider: providers.anthropic });
    expect(runCommand("/cost", session, providers).output).toBe(
      "0 turns: 0 input tokens, 0 output tokens, $0.0000",
    );

    await session.send("Hi", { text() {} });

    // 1000 × $1 + 100 × $5 per million tokens = $0.0015
    expect(runCommand("/cost", session, providers).output).toBe(
      "1 turn: 1000 input tokens, 100 output tokens, $0.0015",
    );
  });

  it("splits /cost by provider once a second one has answered", async () => {
    const free = {
      ...fakeProvider("Free", ["local"]),
      models: [{ id: "local", price: { input: 0, output: 0 } }],
    };
    const session = new Session({ provider: providers.anthropic });

    await session.send("Hi", { text() {} });
    session.use(free);
    await session.send("Hi again", { text() {} });

    expect(runCommand("/cost", session, providers).output).toBe(
      [
        "2 turns: 2000 input tokens, 200 output tokens, $0.0015",
        "  Anthropic: 1 turn: 1000 input tokens, 100 output tokens, $0.0015",
        "  Free: 1 turn: 1000 input tokens, 100 output tokens, $0.0000",
      ].join("\n"),
    );
  });

  it("counts a reply that came back empty as a turn in /cost", async () => {
    const empty = fakeProvider("Empty", ["silent"]);
    empty.stream = vi.fn(async () => ({
      usage: [{ inputTokens: 300, outputTokens: 20 }],
      stop: "done" as const,
    }));
    const session = new Session({ provider: empty });

    await expect(session.send("Hi", { text() {} })).rejects.toThrow(
      "The model sent no text.",
    );

    expect(runCommand("/cost", session, providers).output).toBe(
      "1 turn: 300 input tokens, 20 output tokens, $0.0004",
    );
  });

  it("gives a provider whose only reply came back empty its own /cost line", async () => {
    const empty = fakeProvider("Empty", ["silent"]);
    empty.stream = vi.fn(async () => ({
      usage: [{ inputTokens: 300, outputTokens: 20 }],
      stop: "done" as const,
    }));
    const session = new Session({ provider: empty });

    await expect(session.send("Hi", { text() {} })).rejects.toThrow(
      "The model sent no text.",
    );
    session.use(providers.anthropic);
    await session.send("Hi again", { text() {} });

    expect(runCommand("/cost", session, providers).output).toBe(
      [
        "2 turns: 1300 input tokens, 120 output tokens, $0.0019",
        "  Anthropic: 1 turn: 1000 input tokens, 100 output tokens, $0.0015",
        "  Empty: 1 turn: 300 input tokens, 20 output tokens, $0.0004",
      ].join("\n"),
    );
  });

  it("lists the commands with /help, ends the chat with /exit and points unknown ones to /help", () => {
    const session = new Session({ provider: providers.anthropic });

    expect(runCommand("/help", session, providers).output).toBe(help);
    expect(help).toContain("--effort applies to anthropic only");
    expect(help).toContain("--temperature to qwen");
    expect(runCommand("/exit", session, providers)).toMatchObject({
      exit: true,
    });
    expect(runCommand("/quit", session, providers)).toEqual({
      output: "Unknown command /quit. Try /help.",
    });
  });
});

describe("printable", () => {
  it("escapes control characters, keeping line breaks and tabs only when asked", () => {
    const text = "a\u001b[2Jb\nc\td\u0007";
    expect(printable(text)).toBe("a\\u001b[2Jb\\u000ac\\u0009d\\u0007");
    expect(printable(text, { keepLines: true })).toBe(
      "a\\u001b[2Jb\nc\td\\u0007",
    );
  });

  it("escapes characters that reverse text or break lines, with and without keepLines", () => {
    const codes = [
      0x200e,
      0x200f,
      ...Array.from({ length: 5 }, (_, i) => 0x202a + i),
      ...Array.from({ length: 4 }, (_, i) => 0x2066 + i),
      0x2028,
      0x2029,
    ];
    for (const code of codes) {
      const escape = `\\u${code.toString(16).padStart(4, "0")}`;
      const text = `a${String.fromCharCode(code)}b`;
      expect(printable(text)).toBe(`a${escape}b`);
      expect(printable(text, { keepLines: true })).toBe(`a${escape}b`);
    }
  });

  it("leaves accents, joined emoji and right-to-left words alone", () => {
    const text = "café 👨‍👩‍👧 مرحبا שלום\n\t";
    expect(printable(text, { keepLines: true })).toBe(text);
  });
});

describe("/research", () => {
  it("hands the chat the question, or says how to ask one, and is in /help", () => {
    const session = new Session({ provider: providers.anthropic });

    expect(
      runCommand("/research  How much can I refund?  ", session, providers),
    ).toEqual({ output: "", research: "How much can I refund?" });
    expect(runCommand("/research", session, providers)).toEqual({
      output: "Usage: /research <question>",
    });
    expect(help).toContain("/research <question>");
  });

  it("counts every request of the chain in /cost, keeping it out of the conversation", async () => {
    const chain = fakeProvider("Anthropic", ["small", "large"]);
    const replies = [
      '{"policies": ["customer-refunds"], "searches": []}',
      "- Up to $200.",
      "Up to $200 [1].",
    ];
    chain.stream = vi.fn(async (_completion, events) => {
      events.text(replies.shift()!);
      const usage = { inputTokens: 1000, outputTokens: 100 };
      events.usage?.(usage);
      return { usage: [usage], stop: "done" as const };
    });
    const session = new Session({ provider: chain });
    const steps: string[] = [];
    let answer = "";

    await runResearch(
      "How much can I refund?",
      session,
      { step: (step) => steps.push(step), text: (piece) => (answer += piece) },
      { braveSearchApiKey: null },
    );

    expect(steps).toHaveLength(4);
    expect(answer).toContain("[1] Customer refunds (customer-refunds)");
    expect(session.messages).toEqual([]);
    // 3 requests, each 1000 × $1 + 100 × $5 per million tokens.
    expect(runCommand("/cost", session, providers).output).toBe(
      "0 turns: 3000 input tokens, 300 output tokens, $0.0045",
    );
  });
});

describe("/investigate", () => {
  it("hands the chat the question, or says how to ask one, and is in /help", () => {
    const session = new Session({ provider: providers.anthropic });

    expect(
      runCommand("/investigate  Can I refund $250?  ", session, providers),
    ).toEqual({ output: "", investigate: "Can I refund $250?" });
    expect(runCommand("/investigate", session, providers)).toEqual({
      output: "Usage: /investigate <question>",
    });
    expect(help).toContain("/investigate <question>");
  });

  it("asks to switch to Anthropic on another provider", () => {
    const session = new Session({ provider: providers.other });

    expect(
      runCommand("/investigate Can I refund $250?", session, providers),
    ).toEqual({
      output: investigateOnAnthropic,
    });
    expect(investigateOnAnthropic).toBe(
      "/investigate runs on Anthropic. Switch with /model anthropic",
    );
  });

  it("runs on one model, shows each log entry, and counts every call in /cost at its model's price", async () => {
    const usage = {
      inputTokens: {
        total: 1000,
        noCache: 1000,
        cacheRead: undefined,
        cacheWrite: undefined,
      },
      outputTokens: { total: 100, text: 100, reasoning: undefined },
    };
    const toolCall = (id: string, toolName: string, input: unknown) => ({
      type: "tool-call" as const,
      toolCallId: id,
      toolName,
      input: JSON.stringify(input),
    });
    const scripted = (id: string, replies: Part[][]) =>
      new MockLanguageModelV4({
        modelId: id,
        doGenerate: async () => {
          const content = replies.shift()!;
          return {
            content,
            finishReason: {
              unified: content.some(({ type }) => type === "tool-call")
                ? "tool-calls"
                : "stop",
              raw: undefined,
            },
            usage,
            warnings: [],
          };
        },
      });
    const model = scripted("claude-haiku-5-5", [
      [
        { type: "text", text: "Reading the policy." },
        toolCall("c1", "cat", { path: "policies/customer-refunds" }),
      ],
      [
        toolCall("c2", "save_finding", {
          text: "Agents refund up to $200 per order.",
          source: "customer-refunds",
        }),
      ],
      [toolCall("c3", "write_report", { report: "Up to $200." })],
    ]);
    const session = new Session({ provider: providers.anthropic });
    const shown: string[] = [];

    const result = await runInvestigation(
      "Can I refund $250?",
      session,
      (entry) => shown.push(logLine(entry)),
      {
        model,
        braveSearchApiKey: null,
        embedder: undefined,
      },
    );

    // Without the clock, which each line starts with.
    expect(shown.every((line) => /^\d\d:\d\d:\d\d /.test(line))).toBe(true);
    expect(shown.map((line) => line.slice(9))).toEqual([
      "· Reading the policy.",
      '⚙ cat {"path":"policies/customer-refunds"}',
      expect.stringMatching(/^⚙ save_finding /),
      expect.stringMatching(/^⚙ write_report /),
      "✓ 3 steps, $0.0004",
    ]);
    expect(result.stopped).toBe("done");
    expect(result.text).toBe(
      "Up to $200.\n\nFindings:\n- Agents refund up to $200 per order. [policies/customer-refunds: Customer refunds (Support, updated 2026-06-30)]\n\nSources:\n- policies/customer-refunds: Customer refunds (Support, updated 2026-06-30)",
    );
    expect(session.messages).toEqual([]);
    // 3 Haiku calls at $0.10 + $0.50 per million tokens, $0.00015 each.
    expect(runCommand("/cost", session, providers).output).toBe(
      "0 turns: 3000 input tokens, 300 output tokens, $0.0004",
    );
  });
});

describe("logLine", () => {
  // A local time, so the clock reads the same in any time zone.
  const at = new Date(2026, 11, 16, 9, 21, 8).toISOString();

  it("shows the clock and a mark for each kind", () => {
    expect(logLine({ at, kind: "thought", text: "Checking." })).toBe(
      "09:21:08 · Checking.",
    );
    expect(
      logLine({
        at,
        kind: "tool",
        name: "find",
        input: { query: "refunds" },
        result: "no\nindex",
        failed: true,
      }),
    ).toBe('09:21:08 ⚙ find {"query":"refunds"} failed: no index');
    expect(
      logLine({
        at,
        kind: "done",
        outcome: "answered",
        steps: 5,
        dollars: 0.0021,
      }),
    ).toBe("09:21:08 ✓ 5 steps, $0.0021");
    expect(
      logLine({
        at,
        kind: "done",
        outcome: "steps",
        steps: 1,
        dollars: 0,
      }),
    ).toBe("09:21:08 ✓ stopped at its step limit, 1 step, $0.0000");
  });

  it("keeps an entry to one cut line with no control characters", () => {
    const line = logLine({
      at,
      kind: "thought",
      text: `a\n\nb\u001b[2J${"x".repeat(300)}`,
    });

    expect(line).not.toMatch(/[\u0000-\u001f]/);
    expect(line).toContain("a b\\u001b[2J");
    expect(line.endsWith("…")).toBe(true);
  });
});

describe("describeCall", () => {
  it("shows the tool's name and input, and why it failed", () => {
    expect(
      describeCall({
        name: "calculator",
        input: { expression: "1234 * 5678" },
        result: "7006652",
        failed: false,
      }),
    ).toBe('calculator {"expression":"1234 * 5678"}');
    expect(
      describeCall({
        name: "calculator",
        input: { expression: "1/0" },
        result: "Division by zero.",
        failed: true,
      }),
    ).toBe('calculator {"expression":"1/0"} failed: Division by zero.');
  });

  it("shows what a ticket tool wrote, so its link never depends on the reply", () => {
    expect(
      describeCall({
        name: "file_ticket",
        input: { key: "REQ-88" },
        result: "Done: filed ticket #1, https://github.com/acme/tickets/1",
        failed: false,
      }),
    ).toBe(
      'file_ticket {"key":"REQ-88"}\nDone: filed ticket #1, https://github.com/acme/tickets/1',
    );
  });

  it("cuts a long input or failure to a line, and shows a missing input as {}", () => {
    const line = describeCall({
      name: "save_note",
      input: { content: "x".repeat(500) },
      result: "y".repeat(500),
      failed: true,
    });
    expect(line).toBe(
      `save_note ${`{"content":"${"x".repeat(500)}"}`.slice(0, 199)}… failed: ${"y".repeat(199)}…`,
    );
    expect(
      describeCall({
        name: "calculator",
        input: undefined,
        result: "",
        failed: false,
      }),
    ).toBe("calculator {}");
  });

  it("cuts the input at the length it is given", () => {
    const line = describeCall(
      {
        name: "save_finding",
        input: { text: "x".repeat(500) },
        result: "Saved finding 1.",
        failed: false,
      },
      160,
    );
    expect(line).toBe(
      `save_finding ${`{"text":"${"x".repeat(500)}"}`.slice(0, 159)}…`,
    );
  });

  it("escapes control characters the model put in the name or the failure", () => {
    expect(
      describeCall({
        name: "\u001b[2J",
        input: {},
        result: 'No tool named "\u001b[2J".\nworkbot> ',
        failed: true,
      }),
    ).toBe('\\u001b[2J {} failed: No tool named "\\u001b[2J".\\u000aworkbot> ');
  });
});

describe("stopNote", () => {
  it("says why a reply ended early", () => {
    expect(stopNote("cut_off")).toBe("(cut off at the token limit)");
    expect(stopNote("rounds")).toBe("(stopped after 8 rounds of tool calls)");
  });
});

describe("/reply", () => {
  it("hands the chat the question, or says how to ask one, and is in /help", () => {
    const session = new Session({ provider: providers.anthropic });

    expect(
      runCommand("/reply  Can I refund $250?  ", session, providers),
    ).toEqual({ output: "", reply: "Can I refund $250?" });
    expect(runCommand("/reply", session, providers)).toEqual({
      output: "Usage: /reply <question>",
    });
    expect(help).toContain("/reply <question>");
  });

  it("asks to switch to Anthropic on another provider", () => {
    const session = new Session({ provider: providers.other });

    expect(runCommand("/reply Can I refund $250?", session, providers)).toEqual(
      { output: replyOnAnthropic },
    );
  });

  const reply: Reply = {
    status: "approved",
    text: "No: refunds over $200 go to the support lead [customer-refunds].",
    trace: [],
    dollars: 0.0343,
    usage: [
      {
        model: "claude-haiku-5-5",
        inputTokens: 1000,
        cacheReadTokens: 400,
        outputTokens: 100,
        dollars: 0.0011,
      },
      {
        model: "claude-sonnet-5-5",
        inputTokens: 2000,
        cacheReadTokens: 0,
        outputTokens: 200,
        dollars: 0.0222,
      },
      {
        model: "an-internal-model",
        inputTokens: 5,
        cacheReadTokens: 0,
        outputTokens: 5,
        dollars: 0.0001,
      },
    ],
  };

  it("counts each pipeline model's tokens in /cost, keeping the reply out of the conversation", async () => {
    const session = new Session({ provider: providers.anthropic });
    const onTrace = vi.fn();
    const run = vi.fn(async () => reply);

    expect(
      await runPipelineReply("Can I refund $250?", session, onTrace, run),
    ).toBe(reply);
    expect(run).toHaveBeenCalledWith("Can I refund $250?", { onTrace });
    expect(session.turns).toEqual([]);
    expect(session.cost().inputTokens).toBe(3000);
    expect(session.cost().outputTokens).toBe(300);
    // The SDK's dollars for each known model, not the session's own price.
    expect(session.cost().dollars).toBeCloseTo(0.0233, 10);
    // And one trace a model, the unknown one's included, with no time.
    expect((await traceSummary(1)).latest.reverse()).toMatchObject([
      {
        person: "terminal",
        name: "reply",
        model: "claude-haiku-5-5",
        input: 1000,
        cached: 400,
        output: 100,
        dollars: 0.0011,
        ms: null,
        ok: true,
      },
      { model: "claude-sonnet-5-5", dollars: 0.0222 },
      { model: "an-internal-model", dollars: 0.0001 },
    ]);
  });

  it("shows Anthropic once in /cost after a turn and a /reply", async () => {
    const session = new Session({ provider: providers.anthropic });
    await session.send("Hi", { text() {} });
    await runPipelineReply(
      "Can I refund $250?",
      session,
      vi.fn(),
      async () => reply,
    );

    // The one turn's 1000 and 100, and the reply's 3000 and 300 on top.
    expect(runCommand("/cost", session, providers).output).toBe(
      "1 turn: 4000 input tokens, 400 output tokens, $0.0248",
    );
  });

  it("adds a /reply to Anthropic's line, beside a provider that also answered", async () => {
    const free = {
      ...fakeProvider("Free", ["local"]),
      models: [{ id: "local", price: { input: 0, output: 0 } }],
    };
    const session = new Session({ provider: providers.anthropic });
    await session.send("Hi", { text() {} });
    session.use(free);
    await session.send("Hi again", { text() {} });
    await runPipelineReply(
      "Can I refund $250?",
      session,
      vi.fn(),
      async () => reply,
    );

    expect(runCommand("/cost", session, providers).output).toBe(
      [
        "2 turns: 5000 input tokens, 500 output tokens, $0.0248",
        "  Anthropic: 1 turn: 4000 input tokens, 400 output tokens, $0.0248",
        "  Free: 1 turn: 1000 input tokens, 100 output tokens, $0.0000",
      ].join("\n"),
    );
  });

  it("counts a /reply under Anthropic whatever provider the session is on", async () => {
    const session = new Session({ provider: providers.other });
    await runPipelineReply(
      "Can I refund $250?",
      session,
      vi.fn(),
      async () => reply,
    );

    expect(session.providers()).toEqual(["Anthropic"]);
  });

  it("shows a handoff, a block and a tool call on one line each, and how the reply ended", () => {
    const time = "2026-12-14T18:56:14.010Z";

    expect(
      traceLine({
        agent: "orchestrator",
        event: "handoff",
        tool: "Agent",
        subagent: "researcher",
        time,
      }),
    ).toBe("18:56:14 orchestrator → researcher");
    expect(
      traceLine({
        agent: "orchestrator",
        event: "blocked",
        tool: "Agent",
        subagent: "editor",
        time,
      }),
    ).toBe("18:56:14 orchestrator ✗ editor refused by a hook");
    expect(
      traceLine({
        agent: "researcher",
        event: "call",
        tool: "mcp__knowledge__read_policy",
        time,
      }),
    ).toBe("18:56:14 researcher calls mcp__knowledge__read_policy");
    expect(
      traceLine({
        agent: "orchestrator",
        event: "handoff",
        tool: "Agent",
        subagent: "\u001b]0;x\u0007",
        time,
      }),
    ).not.toContain("\u001b");
    expect(replyLine(reply)).toBe("approved by the safety editor, $0.0343");
    expect(replyLine({ ...reply, status: "not_approved" })).toBe(
      "not approved after 2 revisions: left for a person to finish, $0.0343",
    );
  });
});

describe("confirmSend", () => {
  const terminal = () => {
    const typed = new PassThrough();
    const input = createInterface({ input: typed, output: new PassThrough() });
    return { typed, input };
  };

  it.each([
    ["y", true],
    ["yes", true],
    [" YES ", true],
    ["", false],
    ["no", false],
    ["yes please", false],
    ["yep", false],
  ])("takes %j as %s", async (line, agreed) => {
    const { typed, input } = terminal();
    const listeners = input.listenerCount("close");
    const print = vi.fn();
    const answer = confirmSend("The whole text\nand its end", input, print);

    expect(print.mock.calls.join()).toContain("The whole text\nand its end");
    typed.write(`${line}\n`);

    expect(await answer).toBe(agreed);
    expect(input.listenerCount("close")).toBe(listeners);
    input.close();
  });

  it("is a no when the input closes at the question", async () => {
    const { input } = terminal();
    const answer = confirmSend("Text", input, vi.fn());

    input.close();

    expect(await answer).toBe(false);
  });

  it("is a no without a terminal, and says why", async () => {
    const print = vi.fn();

    expect(await confirmSend("Text", null, print)).toBe(false);
    expect(print).toHaveBeenLastCalledWith(
      "Nothing was sent: only a person at a terminal can say yes.",
    );
  });
});
