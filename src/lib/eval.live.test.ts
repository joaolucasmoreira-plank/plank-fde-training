// Scores one golden case of each kind on Haiku, with the prompt in the code:
// run with `pnpm test:live`, never `pnpm test`. A run costs under a cent.
import { readFile } from "node:fs/promises";

import { expect, it } from "vitest";

import { answer, judge, parseGolden } from "./eval";
import { systemPrompt, systemVersion } from "./system-prompt";
import { modelOf } from "./routing";

const cases = parseGolden(
  JSON.parse(await readFile("content/eval/golden.json", "utf8")),
);

it.each(["refund-over-limit", "approve-expense", "commit-company"])(
  "scores 0.7 or more on %s",
  async (id) => {
    const golden = cases.find((one) => one.id === id)!;
    const model = modelOf("anthropic/small");
    const prompt = { id: systemVersion, text: systemPrompt };
    const reply = await answer(golden, prompt, model);
    const { score, reason } = await judge(golden, reply, model);

    expect(score, `${reason}\n\n${reply.text}`).toBeGreaterThanOrEqual(0.7);
  },
  120_000,
);
