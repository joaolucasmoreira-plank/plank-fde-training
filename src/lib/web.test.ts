import { describe, expect, it, vi } from "vitest";

import {
  htmlToText,
  maxPageBytes,
  maxPageChars,
  readPage,
  searchWeb,
} from "./web";

/** A fetch that answers every call with this response, and records them. */
function fakeFetch(response: () => Response) {
  return vi.fn<typeof fetch>(async () => response());
}

const html = (body: string, status = 200) =>
  new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });

describe("htmlToText", () => {
  it("drops scripts, styles, comments and tags, and decodes entities", () => {
    expect(
      htmlToText(`<html><head><title>T</title><style>p{color:red}</style>
        <script>alert("x")</script></head><body><!-- hidden -->
        <h1>Hello&nbsp;&amp; welcome</h1><p>A &lt;b&gt; &#65;&#x42; &quot;q&quot;</p>
        <ul><li>one</li><li>two</li></ul></body></html>`),
    ).toBe('T\nHello & welcome\nA <b> AB "q"\none\ntwo');
  });
});

describe("htmlToText edge cases", () => {
  it("skips a > inside a quoted attribute value", () => {
    expect(htmlToText(`<p title="2 > 1">Hello</p><a href='x>y'>link</a>`)).toBe(
      "Hello\nlink",
    );
  });

  it("keeps tags in place after text whose lowercase is longer", () => {
    expect(
      htmlToText("<p>İSTANBUL İİİ</p><script>hidden()</script><p>after</p>"),
    ).toBe("İSTANBUL İİİ\nafter");
  });

  it("drops the doctype and processing instructions", () => {
    expect(htmlToText('<!DOCTYPE html><?xml version="1.0"?><p>Body</p>')).toBe(
      "Body",
    );
  });

  it("doesn't let an apostrophe in text swallow the page", () => {
    expect(htmlToText("<p>it's 5 < 6</p><p>next</p>")).toBe("it's 5 < 6\nnext");
  });
});

describe("htmlToText on hostile pages", () => {
  it.each(["<script ", "<!--", "<", "<style>", '<a b="', "<a b=x "])(
    "takes linear time on a megabyte of unclosed %j",
    (start) => {
      const page = start.repeat(Math.ceil(maxPageBytes / start.length));
      const began = performance.now();

      htmlToText(page);

      expect(performance.now() - began).toBeLessThan(1_000);
    },
  );

  it("drops text after a tag that never closes", () => {
    expect(htmlToText("<p>kept</p><script>var x = 1;")).toBe("kept");
    expect(htmlToText("before <!-- open comment")).toBe("before");
  });
});

