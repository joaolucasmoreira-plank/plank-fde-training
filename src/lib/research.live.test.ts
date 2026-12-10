// Calls the real Anthropic API: run with `pnpm test:live`, never `pnpm test`.
import { expect, it } from "vitest";

import { anthropic, anthropicModels, type Usage } from "./providers";
import { research } from "./research";

const haiku = anthropicModels.find((model) => model.id === "claude-haiku-5-5")!;

it("answers the refund limit from the refunds policy on Haiku, citing it", async () => {
  const spent: Usage[] = [];
  const steps: string[] = [];

  const { answer, sources } = await research(
    "How much can a support agent refund without approval?",
    anthropic(),
    {
      step: (message) => steps.push(message),
      text() {},
      spend: (model, usage) => {
        expect(model.id).toBe(haiku.id);
        spent.push(usage);
      },
    },
    // Haiku in both roles, and the policies alone, so each run costs about
    // the same and doesn't depend on what the web says today.
    { smallModel: haiku.id, largeModel: haiku.id, braveSearchApiKey: null },
  );

  const dollars = spent.reduce(
    (sum, { inputTokens, outputTokens }) =>
      sum +
      (inputTokens * haiku.price.input + outputTokens * haiku.price.output) /
        1_000_000,
    0,
  );
  console.log(
    `${steps.join("\n")}\n\n${answer}\n\n${spent.length} requests, $${dollars.toFixed(6)}`,
  );

  const [body, list] = answer.split("\n\nSources:\n");
  expect(body).toContain("$200");
  const refunds = sources.find(
    (source) => source.kind === "policy" && source.slug === "customer-refunds",
  );
  expect(refunds).toBeDefined();
  // Cited in the answer itself, and named in the list after it.
  expect(body).toContain(`[${refunds!.number}]`);
  expect(list).toContain(
    `[${refunds!.number}] Customer refunds (customer-refunds)`,
  );
  expect(dollars).toBeLessThan(0.01);
});
