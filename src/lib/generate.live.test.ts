// Calls the real Anthropic API with the chat model: run with `pnpm test:live`,
// never `pnpm test`. One form costs about a cent.
import { compileSpecStream, type Spec } from "@json-render/core";
import { expect, it } from "vitest";

import { streamInterface } from "./generate";
import type { RequestSummary } from "./requests/summary";

const summary: RequestSummary = {
  total: 0,
  byStatus: { open: 0, in_progress: 0, done: 0 },
  byTeam: {
    operations: 0,
    engineering: 0,
    finance: 0,
    people: 0,
    it: 0,
    support: 0,
  },
  byPriority: { low: 0, normal: 0, high: 0, urgent: 0 },
  openByTeam: {
    operations: 0,
    engineering: 0,
    finance: 0,
    people: 0,
    it: 0,
    support: 0,
  },
  openByPriority: { low: 0, normal: 0, high: 0, urgent: 0 },
  latest: [],
};

it("builds the form example so it shows what filing did", async () => {
  const response = streamInterface({
    // The generator's form example, word for word.
    prompt:
      "A form to log a vendor onboarding request for the finance team, which files it as a request",
    summary,
  });
  const spec = compileSpecStream(await response.text()) as unknown as Spec;
  const elements = Object.values(spec.elements);
  const json = JSON.stringify(spec.elements);
  console.log(`The form has ${elements.length} elements`);

  const submit = elements.find(
    (element) =>
      (element.on as { press?: { action?: string } } | undefined)?.press
        ?.action === "submit_request",
  );
  expect(submit?.type).toBe("Button");
  expect(json).toContain('"/submission/message"');
  expect(json).toContain('"/submission/link"');
  expect(json).toContain('"/submission/errors/title"');
  expect(JSON.stringify(spec.state ?? {})).not.toContain("submission");
});
