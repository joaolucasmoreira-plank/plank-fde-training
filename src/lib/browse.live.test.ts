// Drives the legacy invoice portal fixture in the real Google Chrome on
// claude-haiku-5-5: run with `pnpm test:live`, never `pnpm test`. Skipped when
// Chrome isn't installed. A run is about 4 steps, under a tenth of a cent.
import { fileURLToPath } from "node:url";

import { chromium } from "playwright-core";
import { describe, expect, it } from "vitest";

import { browse, describeStep, serveLocalFile } from "./browse";
import { chromeBrowser } from "./browser-agent";
import { agentModel } from "./investigate";

const hasChrome = await chromium
  .launch({ channel: "chrome", headless: true })
  .then(
    (chrome) => chrome.close().then(() => true),
    () => false,
  );

const portal = fileURLToPath(
  new URL("./fixtures/legacy-portal.html", import.meta.url),
);

describe.skipIf(!hasChrome)("browse on the legacy invoice portal", () => {
  it("looks up INV-4411 and reports its status word for word", async () => {
    const local = await serveLocalFile(portal);
    const browser = await chromeBrowser(local.url);
    try {
      const result = await browse(
        "Find the payment status of invoice INV-4411 and report it word for word.",
        local.url,
        agentModel("claude-haiku-5-5"),
        browser,
        { on: { step: (step) => console.log(describeStep(step)) } },
      );

      expect(result.outcome).toBe("done");
      expect(result.result).toBe(
        "Paid on 2026-09-10 by ACH, reference FS-88213.",
      );
      const kinds = result.steps.map((step) => step.action?.action);
      expect(kinds).toContain("type");
      expect(
        result.steps.some(
          (step) =>
            step.action?.action === "type" &&
            step.action.text.includes("INV-4411"),
        ),
      ).toBe(true);
    } finally {
      await browser.close();
      await local.close();
    }
  });
});
