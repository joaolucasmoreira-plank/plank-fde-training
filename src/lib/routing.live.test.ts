// Calls the real Anthropic and Gemini APIs on every route: run with
// `pnpm test:live`, never `pnpm test`. Gemini's are skipped without its key,
// and the PDF one without Chrome. A run costs about a cent.
import { generateText, isStepCount, Output, tool } from "ai";
import { chromium } from "playwright-core";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { Action } from "./browse";
import { config } from "./config";
import { summarize } from "./context";
import { query } from "./db";
import { asOwner } from "./test-database";
import { Invoice } from "./document-model";
import { extract } from "./extract";
import { modelOf } from "./routing";
import { allRoutes } from "./settings";

const noGemini = config.geminiApiKey === undefined;

describe.each(allRoutes)("%s", (route) => {
  it.skipIf(route.startsWith("google/") && noGemini)(
    "answers, and its trace has a price",
    async () => {
      await asOwner("truncate traces");
      const { text, response } = await generateText({
        model: modelOf(route),
        prompt: "What is the capital of France? One word.",
      });
      console.log(`${route}: ${response.modelId} answered ${text}`);

      expect(text).toContain("Paris");
      const [trace] = await query<{ model: string; dollars: string }>(
        "select model, dollars from traces",
      );
      expect(trace.model).toBe(modelOf(route).modelId);
      expect(Number(trace.dollars)).toBeGreaterThan(0);
    },
  );
});

describe.skipIf(noGemini)("google/small", () => {
  it("answers in the browser agent's schema, a choice of shapes", async () => {
    const { output } = await generateText({
      model: modelOf("google/small"),
      output: Output.object({ schema: z.object({ action: Action }) }),
      prompt: "The task is finished and its answer is 42. Give the action.",
    });

    expect(output.action).toMatchObject({ action: "done", result: "42" });
  });

  it("sums up a conversation within the summary's 400 tokens", async () => {
    const summary = await summarize(modelOf("google/small"), [
      {
        id: "m1",
        role: "user",
        parts: [
          { type: "text", text: "I'm Ana. How many vacation days do I get?" },
        ],
      },
      {
        id: "m2",
        role: "assistant",
        parts: [{ type: "text", text: "You get 25 days a year." }],
      },
    ]);

    expect(summary).toContain("25");
  });

  it("calls a tool, then answers from its result", async () => {
    const { text, steps } = await generateText({
      model: modelOf("google/small"),
      prompt: "What's the code for room 4? Look it up.",
      tools: {
        room_code: tool({
          description: "Looks up a room's door code.",
          inputSchema: z.object({ room: z.number() }),
          execute: async () => "7731",
        }),
      },
      stopWhen: isStepCount(3),
    });

    expect(steps.length).toBeGreaterThanOrEqual(2);
    expect(text).toContain("7731");
  });

  it("reads a PDF into a typed record", async ({ skip }) => {
    const chrome = await chromium
      .launch({ channel: "chrome", headless: true })
      .catch(() => skip("Chrome isn't installed"));
    try {
      const page = await chrome.newPage();
      await page.setContent(
        "<h1>Acme Plumbing</h1><p>Invoice INV-4411, issued September 1, 2026. Pipe repair: 1 at $800.00. Total due: $800.00 USD</p>",
      );
      const { data } = await extract(
        {
          kind: "file",
          data: new Uint8Array(await page.pdf()),
          mediaType: "application/pdf",
        },
        Invoice,
        modelOf("google/small"),
      );

      expect(data).toMatchObject({
        number: "INV-4411",
        issueDate: "2026-09-01",
        total: 800,
      });
    } finally {
      await chrome.close();
    }
  });
});
