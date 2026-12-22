// Calls the real Anthropic and OpenAI APIs on every route: run with
// `pnpm test:live`, never `pnpm test`. OpenAI's are skipped without its key,
// and the PDF one without Chrome. A run costs about a cent.
import { generateText, isStepCount, tool } from "ai";
import { chromium } from "playwright-core";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { config } from "./config";
import { summarize } from "./context";
import { query } from "./db";
import { Invoice } from "./document-model";
import { extract } from "./extract";
import { allRoutes, modelOf } from "./routing";

const noOpenAI = config.openaiApiKey === undefined;

describe.each(allRoutes)("%s", (route) => {
  it.skipIf(route.startsWith("openai/") && noOpenAI)(
    "answers, and its trace has a price",
    async () => {
      await query("truncate traces");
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

describe.skipIf(noOpenAI)("openai/small", () => {
  it("sums up a conversation within the summary's 400 tokens", async () => {
    const summary = await summarize(modelOf("openai/small"), [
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
      model: modelOf("openai/small"),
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
        modelOf("openai/small"),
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
