import { describe, expect, it } from "vitest";

import {
  frameworkMeans,
  parseScoreboard,
  readFleetNumbers,
  readFrameworkMeans,
  readScoreboard,
} from "./scoreboard";

const run = {
  at: "2026-12-23T12:00:00.000Z",
  commit: "01c6ab7",
  task: "chat",
  smoke: false,
  cases: 35,
  runs: 2,
  route: "anthropic/small",
  prompt: "code",
  judge: "anthropic/large",
  mean: 0.97,
  sd: 0.12,
  hard: 0,
  dollars: 0.2,
  p95: 2_600,
};
const line = (changes: object = {}) => JSON.stringify({ ...run, ...changes });

describe("parseScoreboard", () => {
  it("reads a run per line, and none from an empty file", () => {
    const other = { task: "triage", judge: null, p95: null };
    expect(parseScoreboard(`${line()}\n${line(other)}\n`)).toEqual([
      run,
      { ...run, ...other },
    ]);
    expect(parseScoreboard("")).toEqual([]);
  });

  it.each([
    ["isn't JSON", "{", /^Line 2 of the scoreboard isn't JSON/],
    ["is blank", "", /^Line 2 .* isn't JSON/],
    ["has a mean over 1", line({ mean: 1.2 }), /^Line 2 .*wrong[\s\S]*mean/],
    ["lacks a field", line({ hard: undefined }), /^Line 2 .*wrong[\s\S]*hard/],
    ["has an unknown one", line({ note: "x" }), /^Line 2 .*wrong[\s\S]*note/],
  ])("refuses a line that %s, with its number", (_, wrong, reason) => {
    expect(() => parseScoreboard(`${line()}\n${wrong}\n${line()}\n`)).toThrow(
      reason,
    );
  });

  it("refuses a last line with no line break, which the next run would join", () => {
    expect(() => parseScoreboard(`${line()}\n${line()}`)).toThrow(
      "Line 2 of the scoreboard needs a line break after it.",
    );
  });
});

describe("frameworkMeans", () => {
  const row = (framework: string, cells: string) =>
    `| vendor | ${framework} | ${cells} | 5 | 3/4 | report |`;
  const others = [
    row("claude", "1 s | 1 | 1 (0) | 1 | $0.1"),
    row("openai", "1 s | 1 | 1 (0) | 1 | $0.1"),
  ];

  it("averages each framework's rows", () => {
    const [langgraph] = frameworkMeans(
      [
        row("langgraph", "10.0 s | 10 | 20,000 (99) | 1 | $0.002"),
        row("langgraph", "20.0 s | 13 | 30,000 (99) | 1 | $0.004"),
        ...others,
      ].join("\n"),
    );
    expect(langgraph).toEqual({
      framework: "langgraph",
      runs: 2,
      seconds: 15,
      toolCalls: 11.5,
      tokensIn: 25_000,
      dollars: 0.003,
    });
  });

  it.each([
    ["no row", ""],
    ["a cell with no number", row("langgraph", "? | 1 | 1 | 1 | $1")],
  ])("throws on %s", (_, first) => {
    expect(() => frameworkMeans([first, ...others].join("\n"))).toThrow(
      "no numbers for langgraph",
    );
  });
});

it("reads the repository's own files", async () => {
  await expect(readScoreboard()).resolves.toBeInstanceOf(Array);
  // docs/fleet.md and docs/frameworks.md give these same numbers.
  expect(await readFleetNumbers()).toMatchObject({ merged: 50, reverted: 0 });
  const [langgraph] = await readFrameworkMeans();
  expect(langgraph).toMatchObject({ runs: 5, toolCalls: 16.2 });
});