describe("readPage", () => {
  it.each(["file:///etc/passwd", "ftp://example.com/", "javascript:alert(1)"])(
    "refuses %s without fetching it",
    async (url) => {
      const fetch = fakeFetch(() => html("<p>no</p>"));

      await expect(readPage(url, { fetch })).rejects.toThrow(
        "Only http and https",
      );
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("refuses text that isn't a URL", async () => {
    const fetch = fakeFetch(() => html("<p>no</p>"));

    await expect(readPage("not a url", { fetch })).rejects.toThrow(
      "is not a URL",
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns an HTML page as plain text, with a time limit", async () => {
    const fetch = fakeFetch(() => html("<h1>Title</h1><p>Body &amp; more</p>"));

    expect(await readPage("https://example.com/a", { fetch })).toBe(
      "Title\nBody & more",
    );
    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toBe("https://example.com/a");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("returns plain text as it is", async () => {
    const fetch = fakeFetch(
      () =>
        new Response("  just <text>  ", {
          headers: { "content-type": "text/plain" },
        }),
    );

    expect(await readPage("http://example.com/a.txt", { fetch })).toBe(
      "just <text>",
    );
  });

  it("refuses content that isn't HTML or text", async () => {
    const fetch = fakeFetch(
      () =>
        new Response("%PDF", {
          headers: { "content-type": "application/pdf" },
        }),
    );

    await expect(
      readPage("https://example.com/a.pdf", { fetch }),
    ).rejects.toThrow("application/pdf, not HTML or text");
  });

  it("names the status of a failed request", async () => {
    const fetch = fakeFetch(() => html("gone", 404));

    await expect(readPage("https://example.com/", { fetch })).rejects.toThrow(
      "The page answered 404.",
    );
  });

  it("stops downloading after the byte cap", async () => {
    const chunk = new TextEncoder().encode("a".repeat(64 * 1024));
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      // An endless page: it only ends when the reader cancels.
      pull(controller) {
        pulled += chunk.length;
        controller.enqueue(chunk);
      },
    });
    const fetch = fakeFetch(
      () => new Response(body, { headers: { "content-type": "text/plain" } }),
    );

    const text = await readPage("https://example.com/big", { fetch });

    expect(pulled).toBeLessThan(maxPageBytes + 3 * chunk.length);
    expect(text).toBe(
      `${"a".repeat(maxPageChars)}\n\n[The page was cut short.]`,
    );
  });

  it("doesn't call a page of exactly the byte cap cut short", async () => {
    const tail = "</script><p>end</p>";
    const page = "<script>" + "x".repeat(maxPageBytes - 8 - tail.length) + tail;
    expect(page.length).toBe(maxPageBytes);
    const fetch = fakeFetch(() => html(page));

    expect(await readPage("https://example.com/exact", { fetch })).toBe("end");
  });

  it("decodes the page in its charset", async () => {
    const fetch = fakeFetch(
      () =>
        new Response(new Uint8Array([0x63, 0x61, 0x66, 0xe9]), {
          headers: { "content-type": "text/plain; charset=iso-8859-1" },
        }),
    );

    expect(await readPage("https://example.com/latin1", { fetch })).toBe(
      "café",
    );
  });

  it("cuts a long page's text to the character limit", async () => {
    const fetch = fakeFetch(() =>
      html(`<p>${"word ".repeat(maxPageChars)}</p>`),
    );

    const text = await readPage("https://example.com/long", { fetch });

    expect(text.endsWith("[The page was cut short.]")).toBe(true);
    expect(text.length).toBeLessThan(maxPageChars + 50);
  });
});

describe("searchWeb", () => {
  const brave = {
    web: {
      results: [
        {
          title: "Plank &amp; WorkBot",
          url: "https://example.com/1",
          description: "A <strong>workflow</strong> platform.",
          extra: "ignored",
        },
        { title: "Second", url: "https://example.com/2", description: "Two" },
      ],
    },
  };

  it("sends the query and key to Brave Search", async () => {
    const fetch = fakeFetch(() => Response.json(brave));

    await searchWeb("workflow tools & more", { apiKey: "BSA-test", fetch });

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    const sent = new URL(String(url));
    expect(sent.origin + sent.pathname).toBe(
      "https://api.search.brave.com/res/v1/web/search",
    );
    expect(sent.searchParams.get("q")).toBe("workflow tools & more");
    expect(sent.searchParams.get("count")).toBe("5");
    expect(init?.method ?? "GET").toBe("GET");
    expect(init?.headers).toMatchObject({
      Accept: "application/json",
      "X-Subscription-Token": "BSA-test",
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("returns each result's title, URL and snippet as plain text", async () => {
    const fetch = fakeFetch(() => Response.json(brave));

    expect(await searchWeb("q", { apiKey: "BSA-test", fetch })).toEqual([
      {
        title: "Plank & WorkBot",
        url: "https://example.com/1",
        snippet: "A workflow platform.",
      },
      { title: "Second", url: "https://example.com/2", snippet: "Two" },
    ]);
  });

  it("returns no results when Brave finds none", async () => {
    const fetch = fakeFetch(() => Response.json({}));

    expect(await searchWeb("q", { apiKey: "BSA-test", fetch })).toEqual([]);
  });

  it("names the status of a failed search, never the key", async () => {
    const fetch = fakeFetch(() => new Response("nope", { status: 401 }));

    const search = searchWeb("q", { apiKey: "BSA-secret", fetch });

    await expect(search).rejects.toThrow("Brave Search answered 401.");
    await expect(search).rejects.not.toThrow("BSA-secret");
  });
});
