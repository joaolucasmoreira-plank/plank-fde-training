import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  defaultScrapeChars,
  nextLink,
  pageDelayMs,
  scrape,
  scrapeInstructions,
  scrapePrompt,
} from "./scrape";
import { maxPageBytes } from "./web";

const base = "https://example.com/suppliers";

describe("nextLink", () => {
  it.each([
    ['<a href="?p=2">&raquo;</a>', "https://example.com/suppliers?p=2"],
    ['<a href="?p=2">&rsaquo;</a>', "https://example.com/suppliers?p=2"],
    ['<a href="?p=2">&rarr;</a>', "https://example.com/suppliers?p=2"],
    ['<a href="?p=2">Next &rsaquo;</a>', "https://example.com/suppliers?p=2"],
    ['<a href="?p=2">Older &raquo;</a>', "https://example.com/suppliers?p=2"],
  ])("decodes a named arrow in %s", (html, link) => {
    expect(nextLink(html, base)).toBe(link);
  });

  it.each([
    '<script>const pager = \'<a href="/archive" rel="next">x</a>\';</script>',
    '<SCRIPT type="module">document.write("<a href=/archive>Next</a>")</SCRIPT>',
    '<template><a href="/archive">Next</a></template>',
    '<noscript><link rel="next" href="/archive"></noscript>',
    '<style>/* <a href="/archive">More</a> */</style>',
  ])("looks past links inside %s", (hidden) => {
    expect(nextLink(`${hidden}<a href="?p=2">Next</a>`, base)).toBe(
      "https://example.com/suppliers?p=2",
    );
    expect(nextLink(hidden, base)).toBeUndefined();
  });

  it("reads a custom element named a-something as no link", () => {
    expect(
      nextLink('<a-pager href="/archive">Next</a-pager>', base),
    ).toBeUndefined();
  });

  it.each([
    ['<a href="?p=2" rel="next">2</a>', "https://example.com/suppliers?p=2"],
    ['<link rel="next" href="/page/2">', "https://example.com/page/2"],
    ["<a rel='nofollow next' href='/b'>Go</a>", "https://example.com/b"],
    ['<A HREF="/b" REL="Next">Go</A>', "https://example.com/b"],
  ])("finds rel=next in %s", (html, link) => {
    expect(nextLink(html, base)).toBe(link);
  });

  it.each([
    "next",
    "Next",
    "more",
    "More",
    "older",
    "Older",
    "›",
    "»",
    "Next »",
    "next page",
    "  <span>More</span> ",
  ])('finds the link whose text is "%s"', (text) => {
    const html = `<a href="/">Home</a> <a href="/p/2">${text}</a>`;

    expect(nextLink(html, base)).toBe("https://example.com/p/2");
  });

  it("prefers rel=next to a link's text, wherever it is", () => {
    const html = '<a href="/more">More</a><a rel="next" href="/2">2</a>';

    expect(nextLink(html, base)).toBe("https://example.com/2");
  });

  it("prefers a link that says next to an earlier arrow alone", () => {
    const html =
      '<a href="/all">»</a> <a href="/p/2">Next</a> <a href="/p/3">More</a>';

    expect(nextLink(html, base)).toBe("https://example.com/p/2");
  });

  it("takes the first link whose text says next", () => {
    const html = '<a href="/first">Next</a><a href="/second">More</a>';

    expect(nextLink(html, base)).toBe("https://example.com/first");
  });

  it("resolves an absolute link as it is, and decodes its entities", () => {
    expect(
      nextLink(
        '<a href="https://other.example/list?a=1&amp;p=2">next</a>',
        base,
      ),
    ).toBe("https://other.example/list?a=1&p=2");
  });

  it("matches the way Hacker News's More link is written", () => {
    const html =
      "<tr><td class=\"title\"><a href='?p=2' class='morelink' rel='next'>More</a></td></tr>";

    expect(nextLink(html, "https://news.ycombinator.com/")).toBe(
      "https://news.ycombinator.com/?p=2",
    );
  });

  it.each([
    ["no links at all", "<p>Just text</p>"],
    [
      "links that don't say next",
      '<a href="/a">About</a> <a href="/b">Previous</a>',
    ],
    ["a word that only contains next", '<a href="/n">Next steps</a>'],
    ["a link without an href", "<a>Next</a>"],
    ["a javascript: link", '<a href="javascript:go()">Next</a>'],
    ["a link to this page", '<a href="#top">Next</a>'],
    ["a link in a comment", '<!-- <a href="/2" rel="next">Next</a> -->'],
    ["a tag that only starts with a", '<abbr href="/2">Next</abbr>'],
  ])("finds none in %s", (_, html) => {
    expect(nextLink(html, base)).toBeUndefined();
  });

  it("takes linear time on a page full of unclosed links", () => {
    const hostile = '<a href="/x">'.repeat(40_000) + "<a href='/2'>Next";
    const start = performance.now();

    expect(nextLink(hostile, base)).toBeUndefined();
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});

const Supplier = z.object({
  name: z.string(),
  hours: z.string().nullable(),
});
type Supplier = z.infer<typeof Supplier>;

/** A fetch that serves these pages by address, and 404 for any other. */
function siteFetch(pages: Record<string, string>) {
  return vi.fn<typeof fetch>(async (input) => {
    const body = pages[String(input)];
    return body === undefined
      ? new Response("Not found", { status: 404 })
      : new Response(body, { headers: { "content-type": "text/html" } });
  });
}

/** The text of a call's last user message. */
function promptOf(call: { prompt: unknown }): string {
  const messages = call.prompt as {
    role: string;
    content: string | { type: string; text?: string }[];
  }[];
  const user = messages.findLast((message) => message.role === "user");
  const content = user?.content ?? "";
  return typeof content === "string"
    ? content
    : content.map((part) => part.text ?? "").join("");
}

/** An answer given as it is, such as one cut off at the token limit. */
type Raw = { text: string; finish: "stop" | "length" | "other" };

/**
 * A model that reads the address on the first line of each prompt and
 * answers with that page's records, or with none for a page it doesn't know.
 */
function pageModel(answers: Record<string, unknown[] | Raw>) {
  return new MockLanguageModelV4({
    doGenerate: async (call) => {
      const address = promptOf(call).split("\n")[0];
      const answer = answers[address] ?? [];
      const raw = Array.isArray(answer)
        ? {
            text: JSON.stringify({ elements: answer }),
            finish: "stop" as const,
          }
        : answer;
      return {
        content: [{ type: "text", text: raw.text }],
        finishReason: { unified: raw.finish, raw: undefined },
        usage: {
          inputTokens: {
            total: 100,
            noCache: 100,
            cacheRead: undefined,
            cacheWrite: undefined,
          },
          outputTokens: { total: 20, text: 20, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
}

const page = (body: string, next?: string) =>
  `<html><body>${body}${next === undefined ? "" : `<a href="${next}">More</a>`}</body></html>`;

const one = "https://example.com/list";
const two = "https://example.com/list?p=2";
const three = "https://example.com/list?p=3";

describe("scrape", () => {
  const site = {
    [one]: page("<p>Acme Plumbing, 9-5</p><p>Bolt Electric</p>", "?p=2"),
    [two]: page("<p>Cedar Roofing, Mon-Fri</p>", "?p=3"),
    [three]: page("<p>Delta HVAC</p>"),
  };
  const answers: Record<string, Supplier[]> = {
    [one]: [
      { name: "Acme Plumbing", hours: "9-5" },
      { name: "Bolt Electric", hours: null },
    ],
    [two]: [{ name: "Cedar Roofing", hours: "Mon-Fri" }],
    [three]: [{ name: "Delta HVAC", hours: null }],
  };

  it("gives each page its own records, in order, following next links", async () => {
    const model = pageModel(answers);

    const result = await scrape(one, Supplier, model, {
      pages: 5,
      delay: 0,
      fetch: siteFetch(site),
    });

    expect(result.items).toEqual([
      ...answers[one],
      ...answers[two],
      ...answers[three],
    ]);
    expect(result.pages).toEqual([
      {
        url: one,
        found: 2,
        dropped: 0,
        model: "mock-model-id",
        inputTokens: 100,
        outputTokens: 20,
      },
      {
        url: two,
        found: 1,
        dropped: 0,
        model: "mock-model-id",
        inputTokens: 100,
        outputTokens: 20,
      },
      {
        url: three,
        found: 1,
        dropped: 0,
        model: "mock-model-id",
        inputTokens: 100,
        outputTokens: 20,
      },
    ]);
    expect(model.doGenerateCalls).toHaveLength(3);
  });

  it("reads 1 page by default, and stops at the page limit", async () => {
    const fetch = siteFetch(site);

    const first = await scrape(one, Supplier, pageModel(answers), { fetch });
    const two_ = await scrape(one, Supplier, pageModel(answers), {
      pages: 2,
      delay: 0,
      fetch,
    });

    expect(first.items).toEqual(answers[one]);
    expect(two_.pages.map(({ url }) => url)).toEqual([one, two]);
  });

  it("stops at a next link that leads to a page already read", async () => {
    const loop = {
      [one]: page("<p>A</p>", "?p=2"),
      [two]: page("<p>B</p>", "/list#top"),
    };
    const fetch = siteFetch(loop);

    const result = await scrape(one, Supplier, pageModel(answers), {
      pages: 10,
      delay: 0,
      fetch,
    });

    expect(result.pages.map(({ url }) => url)).toEqual([one, two]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("stops at a next link that redirects back to a page already read", async () => {
    const pages: Record<string, string> = {
      [one]: page("<p>A</p>", "?p=2"),
    };
    const redirecting = vi.fn<typeof fetch>(async (input) =>
      String(input) === two
        ? new Response(null, { status: 301, headers: { location: one } })
        : new Response(pages[String(input)], {
            headers: { "content-type": "text/html" },
          }),
    );
    const model = pageModel(answers);

    const result = await scrape(one, Supplier, model, {
      pages: 5,
      delay: 0,
      fetch: redirecting,
    });

    expect(result.pages.map(({ url }) => url)).toEqual([one]);
    expect(result.items).toEqual(answers[one]);
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it("reads a first page that redirects, under its final address", async () => {
    const start = "https://example.com/start";
    const redirecting = vi.fn<typeof fetch>(async (input) =>
      String(input) === start
        ? new Response(null, { status: 301, headers: { location: three } })
        : new Response(site[three], {
            headers: { "content-type": "text/html" },
          }),
    );

    const result = await scrape(start, Supplier, pageModel(answers), {
      fetch: redirecting,
    });

    expect(result.pages.map(({ url }) => url)).toEqual([three]);
    expect(result.items).toEqual(answers[three]);
  });

  it("waits 1 second before each page after the first", async () => {
    vi.useFakeTimers();
    try {
      const fetched: number[] = [];
      const serve = siteFetch(site);
      const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        fetched.push(Date.now());
        return serve(input, init);
      });

      const run = scrape(one, Supplier, pageModel(answers), {
        pages: 3,
        fetch,
      });
      await vi.advanceTimersByTimeAsync(999);
      expect(fetched).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(5_000);
      const result = await run;

      expect(pageDelayMs).toBe(1_000);
      expect(result.pages).toHaveLength(3);
      expect(fetched[1] - fetched[0]).toBeGreaterThanOrEqual(1_000);
      expect(fetched[2] - fetched[1]).toBeGreaterThanOrEqual(1_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("doesn't wait before the first page", async () => {
    vi.useFakeTimers();
    try {
      const fetch = siteFetch(site);
      const run = scrape(one, Supplier, pageModel(answers), { fetch });
      await vi.advanceTimersByTimeAsync(0);
      expect(fetch).toHaveBeenCalledTimes(1);
      await run;
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops waiting for the next page when the caller's signal fires", async () => {
    const controller = new AbortController();
    const fetch = siteFetch(site);
    const run = scrape(one, Supplier, pageModel(answers), {
      pages: 2,
      delay: 60_000,
      fetch,
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort(new Error("stopped"));

    await expect(run).rejects.toThrow("stopped");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31])(
    "refuses a delay of %s",
    async (delay) => {
      await expect(
        scrape(one, Supplier, pageModel(answers), {
          delay,
          fetch: siteFetch(site),
        }),
      ).rejects.toThrow("delay must be 0 to 2147483647 milliseconds");
    },
  );

  it("gives an empty list for a page with no matching records", async () => {
    const result = await scrape(
      "https://example.com/about",
      Supplier,
      pageModel({}),
      {
        fetch: siteFetch({
          "https://example.com/about": page("<p>About us</p>"),
        }),
      },
    );

    expect(result.items).toEqual([]);
    expect(result.pages[0]).toMatchObject({ found: 0, dropped: 0 });
  });

  it("leaves out a record that fails the schema, and counts it", async () => {
    const model = pageModel({
      [three]: [
        { name: "Delta HVAC", hours: null },
        { name: 42, hours: "9-5" },
        { hours: "always" },
      ],
    });

    const result = await scrape(three, Supplier, model, {
      fetch: siteFetch(site),
    });

    expect(result.items).toEqual([{ name: "Delta HVAC", hours: null }]);
    expect(result.pages[0]).toMatchObject({ found: 1, dropped: 2 });
  });

  it("fails on a page that isn't there, with its status", async () => {
    const model = pageModel(answers);

    await expect(
      scrape("https://example.com/gone", Supplier, model, {
        fetch: siteFetch(site),
      }),
    ).rejects.toThrow("The page answered 404.");
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("goes on past a page whose answer was cut off, and says why", async () => {
    const model = pageModel({
      [one]: { text: '{"elements":[{"name":"Acme Plu', finish: "length" },
      [two]: [{ name: "Cedar Roofing", hours: "Mon-Fri" }],
    });

    const result = await scrape(one, Supplier, model, {
      pages: 2,
      delay: 0,
      fetch: siteFetch(site),
    });

    expect(result.items).toEqual([{ name: "Cedar Roofing", hours: "Mon-Fri" }]);
    expect(result.pages[0]).toEqual({
      url: one,
      found: 0,
      dropped: 0,
      error:
        "The page has more records than fit in 8,000 tokens, so its answer was cut off.",
      model: "mock-model-id",
      inputTokens: 100,
      outputTokens: 20,
    });
    expect(result.pages[1]).toMatchObject({ url: two, found: 1 });
  });

  it("goes on past a page whose answer has no output, and counts its tokens", async () => {
    const model = pageModel({
      [one]: { text: "", finish: "other" },
      [two]: [{ name: "Cedar Roofing", hours: "Mon-Fri" }],
    });

    const result = await scrape(one, Supplier, model, {
      pages: 2,
      delay: 0,
      fetch: siteFetch(site),
    });

    expect(result.items).toEqual([{ name: "Cedar Roofing", hours: "Mon-Fri" }]);
    expect(result.pages[0]).toEqual({
      url: one,
      found: 0,
      dropped: 0,
      error: "The model gave no answer for this page.",
      model: "mock-model-id",
      inputTokens: 100,
      outputTokens: 20,
    });
    expect(result.pages[1]).toMatchObject({ url: two, found: 1 });
  });

  it("says when the model's answer isn't a list", async () => {
    const model = pageModel({
      [three]: { text: "Sorry, no.", finish: "stop" },
    });

    const result = await scrape(three, Supplier, model, {
      fetch: siteFetch(site),
    });

    expect(result.items).toEqual([]);
    expect(result.pages[0].error).toBe(
      "The model's answer wasn't a list of records.",
    );
  });

  it("gives the model a time limit even without a caller's signal", async () => {
    const model = pageModel(answers);

    await scrape(three, Supplier, model, { fetch: siteFetch(site) });

    expect(model.doGenerateCalls[0].abortSignal).toBeInstanceOf(AbortSignal);
  });

  it("fails when a later page isn't there, and keeps no partial result", async () => {
    const broken = { [one]: page("<p>A</p>", "/missing") };

    await expect(
      scrape(one, Supplier, pageModel(answers), {
        pages: 2,
        delay: 0,
        fetch: siteFetch(broken),
      }),
    ).rejects.toThrow("The page answered 404.");
  });

  it("sends the page as text, not HTML, with its address first", async () => {
    const model = pageModel(answers);

    await scrape(one, Supplier, model, { fetch: siteFetch(site) });

    const [call] = model.doGenerateCalls;
    expect(call.prompt[0]).toEqual({
      role: "system",
      content: scrapeInstructions,
    });
    expect(promptOf(call)).toBe(
      `${one}\n\nAcme Plumbing, 9-5\nBolt Electric\nMore`,
    );
    expect(call.responseFormat).toMatchObject({ type: "json" });
  });

  it("cuts the text to the limit, 12,000 characters by default", async () => {
    const long = { [one]: page(`<p>${"x".repeat(20_000)}</p>`) };
    const model = pageModel({});

    await scrape(one, Supplier, model, { fetch: siteFetch(long) });
    await scrape(one, Supplier, model, { fetch: siteFetch(long), limit: 50 });

    const [byDefault, limited] = model.doGenerateCalls.map(promptOf);
    expect(defaultScrapeChars).toBe(12_000);
    expect(byDefault).toBe(
      `${one}\n\n${"x".repeat(12_000)}\n\n[The page was cut short.]`,
    );
    expect(limited).toBe(
      `${one}\n\n${"x".repeat(50)}\n\n[The page was cut short.]`,
    );
  });

  it.each([0, -1, 1.5, 11])("refuses %s pages", async (pages) => {
    await expect(
      scrape(one, Supplier, pageModel(answers), {
        pages,
        fetch: siteFetch(site),
      }),
    ).rejects.toThrow("pages must be a whole number");
  });
});

describe("scrapePrompt", () => {
  it("says a page over the byte cap was cut short", () => {
    const prompt = scrapePrompt(
      { url: one, html: "<p>start</p>", isHtml: true, truncated: true },
      100,
    );

    expect(maxPageBytes).toBeGreaterThan(0);
    expect(prompt).toBe(`${one}\n\nstart\n\n[The page was cut short.]`);
  });

  it("keeps plain text as it is", () => {
    expect(
      scrapePrompt(
        { url: one, html: "  a <b>  ", isHtml: false, truncated: false },
        100,
      ),
    ).toBe(`${one}\n\na <b>`);
  });
});
