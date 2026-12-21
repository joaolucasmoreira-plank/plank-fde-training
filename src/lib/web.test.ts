import { describe, expect, it, vi } from "vitest";

import type { LookupAddress } from "node:dns";

import {
  decodeEntities,
  fetchPage,
  guardedLookup,
  htmlToText,
  InternalAddressError,
  isInternalAddress,
  maxPageBytes,
  maxPageChars,
  maxRedirects,
  readPage,
  searchWeb,
  userAgent,
} from "./web";

/** A fetch that answers every call with this response, and records them. */
function fakeFetch(response: () => Response) {
  return vi.fn<typeof fetch>(async () => response());
}

/**
 * A fetch that never answers, and fails the way fetch does once its signal
 * fires.
 */
function hangingFetch() {
  return vi.fn<typeof fetch>(
    (_, init) =>
      new Promise((_, reject) => {
        if (init?.signal?.aborted) reject(init.signal.reason);
        init?.signal?.addEventListener("abort", () =>
          reject(init.signal?.reason),
        );
      }),
  );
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

  it("decodes currency signs and accented letters", () => {
    expect(htmlToText("<p>Caf&eacute; &pound;51.77 &euro;3</p>")).toBe(
      "Café £51.77 €3",
    );
    expect(htmlToText("<p>&Eacute; &eacute; &AMP; &nosuch;</p>")).toBe(
      "É é & &nosuch;",
    );
  });

  it("decodes every name of the list", () => {
    const names: Record<string, string> = {
      pound: "£",
      euro: "€",
      yen: "¥",
      cent: "¢",
      frac12: "½",
      frac14: "¼",
      frac34: "¾",
      szlig: "ß",
      Agrave: "À",
      yuml: "ÿ",
      Ntilde: "Ñ",
      ntilde: "ñ",
      ccedil: "ç",
      Oslash: "Ø",
      times: "×",
      divide: "÷",
    };
    for (const [name, char] of Object.entries(names)) {
      expect(htmlToText(`<p>&${name};</p>`)).toBe(char);
    }
  });

  it("decodes HTML 4's whole Latin-1 set", () => {
    const names = `nbsp iexcl cent pound curren yen brvbar sect uml copy ordf
      laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil
      sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde
      Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml
      ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute
      Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig
      ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve
      oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute
      thorn yuml`.split(/\s+/);
    expect(names).toHaveLength(96);
    // nbsp stays a plain space, as before.
    names.slice(1).forEach((name, i) => {
      const char = String.fromCharCode(0xa1 + i);
      expect(decodeEntities(`&${name};`)).toBe(char);
    });
  });

  it("turns half a character into the replacement character", () => {
    expect(htmlToText("<p>&#xD83D; &#56893;</p>")).toBe("\uFFFD \uFFFD");
  });

  it("decodes the typographic marks pages write as entities", () => {
    expect(
      htmlToText(
        "<p>Stuart&rsquo;s &ldquo;best&rdquo; 8am&ndash;6pm &mdash; &copy; 2026&hellip; &bogus;</p>",
      ),
    ).toBe("Stuart’s “best” 8am–6pm — © 2026… &bogus;");
    expect(
      htmlToText(
        "<p>&laquo; Prev &lsaquo; &larr; | &rarr; &rsaquo; Next &raquo;</p>",
      ),
    ).toBe("« Prev ‹ ← | → › Next »");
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

  it("never cuts a page in the middle of an emoji", async () => {
    const fetch = fakeFetch(
      () =>
        new Response(`${"a".repeat(maxPageChars - 1)}😀 more`, {
          headers: { "content-type": "text/plain" },
        }),
    );

    const text = await readPage("https://example.com/emoji", { fetch });

    expect(text.isWellFormed()).toBe(true);
    expect(text).toBe(
      `${"a".repeat(maxPageChars - 1)}\n\n[The page was cut short.]`,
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

describe("readPage's signal", () => {
  it("stops the request when the caller's signal fires", async () => {
    const fetch = hangingFetch();
    const stop = new AbortController();

    const reading = readPage("https://example.com/", {
      fetch,
      signal: stop.signal,
    });
    stop.abort(new Error("Out of time."));

    await expect(reading).rejects.toThrow("Out of time.");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("fails at once when the signal has already fired", async () => {
    const fetch = hangingFetch();

    await expect(
      readPage("https://example.com/", {
        fetch,
        signal: AbortSignal.abort(new Error("Out of time.")),
      }),
    ).rejects.toThrow("Out of time.");
  });
});

describe("readPage's limits", () => {
  it("reads at most 512 KB of a page and hands over at most 8,000 characters", () => {
    expect(maxPageBytes).toBe(512 * 1024);
    expect(maxPageChars).toBe(8_000);
  });
});

describe("readPage on internal addresses", () => {
  it.each([
    "http://localhost:3000/",
    "http://LOCALHOST./",
    "http://localhost../",
    "http://app.localhost/",
    "http://metadata.google.internal/",
    "http://127.0.0.1/",
    "http://127.255.255.254/",
    "http://10.1.2.3/",
    "http://172.16.0.1/",
    "http://172.31.255.255/",
    "http://192.168.1.1/",
    "http://100.64.0.1/",
    "http://100.127.255.255/",
    "http://169.254.169.254/latest/meta-data/",
    "http://0.0.0.0/",
    "http://224.0.0.1/",
    "http://192.0.0.192/",
    "http://198.18.0.1/",
    "http://203.0.113.7/",
    "http://2130706433/",
    "http://0x7f.1/",
    "http://017700000001/",
    "http://[::1]/",
    "http://[::]/",
    "http://[fd00::1]/",
    "http://[fc00::1]/",
    "http://[fe80::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:a9fe:a9fe]/",
    "http://[::7f00:1]/",
    "http://[::ffff:0:7f00:1]/",
    "http://[64:ff9b::a9fe:a9fe]/",
    "http://[2001:db8::1]/",
    "http://[2002:7f00:1::]/",
    "http://[2001:0:4136:e378::1]/",
    "http://[fec0::1]/",
  ])("refuses %s without fetching it", async (url) => {
    const fetch = fakeFetch(() => html("<p>secret</p>"));

    await expect(readPage(url, { fetch })).rejects.toThrow(
      InternalAddressError,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("names the address it refused", async () => {
    await expect(
      readPage("http://10.0.0.5/admin", { fetch: fakeFetch(() => html("")) }),
    ).rejects.toThrow("10.0.0.5 is an internal address");
  });

  it.each([
    "https://93.184.216.34/",
    "https://172.32.0.1/",
    "https://172.15.255.255/",
    "https://100.128.0.1/",
    "https://[2606:4700:4700::1111]/",
    "https://localhost.example.com/",
  ])("reads the public address %s", async (url) => {
    const fetch = fakeFetch(() => html("<p>ok</p>"));

    expect(await readPage(url, { fetch })).toBe("ok");
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("refuses a hostname whose DNS answer is internal, before connecting", async () => {
    const resolve = vi.fn(async (): Promise<LookupAddress[]> => [
      { address: "127.0.0.1", family: 4 },
    ]);

    // undici's real fetch: the guarded lookup refuses the address, so no
    // socket is ever opened.
    await expect(
      readPage("http://rebind.example/", { resolve }),
    ).rejects.toThrow("rebind.example (127.0.0.1) is an internal address");
    expect(resolve).toHaveBeenCalledWith("rebind.example");
  });
});

describe("isInternalAddress", () => {
  it("only matches IP addresses", () => {
    expect(isInternalAddress("localhost")).toBe(false);
    expect(isInternalAddress("8.8.8.8")).toBe(false);
    expect(isInternalAddress("::ffff:8.8.8.8")).toBe(false);
    expect(isInternalAddress("::ffff:192.168.0.1")).toBe(true);
  });
});

describe("guardedLookup", () => {
  /** Runs the lookup the way net.connect does, and settles with its answer. */
  function lookUp(
    addresses: LookupAddress[],
    options: { all?: boolean; family?: number } = {},
  ) {
    const lookup = guardedLookup(async () => addresses);
    return new Promise<unknown>((resolve, reject) => {
      lookup("site.example", options, (error, address, family) =>
        error ? reject(error) : resolve({ address, family }),
      );
    });
  }

  it("refuses a hostname when any of its addresses is internal", async () => {
    await expect(
      lookUp([
        { address: "93.184.216.34", family: 4 },
        { address: "10.0.0.1", family: 4 },
      ]),
    ).rejects.toThrow(InternalAddressError);
    await expect(lookUp([{ address: "fe80::1", family: 6 }])).rejects.toThrow(
      "site.example (fe80::1)",
    );
  });

  it("passes on public addresses, as one or all", async () => {
    const addresses = [
      { address: "93.184.216.34", family: 4 },
      { address: "2606:2800:220:1::1", family: 6 },
    ];

    expect(await lookUp(addresses)).toEqual({
      address: "93.184.216.34",
      family: 4,
    });
    expect(await lookUp(addresses, { all: true })).toEqual({
      address: addresses,
      family: undefined,
    });
    expect(await lookUp(addresses, { family: 6 })).toEqual({
      address: "2606:2800:220:1::1",
      family: 6,
    });
  });

  it("passes a DNS failure on", async () => {
    const lookup = guardedLookup(async () => {
      throw Object.assign(new Error("getaddrinfo ENOTFOUND"), {
        code: "ENOTFOUND",
      });
    });

    const error = await new Promise((resolve) =>
      lookup("nowhere.example", {}, resolve),
    );
    expect(error).toMatchObject({ code: "ENOTFOUND" });
  });
});

describe("readPage redirects", () => {
  /** A fetch that answers each call with the next response. */
  function fetchSequence(...responses: (() => Response)[]) {
    let call = 0;
    return vi.fn<typeof fetch>(async () => responses[call++]());
  }
  const redirect =
    (location: string, status = 302) =>
    () =>
      new Response(null, { status, headers: { location } });

  it("follows redirects itself, relative ones included", async () => {
    const fetch = fetchSequence(
      redirect("/moved", 301),
      redirect("https://other.example/final", 308),
      () => html("<p>arrived</p>"),
    );

    expect(await readPage("https://example.com/start", { fetch })).toBe(
      "arrived",
    );
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      "https://example.com/start",
      "https://example.com/moved",
      "https://other.example/final",
    ]);
    expect(fetch.mock.calls[0][1]?.redirect).toBe("manual");
  });

  it.each([
    "http://169.254.169.254/latest/meta-data/",
    "http://localhost:3000/",
    "http://[::1]/",
  ])("refuses a redirect to %s", async (location) => {
    const fetch = fetchSequence(redirect(location), () => html("secret"));

    await expect(readPage("https://example.com/", { fetch })).rejects.toThrow(
      InternalAddressError,
    );
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("refuses a redirect to a scheme other than http or https", async () => {
    const fetch = fetchSequence(redirect("file:///etc/passwd"));

    await expect(readPage("https://example.com/", { fetch })).rejects.toThrow(
      "Only http and https URLs can be read, not file:",
    );
    expect(fetch).toHaveBeenCalledOnce();
  });

  it(`follows ${maxRedirects} redirects, and gives up on one more`, async () => {
    const hops = (count: number) =>
      Array.from({ length: count }, (_, i) => redirect(`/hop${i}`));

    expect(
      await readPage("https://example.com/", {
        fetch: fetchSequence(...hops(maxRedirects), () => html("<p>end</p>")),
      }),
    ).toBe("end");

    const fetch = fetchSequence(...hops(maxRedirects + 1));
    await expect(readPage("https://example.com/", { fetch })).rejects.toThrow(
      "too many redirects",
    );
    expect(fetch).toHaveBeenCalledTimes(maxRedirects + 1);
  });

  it("gives every hop the same time limit, not one each", async () => {
    const fetch = fetchSequence(redirect("/a"), redirect("/b"), () =>
      html("<p>end</p>"),
    );

    await readPage("https://example.com/", { fetch });
    const signals = new Set(fetch.mock.calls.map(([, init]) => init?.signal));
    expect(signals.size).toBe(1);
  });

  it("treats a redirect without a Location as a failed request", async () => {
    const fetch = fetchSequence(() => new Response(null, { status: 302 }));

    await expect(readPage("https://example.com/", { fetch })).rejects.toThrow(
      "The page answered 302.",
    );
  });
});

describe("fetchPage", () => {
  /** A fetch that answers each call with the next response. */
  function fetchSequence(...responses: (() => Response)[]) {
    let call = 0;
    return vi.fn<typeof fetch>(async () => responses[call++]());
  }

  it("returns the HTML as it is, with the address it was read from", async () => {
    const page = "<h1>Suppliers</h1><a href='?p=2'>More</a>";
    const fetch = fakeFetch(() => html(page));

    expect(await fetchPage("https://example.com/list", { fetch })).toEqual({
      html: page,
      url: "https://example.com/list",
      isHtml: true,
      truncated: false,
    });
  });

  it("names WorkBot in every request, redirects included", async () => {
    const fetch = fetchSequence(
      () => new Response(null, { status: 301, headers: { location: "/new" } }),
      () => html("<p>moved</p>"),
    );

    await fetchPage("https://example.com/old", { fetch });

    expect(userAgent).toMatch(/^WorkBot\//);
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [, init] of fetch.mock.calls) {
      expect(new Headers(init?.headers).get("user-agent")).toBe(userAgent);
    }
  });

  it("returns the final address after a redirect", async () => {
    const fetch = fetchSequence(
      () => new Response(null, { status: 301, headers: { location: "/new" } }),
      () => html("<p>moved</p>"),
    );

    const page = await fetchPage("https://example.com/old", { fetch });

    expect(page.url).toBe("https://example.com/new");
    expect(page.html).toBe("<p>moved</p>");
  });

  it("says when plain text isn't HTML", async () => {
    const fetch = fakeFetch(
      () => new Response("a, b", { headers: { "content-type": "text/csv" } }),
    );

    const page = await fetchPage("https://example.com/a.csv", { fetch });

    expect(page.isHtml).toBe(false);
    expect(page.html).toBe("a, b");
  });

  it("fails on a page that isn't there, naming its status", async () => {
    const fetch = fakeFetch(() => html("Not found", 404));

    await expect(
      fetchPage("https://example.com/missing", { fetch }),
    ).rejects.toThrow("The page answered 404.");
  });

  it("caps the bytes it reads, and says it did", async () => {
    const fetch = fakeFetch(() => html("x".repeat(maxPageBytes + 10)));

    const page = await fetchPage("https://example.com/", { fetch });

    expect(page.html).toHaveLength(maxPageBytes);
    expect(page.truncated).toBe(true);
  });

  it("refuses an internal address, and a redirect to one", async () => {
    const fetch = fetchSequence(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/" },
        }),
      () => html("secret"),
    );

    await expect(
      fetchPage("http://127.0.0.1/", { fetch: fakeFetch(() => html("")) }),
    ).rejects.toThrow(InternalAddressError);
    await expect(fetchPage("https://example.com/", { fetch })).rejects.toThrow(
      InternalAddressError,
    );
    expect(fetch).toHaveBeenCalledOnce();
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

  it("stops the request when the caller's signal fires", async () => {
    const fetch = hangingFetch();
    const stop = new AbortController();

    const search = searchWeb("q", {
      apiKey: "BSA-test",
      fetch,
      signal: stop.signal,
    });
    stop.abort(new Error("Out of time."));

    await expect(search).rejects.toThrow("Out of time.");
  });

  it("names the status of a failed search, never the key", async () => {
    const fetch = fakeFetch(() => new Response("nope", { status: 401 }));

    const search = searchWeb("q", { apiKey: "BSA-secret", fetch });

    await expect(search).rejects.toThrow("Brave Search answered 401.");
    await expect(search).rejects.not.toThrow("BSA-secret");
  });
});
