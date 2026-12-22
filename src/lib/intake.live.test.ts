// Calls the real Anthropic API with the small model that triages intake:
// run with `pnpm test:live`, never `pnpm test`.
import { expect, it } from "vitest";

import { triage } from "./intake";
import { modelOf } from "./routing";

it("triages an email about a printer to operations, naming the printer or its labels", async () => {
  const triaged = await triage(
    [
      "Hi there,",
      "the Zebra printer at reception has run out of 4x6 labels and visitors cannot get badges. Can someone sort it today?",
      "Thanks, Dana",
    ].join("\n\n"),
    modelOf("anthropic/small"),
  );
  console.log("Triaged:", triaged);

  expect(triaged.team).toBe("operations");
  expect(["high", "normal"]).toContain(triaged.priority);
  expect(triaged.title).toMatch(/printer|label/i);
  expect(triaged.title.length).toBeLessThanOrEqual(120);
  expect(triaged.details).not.toMatch(/^Hi there/);
});
