import { MemorySaver } from "@langchain/langgraph";
import { describe, expect, it } from "vitest";

import {
  formatResult,
  frameworksUsage,
  openSaver,
  parseFrameworksArgs,
} from "./framework-runs.ts";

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
  ])("refuses %j and lists what's valid", (argv, message) => {
    expect(() => parseFrameworksArgs(argv)).toThrow(
      `${message}\n${frameworksUsage}`,
    );
  });

  it("lists every framework and topic in the usage", () => {
    expect(frameworksUsage).toContain("Frameworks: langgraph");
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
  });
});
