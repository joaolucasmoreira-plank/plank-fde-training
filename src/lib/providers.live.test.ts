// Calls the real Anthropic API: run with `pnpm test:live`, never `pnpm test`.
import { expect, it } from "vitest";

import { anthropic, anthropicModels } from "./providers";

const haiku = anthropicModels.find((model) => model.id === "claude-haiku-5-5")!;

it("gets a one-word answer from Claude Haiku for under a cent", async () => {
  let reply = "";
  const usage = await anthropic().stream(
    {
      model: haiku.id,
      system: "Answer in one word.",
      messages: [
        { role: "user", content: "What color is a clear daytime sky?" },
      ],
    },
    (text) => (reply += text),
  );

  const cost =
    (usage.inputTokens * haiku.price.input +
      usage.outputTokens * haiku.price.output) /
    1_000_000;
  console.log(
    `${haiku.id} replied "${reply}": ${usage.inputTokens} input tokens, ${usage.outputTokens} output tokens, $${cost.toFixed(6)}`,
  );

  expect(reply).toMatch(/blue/i);
  expect(usage.inputTokens).toBeGreaterThan(0);
  expect(usage.outputTokens).toBeGreaterThan(0);
  expect(cost).toBeLessThan(0.01);
});
