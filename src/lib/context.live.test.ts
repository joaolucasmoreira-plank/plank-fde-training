// Calls the real Anthropic API with the small model that sums up the messages
// a long conversation drops: run with `pnpm test:live`, never `pnpm test`.
import { expect, it } from "vitest";

import { summarize } from "./context";
import { modelOf } from "./routing";

it("sums up 3 real messages, keeping a fact from the first", async () => {
  const summary = await summarize(modelOf("anthropic/small"), [
    {
      id: "m1",
      role: "user",
      parts: [
        {
          type: "text",
          text: "I'm planning the Lisbon offsite for the Atlas team, 14 people, in March.",
        },
      ],
    },
    {
      id: "m2",
      role: "assistant",
      parts: [
        {
          type: "text",
          text: "Got it. For 14 people in March, book the venue at least 6 weeks ahead. Do you have a budget?",
        },
      ],
    },
    {
      id: "m3",
      role: "user",
      parts: [
        { type: "text", text: "About 9,000 euros, travel not included." },
      ],
    },
  ]);
  console.log("Summary:", summary);

  expect(summary).toMatch(/Lisbon/);
  expect(summary.split(/\s+/).length).toBeLessThan(150);
});
