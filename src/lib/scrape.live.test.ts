// Scrapes the real Hacker News on Haiku: run with `pnpm test:live`, never
// `pnpm test`. It reads 2 pages, 30 seconds apart as Hacker News's
// robots.txt asks, so a run takes about a minute and a quarter of a cent.
import { expect, it } from "vitest";
import { z } from "zod";

import { agentModel } from "./investigate";
import { findModel, requestCost } from "./models";
import { scrape } from "./scrape";

const Story = z.object({
  title: z.string(),
  url: z.string().nullable(),
  points: z.string().nullable(),
  author: z.string().nullable(),
});

it("scrapes more than 30 stories from Hacker News's first 2 pages on Haiku", async () => {
  const result = await scrape(
    "https://news.ycombinator.com/",
    Story,
    agentModel("claude-haiku-5-5"),
    { pages: 2, delay: 30_000 },
  );

  const model = findModel("claude-haiku-5-5");
  let dollars = 0;
  for (const page of result.pages) {
    if (model !== undefined) dollars += requestCost(model, page);
    console.log(
      `${page.url}: ${page.found} stories, ${page.dropped} left out, ${page.inputTokens} tokens in, ${page.outputTokens} out${page.error === undefined ? "" : `, ${page.error}`}`,
    );
  }
  console.log(`${result.items.length} stories, $${dollars.toFixed(6)}`);

  // The second page is the one the first page's More link leads to, and a
  // page holds 30 stories, so more than 30 means both pages were read.
  expect(result.pages.map((page) => page.url)).toEqual([
    "https://news.ycombinator.com/",
    "https://news.ycombinator.com/?p=2",
  ]);
  for (const page of result.pages) expect(page.found).toBeGreaterThan(0);
  expect(result.items.length).toBeGreaterThan(30);
});
