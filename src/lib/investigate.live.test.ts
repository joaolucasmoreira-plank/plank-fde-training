// Calls the real Anthropic API: run with `pnpm test:live`, never `pnpm test`.
import { expect, it } from "vitest";

import type { AgentToolCall } from "./agent";
import { agentModel, investigate } from "./investigate";

it("investigates the refund limit on Haiku, ending with a report sourced to the refunds policy", async () => {
  const steps: string[] = [];

  const result = await investigate(
    "Can a support agent approve a $250 refund alone?",
    {
      model: agentModel("claude-haiku-5-5"),
      // The policies alone, so each run costs about the same and doesn't
      // depend on what the web says today.
      braveSearchApiKey: null,
      limits: { steps: 10, dollars: 0.1, time: 150_000 },
      on: {
        thought: (text) => steps.push(text),
        tool: ({ name, input, failed }: AgentToolCall) =>
          steps.push(
            `${name} ${JSON.stringify(input)}${failed ? " failed" : ""}`,
          ),
      },
    },
  );

  console.log(
    `${steps.join("\n")}\n\n${result.text}\n\n${result.steps} steps, ${result.usage.inputTokens} tokens in, ${result.usage.outputTokens} out, $${result.usage.dollars.toFixed(6)}`,
  );

  expect(result.stopped).toBe("done");
  expect(result.report).toContain("$200");
  expect(result.findings.map(({ source }) => source)).toContain(
    "customer-refunds",
  );
});
