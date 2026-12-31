import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { query } from "./db";
import { asOwner } from "./test-database";
import { tool } from "./tool";
import {
  calculator,
  customerTools,
  employeeTools,
  limitedReadUrl,
  limitLinks,
  searchLinks,
  linksIn,
  maxLinkLength,
  readUrl,
  sameLink,
  saveNoteTool,
  webSearch,
} from "./tools";

// readPage fetches through undici, with its own guarded connection, not the
// global fetch, so its fetch is replaced here to keep the tests offline.
const undiciFetch = vi.hoisted(() => vi.fn());
vi.mock("undici", async (importOriginal) => ({
  ...(await importOriginal<typeof import("undici")>()),
  fetch: undiciFetch,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  undiciFetch.mockReset();
});

describe("the tool sets", () => {
  const names = (tools: { name: string }[]) => tools.map(({ name }) => name);
  const knowledge = ["find", "ls", "cat", "grep"];

  it("gives employees every tool, web_search only with a Brave key", () => {
    expect(
      names(employeeTools({ braveSearchApiKey: null, embedder: undefined })),
    ).toEqual([...knowledge, "calculator", "read_url", "save_note"]);
    expect(
      names(
        employeeTools({ braveSearchApiKey: "BSA-test", embedder: undefined }),
      ),
    ).toEqual([
      ...knowledge,
      "calculator",
      "read_url",
      "save_note",
      "web_search",
    ]);
  });

  it("gives customers no notes and no web search", () => {
    expect(names(customerTools({ embedder: undefined }))).toEqual([
      ...knowledge,
      "calculator",
      "read_url",
    ]);
  });

  it("says when to call each tool", () => {
    for (const { description } of employeeTools({
      braveSearchApiKey: "BSA-test",
      embedder: undefined,
    })) {
      expect(description).toMatch(/Call it /);
    }
    expect(calculator.description).toContain("Call it for any calculation");
  });
});

describe("the tools", () => {
  it("calculator answers the result, and throws a clear error", async () => {
    expect(await calculator.run({ expression: "2^3^2" })).toBe("512");
    await expect(calculator.run({ expression: "1/0" })).rejects.toThrow(
      "Division by zero.",
    );
  });

  it("read_url reads the page", async () => {
    undiciFetch.mockImplementation(
      async () =>
        new Response("<p>Hi</p>", { headers: { "content-type": "text/html" } }),
    );

    expect(await readUrl.run({ url: "https://example.com/" })).toMatch(
      /^\[Fetched at .+\n\nHi$/,
    );
    expect(undiciFetch).toHaveBeenCalledTimes(1);
  });

  it("read_url stops reading when its signal fires", async () => {
    undiciFetch.mockImplementation(
      (_: unknown, init?: RequestInit) =>
        new Promise((_, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          );
        }),
    );
    const stop = new AbortController();

    const reading = readUrl.run(
      { url: "https://example.com/" },
      { signal: stop.signal },
    );
    stop.abort(new Error("Out of time."));

    await expect(reading).rejects.toThrow("Out of time.");
  });

  it("read_url refuses an internal address", async () => {
    await expect(
      readUrl.run({ url: "http://169.254.169.254/latest/meta-data/" }),
    ).rejects.toThrow("is an internal address");
    expect(undiciFetch).not.toHaveBeenCalled();
  });

  it("web_search answers the results as JSON", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({
        web: {
          results: [{ title: "T", url: "https://e.com", description: "S" }],
        },
      }),
    );
    vi.stubGlobal("fetch", fetch);

    expect(JSON.parse(await webSearch("BSA-test").run({ query: "q" }))).toEqual(
      [{ title: "T", url: "https://e.com", snippet: "S" }],
    );
  });

  it("save_note saves the note", async () => {
    await asOwner("truncate notes");

    expect(await saveNoteTool.run({ content: "Remember this." })).toMatch(
      /^Saved the note \(id [0-9a-f-]{36}\)\.$/,
    );
    expect(await query("select content from notes")).toEqual([
      { content: "Remember this." },
    ]);
  });

  it("web_search passes its signal on to the search", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({}));
    vi.stubGlobal("fetch", fetch);
    const stop = new AbortController();

    await webSearch("BSA-test").run({ query: "q" }, { signal: stop.signal });
    stop.abort();

    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  it("save_note saves nothing once its signal has fired", async () => {
    await asOwner("truncate notes");

    await expect(
      saveNoteTool.run(
        { content: "Too late." },
        { signal: AbortSignal.abort(new Error("Out of time.")) },
      ),
    ).rejects.toThrow("Out of time.");
    expect(await query("select content from notes")).toEqual([]);
  });

  it("schemas refuse input that doesn't fit", () => {
    expect(saveNoteTool.input.safeParse({ content: "" }).success).toBe(false);
    expect(calculator.input.safeParse({ expression: 2 }).success).toBe(false);
  });
});

