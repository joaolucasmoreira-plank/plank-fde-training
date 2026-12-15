// Reads the real Hacker News front page, the listing the next course task
// scrapes: run with `pnpm test:live`, never `pnpm test`. It calls no model,
// so it costs nothing, but it needs the network.
import { expect, it } from "vitest";

import { nextLink } from "./scrape";
import { fetchPage } from "./web";

it("finds Hacker News's next page on its real front page", async () => {
  const page = await fetchPage("https://news.ycombinator.com/");

  expect(page.isHtml).toBe(true);
  expect(nextLink(page.html, page.url)).toBe(
    "https://news.ycombinator.com/?p=2",
  );
});
