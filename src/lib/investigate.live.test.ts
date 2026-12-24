// Calls the real Anthropic API and reads a public page: run with
// `pnpm test:live`, never `pnpm test`.
import { expect, it } from "vitest";

import { investigate } from "./investigate";
import { modelOf } from "./routing";

it("reads the vendor onboarding policy and a public store page on the small model, and reports from both", async () => {
  // A practice store made for this kind of test.
  const store = "https://books.toscrape.com/";
  const { stopped, report, findings, log, text, usage } = await investigate(
    `We want to buy books from ${store}, a new vendor for us. What does "A Light in the Attic" cost there, and which checks does a new vendor go through before we sign or pay?`,
    modelOf("anthropic/small"),
    {
      braveSearchApiKey: null,
      embedder: undefined,
      limits: { dollars: 0.3, time: 150_000 },
    },
  );

  const calls = log.flatMap((entry) =>
    entry.kind === "tool" ? [entry.name] : [],
  );
  console.log(
    `${calls.join(", ")}\n\n${text}\n\n${usage.calls} calls, $${usage.dollars.toFixed(6)}`,
  );

  expect(stopped).toBe("done");
  expect(report).toContain("51.77");
  expect(report).toMatch(/tax number|bank details/i);
  const sources = findings.map(({ source }) => source);
  expect(sources).toContain("vendor-onboarding");
  expect(sources).toContain(store);
  expect(usage.dollars).toBeLessThan(0.3);
});