describe("in plain Node, as pnpm chat runs", () => {
  it("loads the tools and saves a note", async () => {
    const script = `
      const { employeeTools } = await import("./src/lib/tools.ts");
      const save = employeeTools().find(({ name }) => name === "save_note");
      console.log(await save.run({ content: "From plain Node." }));
    `;
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        "--conditions=react-server",
        "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
        "--input-type=module",
        "--eval",
        script,
      ],
      // It inherits the tests' environment, where DATABASE_URL is memory://.
      { cwd: process.cwd() },
    );

    expect(stdout).toMatch(/^Saved the note \(id [0-9a-f-]{36}\)\.\n$/);
  });
});

describe("linksIn", () => {
  it("finds each link as written and without the punctuation after it", () => {
    expect(
      linksIn(
        "Read https://example.com/a, then (https://example.com/b) and https://example.com/c?x=1. Done!",
      ),
    ).toEqual([
      "https://example.com/a,",
      "https://example.com/a",
      "https://example.com/b)",
      "https://example.com/b",
      "https://example.com/c?x=1.",
      "https://example.com/c?x=1",
    ]);
  });

  it("keeps a link that ends in punctuation of its own", () => {
    expect(linksIn("<https://example.com/search?q=wow!>")).toEqual([
      "https://example.com/search?q=wow!",
      "https://example.com/search?q=wow",
    ]);
    expect(linksIn("https://example.com/a")).toEqual(["https://example.com/a"]);
  });

  it("keeps a bracket the link opened, and drops one the sentence did", () => {
    expect(
      linksIn(
        "Compare https://en.wikipedia.org/wiki/Foo_(bar) (or https://example.com/a?x[0]=1). 'https://example.com/q'",
      ),
    ).toEqual([
      "https://en.wikipedia.org/wiki/Foo_(bar)",
      "https://example.com/a?x[0]=1).",
      "https://example.com/a?x[0]=1",
      "https://example.com/q'",
      "https://example.com/q",
    ]);
  });

  it("ends a link at full-width punctuation", () => {
    expect(
      linksIn("https://example.com/a。次（https://example.com/b）"),
    ).toEqual(["https://example.com/a", "https://example.com/b"]);
  });

  it("leaves out a link longer than maxLinkLength", () => {
    expect(linksIn(`https://example.com/${"a".repeat(maxLinkLength)}`)).toEqual(
      [],
    );
  });

  it("trims a long run of punctuation quickly", () => {
    const started = performance.now();

    expect(linksIn(`https://a${".".repeat(2000)}`).at(-1)).toBe("https://a");
    expect(linksIn(`https://a${")".repeat(2000)}`).at(-1)).toBe("https://a");
    expect(performance.now() - started).toBeLessThan(100);
  });

  it("finds none in text without http or https links", () => {
    expect(linksIn("See example.com or ftp://example.com/file.")).toEqual([]);
  });
});

describe("sameLink", () => {
  it("ignores the host's case, the fragment and a bare host's slash", () => {
    const link = sameLink("https://example.com/policy");

    expect(sameLink("https://EXAMPLE.com/policy")).toBe(link);
    expect(sameLink("https://example.com/policy#refunds")).toBe(link);
    expect(sameLink("https://example.com")).toBe(
      sameLink("https://example.com/"),
    );
  });

  it("keeps the path as written, so /policy/ isn't /policy", () => {
    expect(sameLink("https://example.com/policy/")).not.toBe(
      sameLink("https://example.com/policy"),
    );
  });

  it("keeps the query, so a link with data added isn't the same", () => {
    expect(sameLink("https://example.com/policy?d=secret")).not.toBe(
      sameLink("https://example.com/policy"),
    );
  });

  it("is undefined for what isn't an http or https URL", () => {
    expect(sameLink("not a url")).toBeUndefined();
    expect(sameLink("file:///etc/passwd")).toBeUndefined();
  });
});

