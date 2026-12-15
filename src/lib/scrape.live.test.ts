// Reads the real Hacker News: run with `pnpm test:live`, never `pnpm test`.
// The first test calls no model, so it costs nothing; the second scrapes 2
// pages on Haiku, for about a fifth of a cent.
import { expect, it } from "vitest";
import { z } from "zod";

import { agentModel } from "./investigate";
import { findModel, requestCost } from "./models";
import { nextLink, scrape } from "./scrape";
import { fetchPage } from "./web";

it("finds Hacker News's next page on its real front page", async () => {
  const page = await fetchPage("https://news.ycombinator.com/");

  expect(page.isHtml).toBe(true);
  expect(nextLink(page.html, page.url)).toBe(
    "https://news.ycombinator.com/?p=2",
  );
});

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
    { pages: 2 },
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

  // A page holds 30 stories, so more than 30 means both pages were read.
  expect(result.pages.map((page) => page.url)).toEqual([
    "https://news.ycombinator.com/",
    "https://news.ycombinator.com/?p=2",
  ]);
  for (const page of result.pages) expect(page.found).toBeGreaterThan(0);
  expect(result.items.length).toBeGreaterThan(30);
});
