// Calls the real Anthropic API: run with `pnpm test:live`, never `pnpm test`.
import { expect, it } from "vitest";

import { investigate, type Entry } from "./investigate";
import { modelOf } from "./routing";

/** One line for each log entry. */
function line(entry: Entry): string {
  switch (entry.kind) {
    case "tool":
      return `${entry.agent}: ${entry.name} ${JSON.stringify(entry.input)}${entry.failed ? " failed" : ""}`;
    case "done":
      return `${entry.agent}: done (${entry.outcome}) after ${entry.steps} steps, $${entry.dollars.toFixed(4)}`;
    default:
      return `${entry.agent}: ${entry.text}`;
  }
}

it("investigates the refund limit, the analyst on Sonnet and the knowledge specialist on Haiku, ending with a report sourced to the refunds policy", async () => {
  const lines: string[] = [];

  const result = await investigate(
    "Can a support agent approve a $250 refund alone?",
    {
      analyst: modelOf("anthropic/large"),
      specialist: modelOf("anthropic/small"),
    },
    {
      // The policies alone, so each run costs about the same and doesn't
      // depend on what the web says today.
      braveSearchApiKey: null,
      limits: { steps: 10, dollars: 0.3, time: 240_000 },
      on: (entry) => lines.push(line(entry)),
    },
  );

  console.log(
    `${lines.join("\n")}\n\n${result.text}\n\n${(["analyst", "knowledge", "web"] as const).map((agent) => `${agent}: ${result.costs[agent].calls} calls, $${result.costs[agent].dollars.toFixed(6)}`).join("\n")}\ntotal: $${result.total.dollars.toFixed(6)}`,
  );

  expect(result.stopped).toBe("done");
  expect(result.report).toContain("$200");
  expect(result.findings.map(({ source }) => source)).toContain(
    "customer-refunds",
  );
  expect(result.costs.analyst.calls).toBeGreaterThan(0);
  expect(result.costs.knowledge.calls).toBeGreaterThan(0);
  expect(result.costs.web.calls).toBe(0);
});
