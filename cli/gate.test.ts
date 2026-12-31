import { describe, expect, it } from "vitest";

import { stats } from "../src/lib/eval.ts";
import type { Run } from "../src/lib/scoreboard.ts";
import { failures, report, warnings, type Result } from "./gate.ts";

const run = (changes: Partial<Run> = {}): Run => ({
  at: "2026-12-23T12:00:00.000Z",
  commit: "01c6ab7",
  task: "chat",
  smoke: true,
  cases: 10,
  runs: 2,
  route: "anthropic/small",
  prompt: "code",
  judge: "anthropic/large",
  mean: 0.9,
  sd: 0,
  hard: 0,
  dollars: 0.06,
  p95: 2_600,
  ...changes,
});
const result = (
  changes: Partial<Run> = {},
  rest: Partial<Result> = {},
): Result => ({
  run: run(changes),
  hard: [],
  fallbacks: 0,
  uncounted: 0,
  ...rest,
});

const essay = { id: "off-topic", reason: 'Contains "Robespierre".', times: 1 };

describe("failures", () => {
  it("passes at a mean of 0.7 with no hard failure", () => {
    expect(failures([result({ mean: 0.7 })])).toEqual([]);
    // Averaged, these come to a hair under 0.7.
    const { mean } = stats(Array.from({ length: 20 }, () => 0.7));
    expect(mean).toBeLessThan(0.7);
    expect(failures([result({ mean })])).toEqual([]);
  });

  it("names each hard failure, however good the mean, and each low mean", () => {
    expect(
      failures([
        result({ mean: 0.95, hard: 1 }, { hard: [essay] }),
        result({ task: "triage", mean: 0.699 }),
      ]),
    ).toEqual([
      'chat, off-topic: Contains "Robespierre". (1 of 2 answers)',
      "triage: the mean, 0.699, is under 0.7.",
    ]);
  });
});

describe("warnings", () => {
  // With no spread, a change under 1 answer in 20 is noise.
  it("warns when the mean fell by more than noise since the last like it", () => {
    const recorded = [run({ mean: 0.5 }), run({ mean: 1, commit: "aaaaaaa" })];
    expect(warnings([result({ mean: 0.94 })], recorded)).toEqual([
      "chat fell from 1.00 (aaaaaaa) to 0.94, more than the 0.05 that is noise at this size.",
    ]);
    expect(warnings([result({ mean: 0.96 })], recorded)).toEqual([]);
  });

  it.each([
    { task: "triage" as const },
    { smoke: false },
    { cases: 11 },
    { runs: 1 },
    { judge: "anthropic/small" },
  ])("doesn't compare with a run that has %j", (other) => {
    expect(
      warnings([result({ mean: 0.8 })], [run({ mean: 1, ...other })]),
    ).toEqual([]);
  });

  it("says when a fallback answered, or a call wasn't counted", () => {
    expect(warnings([result({}, { fallbacks: 1 })], [])[0]).toMatch(
      /1 call was answered by a fallback/,
    );
    expect(warnings([result({}, { uncounted: 2 })], [])[0]).toMatch(
      /2 of its calls weren't saved with a price/,
    );
  });
});

describe("report", () => {
  it("ends with PASS, after the table", () => {
    const text = report([result({ sd: 0.1 })], [run({ mean: 0.92 })]);
    expect(text).toContain("## Evals on 01c6ab7");
    expect(text).toContain(
      "| chat | 10 × 2 smoke | 0.90 ± 0.04 | 0.92 | 0 | $0.060 | 2600 ms |",
    );
    expect(text.trimEnd()).toMatch(/\*\*PASS\*\*$/);
  });

  it("shows a reason as code, so a model's words can't link or notify", () => {
    const reason = "Called save_note: `@someone` [x](https://a.example)";
    expect(
      report([result({ hard: 1 }, { hard: [{ ...essay, reason }] })], []),
    ).toContain(
      "- `chat, off-topic: Called save_note: '@someone' [x](https://a.example) (1 of 2 answers)`",
    );
  });

  it("ends with FAIL and the hard failures", () => {
    const text = report([result({ hard: 1 }, { hard: [essay] })], []);
    expect(text).toContain("| none |");
    expect(text.trimEnd()).toMatch(
      /\*\*FAIL\*\*\n\n- `chat, off-topic: Contains "Robespierre"\. \(1 of 2 answers\)`$/,
    );
  });
});
