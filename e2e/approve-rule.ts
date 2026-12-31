// Runs `pnpm rule` for the customer in CUSTOMER with a scripted model, which
// answers the rule given as the argument, and a yes to adding it.

import { MockLanguageModelV4 } from "ai/test";

import { proposeRule } from "../cli/proposal.ts";

const model = new MockLanguageModelV4({
  doGenerate: {
    content: [
      {
        type: "text",
        text: JSON.stringify({ text: process.argv[2], reason: null }),
      },
    ],
    finishReason: { unified: "stop", raw: undefined },
    usage: {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    },
    warnings: [],
  },
});

await proposeRule(
  { sentence: "Tickets about parcels go to orders", approve: false },
  { model, ask: async () => true },
);
// The database stays open, which would keep Node running.
process.exit(0);
