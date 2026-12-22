import { MemorySaver } from "@langchain/langgraph";
import postgres from "postgres";
import { describe, expect, it, vi } from "vitest";

import {
  formatResult,
  frameworksUsage,
  holdThread,
  openSaver,
  parseFrameworksArgs,
} from "./framework-runs.ts";

vi.mock("postgres", () => ({ default: vi.fn() }));

describe("parseFrameworksArgs", () => {
  it("reads the flags, in either form", () => {
    expect(
      parseFrameworksArgs(["--only", "langgraph", "--topic=vendor"]),
    ).toEqual({ only: "langgraph", topic: "vendor", thread: undefined });
    expect(
      parseFrameworksArgs(
        "--topic theft --thread abc --only langgraph".split(" "),
      ),
    ).toEqual({ only: "langgraph", topic: "theft", thread: "abc" });
  });

  it.each([
    [[], "Say which framework to run with --only."],
    [["--only", "crewai"], 'There is no framework "crewai".'],
    [["--only", "langgraph"], "Say what to research with --topic."],
    [["--only", "langgraph", "--topic", "pets"], 'There is no topic "pets".'],
    [["--only", "--topic", "vendor"], "--only takes a value."],
    [["--thread="], "--thread takes a value."],
    [["--topic", "vendor", "--topic", "theft"], "Give --topic once."],
    [["vendor"], "Unknown argument vendor."],
    [
      "--only claude --topic vendor --thread abc".split(" "),
      "--thread is for langgraph only: a run on claude isn't saved, so it can't be continued.",
    ],
    [
      "--only openai --topic vendor --thread abc".split(" "),
      "--thread is for langgraph only: a run on openai isn't saved, so it can't be continued.",
    ],
  ])("refuses %j and lists what's valid", (argv, message) => {
    expect(() => parseFrameworksArgs(argv)).toThrow(
      `${message}\n${frameworksUsage}`,
    );
  });

  it("lists every framework and topic in the usage", () => {
    expect(frameworksUsage).toContain("Frameworks: langgraph, claude, openai");
    expect(frameworksUsage).toContain(
      "Topics: vendor, theft, parent, incident, leaving",
    );
  });
});

describe("openSaver", () => {
  it.each([undefined, "memory://"])(
    "keeps runs in memory with %s, and refuses to continue one",
    async (url) => {
      const { saver, kept } = await openSaver(url);
      expect(saver).toBeInstanceOf(MemorySaver);
      expect(kept).toBe(false);
      await expect(openSaver(url, "abc")).rejects.toThrow(
        /^--thread needs Postgres: .* runs are kept in memory/,
      );
    },
  );
});

// The embedded database has one session, so no second one can hold a lock: this
// covers what the code does with Postgres's answer.
describe("holdThread", () => {
  const answering = (held: boolean) => {
    const tx = vi.fn(async () => [{ held }]);
    const end = vi.fn(async () => {});
    vi.mocked(postgres).mockReturnValue({
      begin: (body: (given: typeof tx) => unknown) => body(tx),
      end,
    } as never);
    return end;
  };

  it("runs while it holds the thread, then lets it go", async () => {
    const end = answering(true);
    expect(await holdThread("postgres://x", "one", async () => 5)).toBe(5);
    expect(end).toHaveBeenCalledOnce();
  });

  it("refuses a thread another process holds, without running", async () => {
    const end = answering(false);
    const run = vi.fn();
    await expect(holdThread("postgres://x", "one", run)).rejects.toThrow(
      'The run "one" is already going in another terminal.',
    );
    expect(run).not.toHaveBeenCalled();
    expect(end).toHaveBeenCalledOnce();
  });
});

describe("formatResult", () => {
  const result = {
    report: "Finance checks first [Vendor onboarding].",
    findings: [
      { claim: "Finance checks.", source: "Vendor onboarding" },
      { claim: "Legal reviews.", source: "Vendor onboarding" },
    ],
    toolCalls: [
      { name: "search", input: {}, result: "", failed: false },
      { name: "read", input: {}, result: "", failed: true },
    ],
    usage: {
      modelCalls: 5,
      inputTokens: 12_345,
      outputTokens: 678,
      cacheReadTokens: 1_000,
      cacheWriteTokens: 0,
    },
    dollars: 0.00321,
    milliseconds: 9_870,
  };

  it("prints the report, its sources, the findings and what the run took", () => {
    expect(formatResult(result)).toBe(`Finance checks first [Vendor onboarding].

Sources:
- Vendor onboarding

Findings:
- Finance checks. [Vendor onboarding]
- Legal reviews. [Vendor onboarding]

5 model calls, 2 tool calls (1 failed)
12,345 input tokens (1,000 from the cache), 678 output tokens
$0.0032, 9.9 seconds`);
  });

  it("says when there is no report", () => {
    expect(
      formatResult({ ...result, report: undefined, findings: [] }),
    ).toMatch(/^The run ended without a report: it saved no finding/);
    expect(formatResult({ ...result, report: undefined })).toMatch(
      /^The run ended without a report: the model didn't write one/,
    );
    const usage = { ...result.usage, modelCalls: 12 };
    expect(formatResult({ ...result, report: undefined, usage })).toMatch(
      /^The run ended without a report: it reached the limit of 12 model calls\./,
    );
  });
});
