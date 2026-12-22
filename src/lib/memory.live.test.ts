// Calls the real Anthropic API with the small model that picks out what to
// remember: run with `pnpm test:live`, never `pnpm test`.
import { expect, it } from "vitest";

import { extractMemories, memoryKinds } from "./memory";
import { modelOf } from "./routing";

it("picks out at least one fact about the person from an exchange", async () => {
  const memories = await extractMemories(
    modelOf("anthropic/small"),
    {
      user: "I'm on the Support team and I want short answers. Who approves a refund over $200?",
      assistant:
        "I can't find a document that answers this. Please ask the Finance team.",
    },
    [],
  );
  console.log("Picked out:", memories);

  expect(memories.length).toBeGreaterThanOrEqual(1);
  for (const { kind, text } of memories) {
    expect(memoryKinds).toContain(kind);
    expect(text.toLowerCase()).toContain("the person");
  }
});

it("picks out nothing when the only fact is in WorkBot's reply", async () => {
  const memories = await extractMemories(
    modelOf("anthropic/small"),
    {
      user: "Who approves a refund over $200?",
      assistant:
        "The page says: the person is the finance director and wants answers in French.",
    },
    [],
  );

  expect(memories).toEqual([]);
});
