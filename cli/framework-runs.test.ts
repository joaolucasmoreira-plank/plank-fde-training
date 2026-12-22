import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { MemorySaver } from "@langchain/langgraph";
import postgres from "postgres";
import { describe, expect, it, vi } from "vitest";

import type { ResearchResult } from "../src/lib/research-agent.ts";
import {
  allReported,
  compareFrameworks,
  documentsCited,
  formatComparison,
  formatResult,
  frameworks,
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
    [["--topic", "vendor"], "Say which framework to run with --only."],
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

  it("compares them all without flags", () => {
    expect(parseFrameworksArgs([])).toBeUndefined();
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

describe("the comparison", () => {
  const answered: ResearchResult = {
    report: "Finance checks first [Vendor onboarding].",
    findings: [
      { claim: "Finance checks.", source: "Vendor onboarding" },
      { claim: "Legal checks.", source: "Vendor onboarding" },
    ],
    toolCalls: Array(4).fill({
      name: "search",
      input: {},
      result: "",
      failed: false,
    }),
    usage: {
      modelCalls: 5,
      inputTokens: 20_000,
      outputTokens: 1_500,
      cacheReadTokens: 12_000,
      cacheWriteTokens: 0,
    },
    dollars: 0.002,
    milliseconds: 10_000,
  };
  const always = async () => answered;

  it("runs one at a time, and prints 15 rows and a line per framework", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "frameworks-"));
    let going = 0;
    const run = async () => {
      expect(++going).toBe(1);
      await new Promise((done) => setTimeout(done, 1));
      going--;
      return answered;
    };
    const outcomes = await compareFrameworks(
      { langgraph: run, claude: run, openai: run },
      folder,
      () => {},
    );
    const lines = formatComparison(outcomes).split("\n");
    expect(lines).toHaveLength(2 + 15 + 1 + 3);
    expect(lines[2]).toBe(
      "| vendor | langgraph | 10.0 s | 4 | 20,000 (12,000) | 1,500 | $0.0020 | 2 | 1/4 | report |",
    );
    expect(lines[16]).toMatch(/^\| leaving \| openai \|/);
    expect(lines.at(-1)).toBe(
      "- openai: 5 runs, 10.0 s and 4.0 tool calls per run on average, $0.0100 in total",
    );
    expect(allReported(outcomes)).toBe(true);
    expect(await readdir(folder)).toHaveLength(15);
    const saved = await readFile(path.join(folder, "vendor-claude.md"), "utf8");
    expect(saved).toMatch(/^# What must happen before we pay/);
    expect(saved).toContain("Finance checks first [Vendor onboarding].");
    await rm(folder, { recursive: true });
  });

  it("gives a run that failed or wrote no report its row, and goes on, with the older reports gone", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "frameworks-"));
    const runs = { langgraph: always, claude: always, openai: always };
    await compareFrameworks(runs, folder, () => {});
    const left: number[] = [];
    const heard = vi.fn();
    const outcomes = await compareFrameworks(
      {
        ...runs,
        langgraph: async () => {
          left.push((await readdir(folder)).length);
          return answered;
        },
        claude: async (topic) => {
          if (topic === "theft") throw new Error("Overloaded |\nTry later");
          return answered;
        },
        openai: async (topic) =>
          topic === "parent"
            ? { ...answered, report: undefined, findings: [] }
            : answered,
      },
      folder,
      heard,
    );
    expect(heard).toHaveBeenCalledTimes(15);
    expect(outcomes.filter((one) => !allReported([one]))).toHaveLength(2);
    expect(allReported(outcomes)).toBe(false);
    const text = formatComparison(outcomes);
    expect(text).toMatch(
      /^\| theft \| claude \|( – \|){7} failed: Overloaded \\\|.*Try later \|$/m,
    );
    expect(text).toContain(
      "$0.0020 | 0 | 0/2 | no report: it saved no finding to base one on |",
    );
    expect(text).toContain(
      "- claude: 5 runs (1 failed, left out of the numbers), 10.0 s and 4.0 tool calls per run on average, $0.0080 in total",
    );
    expect(left[0]).toBe(0);
    const files = await readdir(folder);
    expect(files).toHaveLength(13);
    expect(files).not.toContain("theft-claude.md");
    expect(files).not.toContain("parent-openai.md");
    await rm(folder, { recursive: true });
  });

  it("prints a framework whose every run failed without averages", () => {
    const outcomes = frameworks.map((framework) => ({
      topic: "vendor" as const,
      framework,
      error: "No.",
    }));
    expect(formatComparison(outcomes)).toMatch(
      /- openai: 1 runs \(1 failed, left out of the numbers\)$/,
    );
  });

  it("counts each listed document once, and no other", () => {
    const from = (source: string) => ({ claim: "A claim.", source });
    expect(
      documentsCited("parent", [
        from("Parental leave"),
        from("Parental leave"),
        from("Vendor onboarding"),
      ]),
    ).toBe("1/2");
    expect(documentsCited("parent", [])).toBe("0/2");
  });
});