describe("limitedReadUrl", () => {
  const allowed = new Set([sameLink("https://example.com/policy")!]);

  it("reads a link in the set, in any of its forms", async () => {
    undiciFetch.mockImplementation(
      async () =>
        new Response("<p>Hi</p>", { headers: { "content-type": "text/html" } }),
    );

    expect(
      await limitedReadUrl(allowed).run({
        url: "https://EXAMPLE.com/policy#top",
      }),
    ).toMatch(/\n\nHi$/);
  });

  it("refuses any other link without fetching it", async () => {
    await expect(
      limitedReadUrl(allowed).run({
        url: "https://example.com/policy?d=the%20conversation",
      }),
    ).rejects.toThrow("Ask the user for the link.");
    await expect(
      limitedReadUrl(allowed).run({ url: "https://example.com/policy/" }),
    ).rejects.toThrow("Ask the user for the link.");
    await expect(
      limitedReadUrl(allowed).run({ url: "not a url" }),
    ).rejects.toThrow("Read only links the user wrote");
    expect(undiciFetch).not.toHaveBeenCalled();
  });

  it("reads a link added to the set after it was made", async () => {
    undiciFetch.mockImplementation(async () => new Response("Later"));
    const links = new Set<string>();
    const read = limitedReadUrl(links);

    links.add(sameLink("https://example.com/later")!);

    expect(await read.run({ url: "https://example.com/later" })).toMatch(
      /\n\nLater$/,
    );
  });

  it("tells the model which links it reads, and to say when a page was fetched", () => {
    expect(limitedReadUrl(allowed).description).toContain(
      "must say when it was fetched",
    );
    expect(limitedReadUrl(allowed).description).toContain(
      "only links the user wrote in this conversation or that web_search found",
    );
  });
});

describe("limitLinks", () => {
  it("limits read_url and lets web_search add what it finds", async () => {
    undiciFetch.mockImplementation(async () => new Response("Found"));
    const found = JSON.stringify([{ url: "https://found.example/a" }]);
    const search = tool({
      name: "web_search",
      description: "Searches.",
      input: z.object({}),
      run: async () => found,
    });
    const allowed = new Set<string>();
    const [limited, searching, other] = limitLinks(
      [readUrl, search, calculator],
      allowed,
    );

    await expect(
      limited.run({ url: "https://found.example/a" }),
    ).rejects.toThrow("Ask the user for the link.");
    expect(await searching.run({})).toBe(found);
    expect(await limited.run({ url: "https://found.example/a" })).toMatch(
      /\n\nFound$/,
    );
    expect(other).toBe(calculator);
  });

  it.each([
    ["customer", customerTools],
    ["employee", employeeTools],
  ])("keeps the reader's copies in the %s tools", async (_, toolsFor) => {
    await asOwner("truncate page_copies");
    undiciFetch.mockImplementation(async () => new Response("Kept"));
    const saved: Promise<void>[] = [];
    const reader = {
      person: "ana@example.com",
      keepAlive: (work: Promise<void>) => void saved.push(work),
    };
    const read = limitLinks(
      toolsFor({ reader, embedder: undefined }),
      new Set(["https://example.com/a"]),
    ).find(({ name }) => name === "read_url")!;

    await read.run({ url: "https://example.com/a" });
    await Promise.all(saved);
    await read.run({ url: "https://example.com/a" });
    await Promise.all(saved);

    expect(undiciFetch).toHaveBeenCalledTimes(1);
  });

  it("takes the links of a search's answer, and none from anything else", () => {
    expect(searchLinks('[{"url":"https://a.example"},{"title":"x"}]')).toEqual([
      "https://a.example",
    ]);
    expect(searchLinks("not json")).toEqual([]);
    expect(searchLinks({ url: "https://a.example" })).toEqual([]);
  });
});
